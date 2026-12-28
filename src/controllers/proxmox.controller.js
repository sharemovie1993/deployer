const path = require('path');
const { spawn } = require('child_process');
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

    return {
        quorate: quorateMatch ? quorateMatch[1].toLowerCase() === 'yes' : null,
        expectedVotes: expectedMatch ? parseInt(expectedMatch[1], 10) : null,
        totalVotes: totalMatch ? parseInt(totalMatch[1], 10) : null,
        quorumRequired: quorumMatch ? parseInt(quorumMatch[1], 10) : null,
        nodesOnline: nodesMatch ? parseInt(nodesMatch[1], 10) : null,
    };
}

/**
 * POST /api/proxmox/status
 * Checks Proxmox cluster quorum status (pvecm status) and VM/CT list.
 */
async function handleProxmoxStatus(req, res) {
    const body = await readJsonBody(req);
    const ip = String(body.ip || '10.10.10.10').trim();
    const user = String(body.user || 'root').trim();
    const keyPath = String(body.keyPath || 'nginxonly.pem').trim();

    if (!/^[\w.-]+$/.test(ip)) {
        return sendJson(res, 400, { success: false, message: 'IP/Host Proxmox tidak valid.' });
    }

    const cmd = 'pvecm status 2>&1; echo "=== VM LIST ==="; qm list 2>&1; echo "=== CT LIST ==="; pct list 2>&1';
    const result = await executeSshCommand({ rawKeyPath: keyPath, user, ip, command: cmd, timeoutMs: 12000 });
    cleanupSafeKey(result.safeKey);

    if (!result.success && !result.stdout) {
        const errText = result.stderr || 'Gagal terhubung via SSH ke Proxmox.';
        const needsSshKey = /permission denied|publickey/i.test(errText);
        return sendJson(res, 400, {
            success: false,
            needsSshKey,
            message: needsSshKey
                ? `SSH Key (${keyPath}) belum terdaftar di ${user}@${ip}. Gunakan tombol "Pasang SSH Key ke Proxmox" di bawah (cukup 1x saja).`
                : `Gagal terhubung ke ${user}@${ip}: ${errText}`,
            output: errText,
        });
    }

    const summary = parseQuorumSummary(result.stdout || '');
    return sendJson(res, 200, {
        success: true,
        summary,
        output: result.stdout || result.stderr || '',
    });
}

/**
 * POST /api/proxmox/fix-quorum
 * Runs `pvecm expected <votes>` to immediately resolve "waiting for quorum ..."
 * and optionally starts stopped VM IDs (e.g. 118).
 */
async function handleProxmoxFixQuorum(req, res) {
    const body = await readJsonBody(req);
    const ip = String(body.ip || '10.10.10.10').trim();
    const user = String(body.user || 'root').trim();
    const keyPath = String(body.keyPath || 'nginxonly.pem').trim();
    const expectedVotes = Math.max(1, Math.min(9, parseInt(body.expectedVotes || '1', 10) || 1));
    const vmIdsRaw = String(body.startVmIds || '').trim();
    const vmIds = vmIdsRaw
        ? vmIdsRaw.split(/[,\s]+/).map((s) => s.trim()).filter((s) => /^\d{2,6}$/.test(s))
        : [];

    if (!/^[\w.-]+$/.test(ip)) {
        return sendJson(res, 400, { success: false, message: 'IP/Host Proxmox tidak valid.' });
    }

    const startPart = vmIds.length > 0
        ? vmIds.map((id) => `echo ">>> Menjalankan VM ${id}..."; (qm start ${id} 2>&1 || pct start ${id} 2>&1 || true)`).join('; ')
        : '';

    const cmd = [
        `echo ">>> Menjalankan: pvecm expected ${expectedVotes}"`,
        `pvecm expected ${expectedVotes} 2>&1`,
        'sleep 1',
        'echo "=== STATUS QUORUM TERKINI ==="',
        'pvecm status 2>&1',
        startPart,
    ].filter(Boolean).join('; ');

    const result = await executeSshCommand({ rawKeyPath: keyPath, user, ip, command: cmd, timeoutMs: 25000 });
    cleanupSafeKey(result.safeKey);

    if (!result.success && !result.stdout) {
        const errText = result.stderr || 'Gagal menjalankan pvecm expected.';
        const needsSshKey = /permission denied|publickey/i.test(errText);
        return sendJson(res, 400, {
            success: false,
            needsSshKey,
            message: needsSshKey
                ? `SSH Key (${keyPath}) belum terdaftar di ${user}@${ip}. Klik "Pasang SSH Key ke Proxmox" terlebih dahulu.`
                : `Gagal memperbaiki quorum: ${errText}`,
            output: errText,
        });
    }

    const summary = parseQuorumSummary(result.stdout || '');
    return sendJson(res, 200, {
        success: true,
        summary,
        message: summary.quorate
            ? `Quorum Proxmox BERHASIL dipulihkan (Quorate: Yes, Expected Votes: ${expectedVotes})${vmIds.length ? ` & VM ${vmIds.join(', ')} telah dipicu start.` : '.'}`
            : `Perintah pvecm expected ${expectedVotes} telah dikirim. Periksa output status di bawah.`,
        output: result.stdout || result.stderr || '',
    });
}

/**
 * POST /api/proxmox/setup-ssh
 * One-time SSH key registration to Proxmox host.
 * Runs `pvecm expected 1` first (non-fatal) because Proxmox /root/.ssh/authorized_keys
 * symlinks to /etc/pve/priv/authorized_keys which is read-only when cluster has no quorum!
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

    const os = require('os');
    const fs = require('fs');
    const { execFileSync } = require('child_process');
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
                message: `SSH Key (${keyName}) berhasil dipasang ke ${user}@${ip}! Kini tombol Fix Quorum bisa dipakai 1-klik tanpa password.`,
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
    handleProxmoxSetupSsh,
};
