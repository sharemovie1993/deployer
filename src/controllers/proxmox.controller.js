const path = require('path');
const os = require('os');
const fs = require('fs');
const { spawn, execFileSync } = require('child_process');
const { executeSshCommand, cleanupSafeKey } = require('../ssh-helper');

const ROOT_DIR = path.join(__dirname, '..', '..');

function readJsonBody(req) {
    return new Promise((resolve) => {
        let body = '';
        req.on('data', (chunk) => {
            body += chunk.toString();
            if (body.length > 64 * 1024) req.destroy();
        });
        req.on('end', () => {
            try {
                resolve(body ? JSON.parse(body) : {});
            } catch {
                resolve({});
            }
        });
        req.on('error', () => resolve({}));
    });
}

function sendJson(res, statusCode, payload) {
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
}

function parseQuorumSummary(stdout) {
    const quorateMatch = stdout.match(/Quorate:\s*(Yes|No)/i);
    const expectedMatch = stdout.match(/Expected votes:\s*(\d+)/i);
    const totalMatch = stdout.match(/Total votes:\s*(\d+)/i);
    const quorumMatch = stdout.match(/Quorum:\s*(\d+)/i);
    const nodesMatch = stdout.match(/Nodes:\s*(\d+)/i);
    const clusterNameMatch = stdout.match(/Name:\s*([^\r\n]+)/i);

    // Parse Membership table (online nodes)
    const onlineNodes = [];
    const lines = stdout.split(/\r?\n/);
    let inMembership = false;
    for (const line of lines) {
        if (/^Membership information/i.test(line.trim())) {
            inMembership = true;
            continue;
        }
        if (inMembership && /^===/.test(line.trim())) break;
        if (inMembership) {
            const m = line.trim().match(/^(0x[0-9a-f]+)\s+(\d+)\s+([^\s(]+)(.*)$/i);
            if (m) {
                onlineNodes.push({
                    nodeId: m[1],
                    votes: parseInt(m[2], 10),
                    ip: m[3],
                    isLocal: /\(local\)/i.test(m[4] || ''),
                });
            }
        }
    }

    return {
        clusterName: clusterNameMatch ? clusterNameMatch[1].trim() : 'Proxmox Cluster',
        quorate: quorateMatch ? quorateMatch[1].toLowerCase() === 'yes' : null,
        expectedVotes: expectedMatch ? parseInt(expectedMatch[1], 10) : null,
        totalVotes: totalMatch ? parseInt(totalMatch[1], 10) : null,
        quorumRequired: quorumMatch ? parseInt(quorumMatch[1], 10) : null,
        nodesOnline: nodesMatch ? parseInt(nodesMatch[1], 10) : onlineNodes.length,
        onlineNodes,
    };
}

function parseGuests(stdout) {
    const guests = [];
    const vmSection = stdout.split('=== VM LIST ===')[1]?.split('=== CT LIST ===')[0] || '';
    const ctSection = stdout.split('=== CT LIST ===')[1]?.split('=== NODE INFO ===')[0] || '';

    for (const line of vmSection.split(/\r?\n/)) {
        const m = line.trim().match(/^(\d+)\s+(\S+)\s+(running|stopped|paused)\s+(\d+)/i);
        if (m) {
            guests.push({
                vmid: m[1],
                name: m[2],
                type: 'vm',
                status: m[3].toLowerCase(),
                memMb: parseInt(m[4], 10),
            });
        }
    }

    for (const line of ctSection.split(/\r?\n/)) {
        // pct list format: VMID Status Lock Name
        const m = line.trim().match(/^(\d+)\s+(running|stopped)\s+(?:\S+\s+)?(.+)$/i);
        if (m) {
            guests.push({
                vmid: m[1],
                name: m[3].trim(),
                type: 'ct',
                status: m[2].toLowerCase(),
                memMb: null,
            });
        }
    }

    // Parse optional guest IPs section (vm:118:10.10.10.116 / ct:103:10.10.10.x)
    const ipMap = new Map();
    const guestIpSection = stdout.split('=== GUEST IPS ===')[1]?.split('=== NODE INFO ===')[0] || '';
    for (const line of guestIpSection.split(/\r?\n/)) {
        const m = line.trim().match(/^(vm|ct):(\d+):(\d{1,3}(?:\.\d{1,3}){3})$/i);
        if (m) {
            ipMap.set(`${m[1].toLowerCase()}:${m[2]}`, m[3]);
        }
    }

    for (const g of guests) {
        g.ip = ipMap.get(`${g.type}:${g.vmid}`) || null;
    }

    // Sort: running first, then by numeric VMID
    guests.sort((a, b) => {
        if (a.status !== b.status) return a.status === 'running' ? -1 : 1;
        return parseInt(a.vmid, 10) - parseInt(b.vmid, 10);
    });
    return guests;
}

/**
 * POST /api/proxmox/status
 * Checks Proxmox cluster quorum status (pvecm status), online nodes, and VM/CT list.
 */
async function handleProxmoxStatus(req, res) {
    const body = await readJsonBody(req);
    const ip = String(body.ip || '10.10.10.10').trim();
    const user = String(body.user || 'root').trim();
    const keyPath = String(body.keyPath || 'nginxonly.pem').trim();

    if (!/^[\w.-]+$/.test(ip)) {
        return sendJson(res, 400, { success: false, message: 'IP/Host Proxmox tidak valid.' });
    }

    const cmd = [
        'pvecm status 2>&1',
        'echo "=== VM LIST ==="',
        'qm list 2>&1',
        'echo "=== CT LIST ==="',
        'pct list 2>&1',
        'echo "=== GUEST IPS ==="',
        'for id in $(qm list 2>/dev/null | awk \'NR>1 && $3=="running" {print $1}\'); do ' +
            'ip=$(qm guest cmd $id network-get-interfaces 2>/dev/null | grep -oE \'"ip-address"[[:space:]]*:[[:space:]]*"[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+"\' | grep -v \'127\\.0\\.0\\.1\' | head -n1 | grep -oE \'[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+\'); ' +
            'if [ -z "$ip" ]; then mac=$(qm config $id 2>/dev/null | grep -oE \'([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}\' | head -n1 | tr \'[:upper:]\' \'[:lower:]\'); [ -n "$mac" ] && ip=$(ip -4 neigh show 2>/dev/null | grep -i "$mac" | awk \'{print $1}\' | head -n1); fi; ' +
            '[ -n "$ip" ] && echo "vm:$id:$ip"; ' +
        'done',
        'for id in $(pct list 2>/dev/null | awk \'NR>1 {print $1}\'); do ' +
            'ip=$(pct config $id 2>/dev/null | grep -oE \'ip=[0-9]+\\.[0-9]+\\.[0-9]+\\.[0-9]+\' | head -n1 | cut -d= -f2); ' +
            '[ -z "$ip" ] && ip=$(pct exec $id -- hostname -I 2>/dev/null | awk \'{print $1}\'); ' +
            '[ -n "$ip" ] && echo "ct:$id:$ip"; ' +
        'done',
        'echo "=== NODE INFO ==="',
        'hostname && uptime -p && hostname -I',
    ].join('; ');

    const result = await executeSshCommand({ rawKeyPath: keyPath, user, ip, command: cmd, timeoutMs: 15000 });
    cleanupSafeKey(result.safeKey);

    if (!result.success && !result.stdout) {
        const errText = result.stderr || 'Gagal terhubung via SSH ke Proxmox.';
        const needsSshKey = /permission denied|publickey/i.test(errText);
        return sendJson(res, 400, {
            success: false,
            needsSshKey,
            message: needsSshKey
                ? `SSH Key (${keyPath}) belum terdaftar di ${user}@${ip}. Buka "Pengaturan Koneksi" untuk pasang SSH Key (1x saja).`
                : `Gagal terhubung ke ${user}@${ip}: ${errText}`,
            output: errText,
        });
    }

    const rawOut = result.stdout || result.stderr || '';
    const summary = parseQuorumSummary(rawOut);
    const guests = parseGuests(rawOut);
    const nodeInfoPart = rawOut.split('=== NODE INFO ===')[1] || '';
    const nodeInfoLines = nodeInfoPart.trim().split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
    const hostIps = (nodeInfoLines[2] || ip)
        .split(/\s+/)
        .map((s) => s.trim())
        .filter((s) => /^\d{1,3}(\.\d{1,3}){3}$/.test(s));

    return sendJson(res, 200, {
        success: true,
        summary,
        guests,
        hostName: nodeInfoLines[0] || ip,
        uptime: nodeInfoLines[1] || '',
        hostIps: hostIps.length > 0 ? hostIps : [ip],
        output: rawOut,
    });
}

/**
 * POST /api/proxmox/fix-quorum
 * Runs `pvecm expected <votes>` to match the number of active PVE nodes.
 */
async function handleProxmoxFixQuorum(req, res) {
    const body = await readJsonBody(req);
    const ip = String(body.ip || '10.10.10.10').trim();
    const user = String(body.user || 'root').trim();
    const keyPath = String(body.keyPath || 'nginxonly.pem').trim();
    const expectedVotes = Math.max(1, Math.min(9, parseInt(body.expectedVotes || '1', 10) || 1));

    if (!/^[\w.-]+$/.test(ip)) {
        return sendJson(res, 400, { success: false, message: 'IP/Host Proxmox tidak valid.' });
    }

    const cmd = [
        `pvecm expected ${expectedVotes} 2>&1`,
        'sleep 1',
        'pvecm status 2>&1',
    ].join('; ');

    const result = await executeSshCommand({ rawKeyPath: keyPath, user, ip, command: cmd, timeoutMs: 18000 });
    cleanupSafeKey(result.safeKey);

    if (!result.success && !result.stdout) {
        const errText = result.stderr || 'Gagal menjalankan pvecm expected.';
        const needsSshKey = /permission denied|publickey/i.test(errText);
        return sendJson(res, 400, {
            success: false,
            needsSshKey,
            message: needsSshKey
                ? `SSH Key (${keyPath}) belum terdaftar di ${user}@${ip}.`
                : `Gagal mengatur quorum: ${errText}`,
            output: errText,
        });
    }

    const summary = parseQuorumSummary(result.stdout || '');
    return sendJson(res, 200, {
        success: true,
        summary,
        message: summary.quorate
            ? `Quorum Proxmox berhasil disetel ke ${expectedVotes} PVE aktif (Quorate: Yes)!`
            : `Perintah pvecm expected ${expectedVotes} telah dikirim. Periksa jumlah PVE aktif.`,
        output: result.stdout || result.stderr || '',
    });
}

/**
 * POST /api/proxmox/vm-action
 * 1-click Start / Stop / Reboot / Unlock for any VM or CT on the online Proxmox node.
 */
async function handleProxmoxVmAction(req, res) {
    const body = await readJsonBody(req);
    const ip = String(body.ip || '10.10.10.10').trim();
    const user = String(body.user || 'root').trim();
    const keyPath = String(body.keyPath || 'nginxonly.pem').trim();
    const vmid = String(body.vmid || '').trim();
    const type = body.type === 'ct' ? 'ct' : 'vm';
    const action = String(body.action || '').trim().toLowerCase();

    if (!/^[\w.-]+$/.test(ip) || !/^\d{2,6}$/.test(vmid)) {
        return sendJson(res, 400, { success: false, message: 'IP atau VMID tidak valid.' });
    }
    if (!['start', 'stop', 'reboot', 'unlock'].includes(action)) {
        return sendJson(res, 400, { success: false, message: 'Aksi tidak valid (start/stop/reboot/unlock).' });
    }

    const tool = type === 'ct' ? 'pct' : 'qm';
    const cmd = `${tool} ${action} ${vmid} 2>&1`;

    const result = await executeSshCommand({ rawKeyPath: keyPath, user, ip, command: cmd, timeoutMs: 25000 });
    cleanupSafeKey(result.safeKey);

    if (!result.success) {
        return sendJson(res, 400, {
            success: false,
            message: `Gagal menjalankan ${tool} ${action} ${vmid}: ${(result.stderr || result.stdout || '').trim()}`,
            output: (result.stdout + '\n' + result.stderr).trim(),
        });
    }

    return sendJson(res, 200, {
        success: true,
        message: `Berhasil menjalankan ${action.toUpperCase()} pada ${type.toUpperCase()} ${vmid}.`,
        output: (result.stdout || 'OK').trim(),
    });
}

/**
 * POST /api/proxmox/setup-ssh
 * One-time SSH key registration to Proxmox host.
 */
async function handleProxmoxSetupSsh(req, res) {
    const body = await readJsonBody(req);
    const ip = String(body.ip || '10.10.10.10').trim();
    const user = String(body.user || 'root').trim();
    const password = String(body.password || '');
    const keyName = String(body.keyPath || 'nginxonly.pem').trim();

    if (!/^[\w.-]+$/.test(ip) || !password) {
        return sendJson(res, 400, { success: false, message: 'IP Proxmox dan Password root wajib diisi.' });
    }

    const keyFile = path.isAbsolute(keyName) ? keyName : path.join(ROOT_DIR, keyName);
    let pubKey = '';
    try {
        pubKey = execFileSync('ssh-keygen', ['-y', '-f', keyFile], { windowsHide: true, timeout: 5000 }).toString().trim();
    } catch (e) {
        return sendJson(res, 400, { success: false, message: `Gagal membaca public key dari ${keyName}: ${e.message}` });
    }

    const askPassFile = path.join(os.tmpdir(), `pve_askpass_${Date.now()}_${Math.random().toString(36).slice(2, 7)}.cmd`);
    fs.writeFileSync(askPassFile, '@echo off\r\necho %_PVE_SSH_PASS%\r\n', 'ascii');

    const remoteCmd = [
        '(pvecm expected 1 >/dev/null 2>&1 || true)',
        'mkdir -p /root/.ssh',
        `(grep -qxF '${pubKey}' /root/.ssh/authorized_keys 2>/dev/null || echo '${pubKey}' >> /root/.ssh/authorized_keys)`,
        'echo "SSH_KEY_REGISTERED_OK"',
    ].join(' && ');

    const proc = spawn(
        'ssh',
        [
            '-o', 'StrictHostKeyChecking=no',
            '-o', 'ConnectTimeout=10',
            '-o', 'PreferredAuthentications=password,keyboard-interactive',
            '-o', 'PubkeyAuthentication=no',
            `${user}@${ip}`,
            remoteCmd,
        ],
        {
            windowsHide: true,
            env: {
                ...process.env,
                _PVE_SSH_PASS: password,
                SSH_ASKPASS: askPassFile,
                SSH_ASKPASS_REQUIRE: 'force',
                DISPLAY: 'dummy:0',
            },
        }
    );

    let stdout = '';
    let stderr = '';
    proc.stdout.on('data', (d) => { stdout += d.toString(); });
    proc.stderr.on('data', (d) => { stderr += d.toString(); });

    proc.on('close', (code) => {
        try { fs.unlinkSync(askPassFile); } catch {}
        const combined = (stdout + '\n' + stderr).trim();
        if (code === 0 && combined.includes('SSH_KEY_REGISTERED_OK')) {
            return sendJson(res, 200, {
                success: true,
                message: `SSH Key (${keyName}) berhasil dipasang ke ${user}@${ip}!`,
                output: combined,
            });
        }
        return sendJson(res, 400, {
            success: false,
            message: `Gagal memasang SSH Key ke ${user}@${ip} (exit ${code}). Pastikan password root benar.`,
            output: combined,
        });
    });

    proc.on('error', (err) => {
        try { fs.unlinkSync(askPassFile); } catch {}
        return sendJson(res, 500, { success: false, message: 'Gagal menjalankan setup SSH: ' + err.message });
    });
}

module.exports = {
    handleProxmoxStatus,
    handleProxmoxFixQuorum,
    handleProxmoxVmAction,
    handleProxmoxSetupSsh,
};
