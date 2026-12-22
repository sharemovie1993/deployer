const { spawn, execSync } = require('child_process');
const path = require('path');
const fs = require('fs');
const os = require('os');
const { getPresets } = require('./preset-store');
const { createSafeKeyFile, cleanupSafeKey, getSshArgs } = require('./ssh-helper');

const ROOT_DIR = path.join(__dirname, '..');
const activeProcesses = new Map();

function cancelProcess(id) {
    if (!id) {
        // Kill all active spawned processes if no id specified
        let stopped = 0;
        for (const [pId, proc] of activeProcesses.entries()) {
            try {
                if (process.platform === 'win32') {
                    execSync(`taskkill /pid ${proc.pid} /T /F`);
                } else {
                    proc.kill('SIGKILL');
                }
                stopped++;
            } catch (e) {}
            activeProcesses.delete(pId);
        }
        return stopped > 0;
    }

    const proc = activeProcesses.get(id);
    if (!proc) return false;

    try {
        if (process.platform === 'win32') {
            execSync(`taskkill /pid ${proc.pid} /T /F`);
        } else {
            proc.kill('SIGKILL');
        }
    } catch (e) {
        console.error('Error canceling process:', e.message);
    }
    activeProcesses.delete(id);
    return true;
}

function handleStreamQuickUpdate(req, res, parsedUrl) {
    const presetId = parsedUrl.searchParams.get('id');
    const presets = getPresets();
    const preset = presets.find(p => p.id === presetId);

    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    if (!preset) {
        res.write(`data: [UPDATE_FAILED] Preset dengan ID ${presetId} tidak ditemukan.\n\n`);
        res.end();
        return;
    }

    // Cancel any existing running update process for this preset
    cancelProcess(presetId);

    let keyPath;
    try {
        keyPath = createSafeKeyFile(preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem');
    } catch (err) {
        res.write(`data: [UPDATE_FAILED] Gagal membaca kunci SSH: ${err.message}\n\n`);
        res.end();
        return;
    }
    const buildMode = preset.buildMode || 'remote'; // 'remote', 'local', atau 'skip'
    const obfuscateMode = preset.obfuscate || 'N'; // 'N' = Trial & Error (Off), 'Y' = Proteksi HKI (On)
    const frontendOnly = parsedUrl.searchParams.get('frontendOnly') === 'true' || parsedUrl.searchParams.get('frontendOnly') === '1';
    const psArgs = [
        '-ExecutionPolicy', 'Bypass',
        '-File', path.join(ROOT_DIR, 'easy-update-remote.ps1'),
        '-Silent',
        '-TargetIP', preset.vpsIp || '',
        '-TargetUser', preset.vpsUser || 'asepsuryadi',
        '-KeyPath', keyPath,
        '-SudoPass', preset.vpsSudoPass || '',
        '-Project', preset.project || 'absenta',
        '-BuildMode', buildMode,
        '-Obfuscate', obfuscateMode
    ];
    if (frontendOnly) {
        psArgs.push('-FrontendOnly');
    }

    const projectLabel = preset.project === 'licensing' ? 'Server Lisensi' : (preset.project === 'undangan' ? 'Project Undangan Digital' : (preset.project === 'rekber' ? 'Project Rekening Bersama' : (preset.project === 'rfid-agent' ? 'Absenta RFID Agent (Headless Linux)' : 'Project Absenta')));
    const buildModeLabel = buildMode === 'skip'
        ? '🚀 Skip Build (Upload dist/ eksisting via SCP)'
        : buildMode === 'local'
            ? '🖥️ Local Build + SCP ke VPS'
            : '☁️ Remote Build di VPS';
    const obfLabel = obfuscateMode === 'Y' ? '🛡️ Aktif (Proteksi HKI Rilis)' : '⚡ Nonaktif (Build Cepat Trial & Error)';
    const scopeLabel = frontendOnly ? '🎨 Frontend Only (Skip Backend, Prisma & Tuning)' : '📦 Full Stack (Smart Build)';
    const logMsg = `[QUICK_UPDATE] Memulai Quick Update ke Server Target: ${preset.name} (${preset.vpsIp})\nProyek: ${projectLabel}\nCakupan: ${scopeLabel}\nMode Build: ${buildModeLabel}\nObfuscation (Pengacakan): ${obfLabel}\nCommand: powershell.exe ${psArgs.join(' ')}\n\n`;
    res.write(`data: ${logMsg.replace(/\n/g, '\ndata: ')}\n\n`);


    // Heartbeat every 10s to keep HTTP connection alive during long remote builds
    const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
    }, 10000);

    const psProcess = spawn('powershell.exe', psArgs);
    activeProcesses.set(presetId, psProcess);

    psProcess.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: [ERROR] ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.on('close', (code) => {
        clearInterval(heartbeat);
        activeProcesses.delete(presetId);
        if (code === 0) {
            res.write(`data: [UPDATE_COMPLETE]\n\n`);
        } else {
            res.write(`data: [UPDATE_FAILED] dengan exit code: ${code}\n\n`);
        }
        res.end();
    });

    req.on('close', () => {
        clearInterval(heartbeat);
    });
}

function handleStreamSeedWilayah(req, res, parsedUrl) {
    const presetId = parsedUrl.searchParams.get('id');
    const presets = getPresets();
    const preset = presets.find(p => p.id === presetId);

    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    if (!preset) {
        res.write(`data: [SEED_FAILED] Preset dengan ID ${presetId} tidak ditemukan.\n\n`);
        res.end();
        return;
    }

    cancelProcess(presetId);

    let keyPath;
    try {
        keyPath = createSafeKeyFile(preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem');
    } catch (err) {
        res.write(`data: [SEED_FAILED] Gagal membaca kunci SSH: ${err.message}\n\n`);
        res.end();
        return;
    }
    const psArgs = [
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-File', path.join(ROOT_DIR, 'easy-seed-wilayah-remote.ps1'),
        '-TargetIP', preset.vpsIp,
        '-TargetUser', preset.vpsUser || 'asepsuryadi',
        '-KeyPath', keyPath,
        '-SudoPass', preset.vpsSudoPass || '',
        '-Project', preset.project || 'absenta',
        '-Silent'
    ];

    const logMsg = `[SEED_WILAYAH] Memulai Remote Seed Full Wilayah Indonesia ke Server Target: ${preset.name} (${preset.vpsIp})...`;
    console.log(logMsg);
    res.write(`data: ${logMsg}\n\n`);

    const psProcess = spawn('powershell.exe', psArgs, { windowsHide: true });
    activeProcesses.set(presetId, psProcess);

    const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
    }, 10000);

    psProcess.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: [ERROR] ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.on('close', (code) => {
        clearInterval(heartbeat);
        activeProcesses.delete(presetId);
        if (code === 0) {
            res.write(`data: [SEED_COMPLETE] Sinkronisasi data wilayah Indonesia selesai!\n\n`);
        } else {
            res.write(`data: [SEED_FAILED] dengan exit code: ${code}\n\n`);
        }
        res.end();
    });

    req.on('close', () => {
        clearInterval(heartbeat);
    });
}

function handleStreamInstall(req, res, installParams) {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    const targetOS = installParams.targetOS || 'linux';
    const targetProject = installParams.targetProject || 'absenta';
    let psArgs = [];

    if (targetOS === 'linux' && targetProject === 'licensing') {
        const rawKey = installParams.vpsKeyPath || installParams.vpsKeyChoice || 'ls-key.pem';
        let keyPath = rawKey;
        try {
            keyPath = createSafeKeyFile(rawKey);
        } catch (e) {
            keyPath = path.isAbsolute(rawKey) ? rawKey : path.join(ROOT_DIR, rawKey);
        }

        psArgs = [
            '-ExecutionPolicy', 'Bypass',
            '-File', path.join(ROOT_DIR, 'deploy-licensing-remote.ps1'),
            '-Silent',
            '-TargetIP', installParams.vpsIp || '',
            '-TargetUser', installParams.vpsUser || 'asepsuryadi',
            '-KeyPath', keyPath,
            '-SudoPass', installParams.vpsSudoPass || '',
            '-TargetDomain', installParams.targetDomain || 'api.absenta.id',
            '-BrandDomains', installParams.brandDomains || 'eduhosta.id',
            '-CfToken', installParams.cfToken || '',
            '-DbUrl', installParams.dbUrl || 'postgresql://postgres:123123123@localhost:5432/orkestrator_licensing',
            '-InstallPostgres', installParams.postgresMode || 'Y'
        ];
    } else if (targetOS === 'linux' && targetProject === 'rfid-agent') {
        const rawKey = installParams.vpsKeyPath || installParams.vpsKeyChoice || 'nginxonly.pem';
        let keyPath = rawKey;
        try {
            keyPath = createSafeKeyFile(rawKey);
        } catch (e) {
            keyPath = path.isAbsolute(rawKey) ? rawKey : path.join(ROOT_DIR, rawKey);
        }

        psArgs = [
            '-ExecutionPolicy', 'Bypass',
            '-File', path.join(ROOT_DIR, 'deploy-rfid-agent-remote.ps1'),
            '-Silent',
            '-TargetIP', installParams.vpsIp || '',
            '-TargetUser', installParams.vpsUser || 'asepsuryadi',
            '-KeyPath', keyPath,
            '-SudoPass', installParams.vpsSudoPass || '',
            '-ServerUrl', installParams.rfidServerUrl || 'https://simulasi.absenta.id',
            '-DeviceId', installParams.rfidDeviceId || 'GATE-UHF-01',
            '-DeviceName', installParams.rfidDeviceName || 'Gerbang Utama 1',
            '-ReaderMode', installParams.rfidReaderMode || 'TCP_CLIENT',
            '-TcpHost', installParams.rfidTcpHost || '192.168.1.201',
            '-TcpPort', installParams.rfidTcpPort || '6000',
            '-SerialPath', installParams.rfidSerialPath || '/dev/ttyUSB0'
        ];
    } else if (targetOS === 'linux') {
        const rawKey = installParams.vpsKeyPath || installParams.vpsKeyChoice || 'nginxonly.pem';
        let keyPath = rawKey;
        try {
            keyPath = createSafeKeyFile(rawKey);
        } catch (e) {
            keyPath = path.isAbsolute(rawKey) ? rawKey : path.join(ROOT_DIR, rawKey);
        }

        let resolvedSslScenario = installParams.sslScenario || (installParams.deployScenario === 'saas-public' ? 'letsencrypt' : 'sync');
        const isPrivateTarget = /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/.test(installParams.vpsIp || '');
        if (isPrivateTarget && resolvedSslScenario === 'letsencrypt') {
            resolvedSslScenario = 'sync';
        }

        psArgs = [
            '-ExecutionPolicy', 'Bypass',
            '-File', path.join(ROOT_DIR, 'deploy-absenta-remote.ps1'),
            '-Silent',
            '-TargetIP', installParams.vpsIp || '',
            '-TargetUser', installParams.vpsUser || 'asepsuryadi',
            '-KeyPath', keyPath,
            '-SudoPass', installParams.vpsSudoPass || '',
            '-DeployScenario', installParams.deployScenario || 'saas-local',
            '-TargetDomain', installParams.targetDomain || '',
            '-BackendPort', installParams.backendPort || '3003',
            '-FrontendPort', installParams.frontendPort || '5175',
            '-sslScenario', resolvedSslScenario,
            '-cfToken', installParams.cfToken || '',
            '-DbUrl', installParams.dbUrl || '',
            '-InstallPostgres', installParams.postgresMode || 'Y',
            '-RedisMode', installParams.redisMode || 'Y',
            '-RedisUrl', installParams.redisUrl || 'redis://localhost:6379',
            '-InstallMinio', installParams.installMinio || 'Y',
            '-InstallCoturn', installParams.installCoturn || 'Y',
            '-DefaultTimezone', installParams.defaultTimezone || 'Asia/Jakarta',
            '-LicenseKey', installParams.licenseKey || '',
            '-SchoolName', installParams.schoolName || '',
            '-AdminEmail', installParams.adminEmail || ''
        ];
    } else {
        // Windows on-premise: deploy-onprem-windows.ps1
        const onpremScript = path.join(ROOT_DIR, 'deploy-onprem-windows.ps1');
        psArgs = [
            '-ExecutionPolicy', 'Bypass',
            '-File', onpremScript,
            '-Silent',
            '-BackendPort', installParams.backendPort || '3003',
            '-FrontendPort', installParams.frontendPort || '5175',
            '-ServerDomain', installParams.targetDomain || 'localhost',
            '-DeployScenario', installParams.deployScenario || 'saas-local',
            '-NodeName', installParams.schoolName || 'absenta-node-1'
        ];
    }

    const logMsg = `[START] Memulai Deployment ke OS: ${targetOS.toUpperCase()}\nCommand: powershell.exe ${psArgs.join(' ')}\n\n`;
    res.write(`data: ${logMsg.replace(/\n/g, '\ndata: ')}\n\n`);

    const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
    }, 10000);

    const psProcess = spawn('powershell.exe', psArgs);

    psProcess.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: [ERROR] ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.on('close', (code) => {
        clearInterval(heartbeat);
        if (code === 0) {
            res.write(`data: [INSTALL_COMPLETE]\n\n`);
        } else {
            res.write(`data: [INSTALL_FAILED] dengan exit code: ${code}\n\n`);
        }
        res.end();
    });

    req.on('close', () => {
        clearInterval(heartbeat);
    });
}

function handleStreamClusterInstall(req, res, parsedUrl) {
    const presets = getPresets();
    const presetId = parsedUrl.searchParams.get('presetId');
    const activePreset = (presetId && presets.find(p => p.id === presetId)) || presets.find(p => p.project !== 'licensing') || presets[0] || {};
    const defaultIp = activePreset.vpsIp || '';
    const defaultUser = activePreset.vpsUser || '';
    const defaultKey = activePreset.vpsKeyPath || activePreset.sshKeyChoice || 'nginxonly.pem';
    const defaultSudo = activePreset.vpsSudoPass || '1';

    const apiNodes = (parsedUrl.searchParams.get('apiNodes') || defaultIp).split(',').map(s => s.trim()).filter(Boolean);
    const waNode = parsedUrl.searchParams.get('waNode') || defaultIp;
    const loadBalancerNode = parsedUrl.searchParams.get('loadBalancerNode') || defaultIp;
    const dbNode = parsedUrl.searchParams.get('dbNode') || defaultIp;
    const targetUser = parsedUrl.searchParams.get('targetUser') || defaultUser;
    const rawKey = parsedUrl.searchParams.get('keyPath') || defaultKey;
    const sudoPass = parsedUrl.searchParams.get('sudoPass') || defaultSudo;
    const switchOnly = parsedUrl.searchParams.get('switchOnly') === 'true';
    const targetNodes = (parsedUrl.searchParams.get('targetNodes') || '').trim();

    let keyPath = rawKey;
    try {
        keyPath = createSafeKeyFile(rawKey);
    } catch (e) {
        keyPath = path.isAbsolute(rawKey) ? rawKey : path.join(ROOT_DIR, rawKey);
    }

    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    const psArgs = [
        '-ExecutionPolicy', 'Bypass',
        '-File', path.join(ROOT_DIR, 'deploy-cluster-remote.ps1'),
        '-Silent',
        '-ApiNodes', apiNodes.join(','),
        '-WaNode', waNode,
        '-LoadBalancerNode', loadBalancerNode,
        '-DbNode', dbNode,
        '-TargetUser', targetUser,
        '-KeyPath', keyPath,
        '-SudoPass', sudoPass
    ];
    if (switchOnly) {
        psArgs.push('-SwitchOnly');
    } else if (targetNodes) {
        psArgs.push('-TargetProvisionNodes', targetNodes);
    }

    const modeDesc = switchOnly
        ? '⚡ Update Saklar Load Balancer Instan (Switch-Only)'
        : (targetNodes ? `🎯 Provisioning Selektif (2B) — Node [${targetNodes}]` : '🚀 Full Multi-Node Provisioning & Zero-Touch .env Sync');
    const logMsg = `[CLUSTER_DEPLOY] Memulai ${modeDesc}...\nAPI Nodes: ${apiNodes.join(', ')}\nWA Node: ${waNode}\nLoad Balancer: ${loadBalancerNode}\nDB Node: ${dbNode}\n\n`;
    res.write(`data: ${logMsg.replace(/\n/g, '\ndata: ')}\n\n`);

    const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
    }, 10000);

    const psProcess = spawn('powershell.exe', psArgs);

    psProcess.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: [ERROR] ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.on('close', (code) => {
        clearInterval(heartbeat);
        if (code === 0) {
            res.write(`data: [INSTALL_COMPLETE]\n\n`);
        } else {
            res.write(`data: [INSTALL_FAILED] dengan exit code: ${code}\n\n`);
        }
        res.end();
    });

    req.on('close', () => {
        clearInterval(heartbeat);
    });
}

function handleStreamSetupSsh(req, res, parsedUrl) {
    const targetIp = parsedUrl.searchParams.get('targetIp') || '';
    const targetUser = parsedUrl.searchParams.get('targetUser') || 'asepsuryadi';
    const password = parsedUrl.searchParams.get('password') || '';
    const keyName = parsedUrl.searchParams.get('keyName') || 'nginxonly.pem';

    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    const psArgs = [
        '-ExecutionPolicy', 'Bypass',
        '-File', path.join(ROOT_DIR, 'easy-setup-ssh.ps1'),
        '-Silent',
        '-TargetIP', targetIp,
        '-TargetUser', targetUser,
        '-Password', password,
        '-KeyName', keyName
    ];

    const logMsg = `[SETUP_SSH] Memulai Registrasi SSH Key (${keyName}) ke VPS: ${targetUser}@${targetIp}...\n\n`;
    res.write(`data: ${logMsg.replace(/\n/g, '\ndata: ')}\n\n`);

    const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
    }, 10000);

    const psProcess = spawn('powershell.exe', psArgs);

    psProcess.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: [ERROR] ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.on('close', (code) => {
        clearInterval(heartbeat);
        if (code === 0) {
            res.write(`data: [INSTALL_COMPLETE]\n\n`);
        } else {
            res.write(`data: [INSTALL_FAILED] dengan exit code: ${code}\n\n`);
        }
        res.end();
    });

    req.on('close', () => {
        clearInterval(heartbeat);
    });
}

function handleStreamPm2Logs(req, res, parsedUrl) {
    const presetId = parsedUrl.searchParams.get('id');
    const appName = parsedUrl.searchParams.get('app') || 'all';
    const linesCount = parsedUrl.searchParams.get('lines') || '100';

    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    let proc;

    if (presetId && presetId !== 'local') {
        const presets = getPresets();
        const preset = presets.find(p => p.id === presetId);
        if (!preset) {
            res.write(`data: [ERROR] Preset server dengan ID ${presetId} tidak ditemukan.\n\n`);
            res.end();
            return;
        }

        const keyPath = createSafeKeyFile(preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem');
        const user = preset.vpsUser || 'asepsuryadi';
        const ip = preset.vpsIp;

        const logTarget = (appName && appName !== 'all') ? appName : '';
        const remoteCmd = `pm2 logs ${logTarget} --lines ${linesCount} --raw`.trim();

        res.write(`data: 📜 Memulai Stream Log Remote VPS via SSH: ${user}@${ip}\n`);
        res.write(`data: 📌 Target Aplikasi: ${appName === 'all' ? 'SEMUA Aplikasi (Gabungan)' : appName}\n\n`);

        const sshArgs = [
            '-i', keyPath,
            '-o', 'StrictHostKeyChecking=no',
            '-o', 'ConnectTimeout=10',
            `${user}@${ip}`,
            remoteCmd
        ];

        proc = spawn('ssh', sshArgs, { windowsHide: true });

        const cleanupKey = () => {
            if (keyPath && keyPath.includes('agy_key_') && fs.existsSync(keyPath)) {
                try { fs.unlinkSync(keyPath); } catch (e) {}
            }
        };

        proc.on('close', (code) => {
            cleanupKey();
        });

        req.on('close', () => {
            cleanupKey();
        });
    } else {
        res.write(`data: 📜 Membaca Log PM2 Lokal (Windows)...\n`);
        res.write(`data: 📌 Target Aplikasi: ${appName === 'all' ? 'SEMUA Aplikasi (Gabungan)' : appName}\n\n`);

        const pm2Args = ['logs'];
        if (appName && appName !== 'all') {
            pm2Args.push(appName);
        }
        pm2Args.push('--lines', linesCount, '--raw');

        const isWin = process.platform === 'win32';
        const cmd = isWin ? 'pm2.cmd' : 'pm2';
        proc = spawn(cmd, pm2Args, { windowsHide: true, shell: isWin });
    }

    const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
    }, 10000);

    proc.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    proc.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    proc.on('close', (code) => {
        clearInterval(heartbeat);
        res.write(`data: [LOG_STREAM_END] Sesi stream log dihentikan.\n\n`);
        res.end();
    });

    req.on('close', () => {
        clearInterval(heartbeat);
        try { proc.kill(); } catch (e) {}
    });
}

function handleStreamUndanganInstall(req, res, installParams) {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    const keyPath = installParams.vpsKeyPath ? createSafeKeyFile(installParams.vpsKeyPath) : (installParams.sshKeyChoice ? createSafeKeyFile(installParams.sshKeyChoice) : '');
    const psArgs = [
        '-ExecutionPolicy', 'Bypass',
        '-File', path.join(ROOT_DIR, 'deploy-undangan-remote.ps1'),
        '-Silent',
        '-TargetIP', installParams.vpsIp || '',
        '-TargetUser', installParams.vpsUser || 'asepsuryadi',
        '-KeyPath', keyPath,
        '-SudoPass', installParams.vpsSudoPass || '',
        '-TargetDomain', installParams.targetDomain || installParams.vpsIp || '',
        '-BackendPort', installParams.backendPort || '4001',
        '-LicenseServerUrl', installParams.licenseServerUrl || 'https://api.absenta.id',
        '-JwtSecret', installParams.jwtSecret || 'super-secret-jwt-key-undangan-digital-2026',
        '-DbUrl', installParams.dbUrl || 'file:./dev.db',
        '-sslScenario', installParams.sslScenario || 'auto',
        '-cfToken', installParams.cfToken || ''
    ];

    const logMsg = `[START] Memulai Deployment Project Undangan Digital ke Linux VPS (${installParams.vpsIp})\nCommand: powershell.exe ${psArgs.join(' ')}\n\n`;
    res.write(`data: ${logMsg.replace(/\n/g, '\ndata: ')}\n\n`);

    const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
    }, 10000);

    const psProcess = spawn('powershell.exe', psArgs);

    psProcess.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: [ERROR] ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.on('close', (code) => {
        clearInterval(heartbeat);
        if (keyPath) cleanupSafeKey(keyPath);
        if (code === 0) {
            res.write(`data: [INSTALL_COMPLETE]\n\n`);
        } else {
            res.write(`data: [INSTALL_FAILED] dengan exit code: ${code}\n\n`);
        }
        res.end();
    });

    req.on('close', () => {
        clearInterval(heartbeat);
        if (keyPath) cleanupSafeKey(keyPath);
    });
}

function handleStreamHardening(req, res, parsedUrl) {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    const presetId = parsedUrl.searchParams.get('id');
    const presets = getPresets();
    const preset = presets.find(p => p.id === presetId);

    const targetIp = preset ? preset.vpsIp : (parsedUrl.searchParams.get('ip') || '10.10.10.99');
    const targetUser = preset ? (preset.vpsUser || 'asep') : (parsedUrl.searchParams.get('user') || 'asep');
    const rawKey = preset ? (preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem') : (parsedUrl.searchParams.get('key') || 'nginxonly.pem');
    const sudoPass = preset ? (preset.vpsSudoPass || '1') : (parsedUrl.searchParams.get('sudoPass') || '1');

    let keyPath;
    try {
        keyPath = createSafeKeyFile(rawKey);
    } catch (err) {
        res.write(`data: [HARDENING_FAILED] Gagal membaca SSH key: ${err.message}\n\n`);
        res.end();
        return;
    }

    const psArgs = [
        '-ExecutionPolicy', 'Bypass',
        '-File', path.join(ROOT_DIR, 'easy-hardening.ps1'),
        '-Silent',
        '-TargetIP', targetIp,
        '-TargetUser', targetUser,
        '-KeyPath', keyPath,
        '-SudoPass', sudoPass
    ];

    const logMsg = `[START] Memulai Hardening Server Produksi (${targetUser}@${targetIp})\nCommand: powershell.exe ${psArgs.join(' ')}\n\n`;
    res.write(`data: ${logMsg.replace(/\n/g, '\ndata: ')}\n\n`);

    const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
    }, 10000);

    const proc = spawn('powershell.exe', psArgs);

    proc.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    proc.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: [WARN] ${line.trim()}\n\n`);
            }
        });
    });

    proc.on('close', (code) => {
        clearInterval(heartbeat);
        if (keyPath) cleanupSafeKey(keyPath);
        if (code === 0) {
            res.write(`data: [HARDENING_COMPLETE] Server berhasil di-hardening penuh!\n\n`);
        } else {
            res.write(`data: [HARDENING_FAILED] Proses selesai dengan kode error: ${code}\n\n`);
        }
        res.end();
    });

    req.on('close', () => {
        clearInterval(heartbeat);
        if (keyPath) cleanupSafeKey(keyPath);
        try { proc.kill(); } catch (e) {}
    });
}

function handleStreamTuning(req, res, parsedUrl) {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    const presetId = parsedUrl.searchParams.get('id');
    const presets = getPresets();
    const preset = presets.find(p => p.id === presetId);

    const targetIp = preset ? preset.vpsIp : (parsedUrl.searchParams.get('ip') || '10.10.10.99');
    const targetUser = preset ? (preset.vpsUser || 'asep') : (parsedUrl.searchParams.get('user') || 'asep');
    const rawKey = preset ? (preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem') : (parsedUrl.searchParams.get('key') || 'nginxonly.pem');
    const sudoPass = preset ? (preset.vpsSudoPass || '1') : (parsedUrl.searchParams.get('sudoPass') || '1');
    const tz = parsedUrl.searchParams.get('tz') || 'UTC';
    const role = parsedUrl.searchParams.get('role') || 'all-in-one';

    let keyPath;
    try {
        keyPath = createSafeKeyFile(rawKey);
    } catch (err) {
        res.write(`data: [TUNING_FAILED] Gagal membaca SSH key: ${err.message}\n\n`);
        res.end();
        return;
    }

    const psArgs = [
        '-ExecutionPolicy', 'Bypass',
        '-File', path.join(ROOT_DIR, 'easy-tuning.ps1'),
        '-Silent',
        '-TargetIP', targetIp,
        '-TargetUser', targetUser,
        '-KeyPath', keyPath,
        '-SudoPass', sudoPass,
        '-Timezone', tz,
        '-Role', role
    ];

    const logMsg = `[START] Memulai Tuning Kernel & Sistem Linux (${targetUser}@${targetIp})\nZona Waktu: ${tz} | Role: ${role}\nCommand: powershell.exe ${psArgs.join(' ')}\n\n`;
    res.write(`data: ${logMsg.replace(/\n/g, '\ndata: ')}\n\n`);

    const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
    }, 10000);

    const proc = spawn('powershell.exe', psArgs);

    proc.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    proc.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: [WARN] ${line.trim()}\n\n`);
            }
        });
    });

    proc.on('close', (code) => {
        clearInterval(heartbeat);
        if (keyPath) cleanupSafeKey(keyPath);
        if (code === 0) {
            res.write(`data: [TUNING_COMPLETE] Tuning kernel dan sistem sukses diterapkan!\n\n`);
        } else {
            res.write(`data: [TUNING_FAILED] Proses selesai dengan kode error: ${code}\n\n`);
        }
        res.end();
    });

    req.on('close', () => {
        clearInterval(heartbeat);
        if (keyPath) cleanupSafeKey(keyPath);
        try { proc.kill(); } catch (e) {}
    });
}

function handleStreamUpdateDomain(req, res, parsedUrl) {
    const presetId = parsedUrl.searchParams.get('id');
    const oldSubdomain = parsedUrl.searchParams.get('oldSubdomain') || '';
    const newSubdomain = parsedUrl.searchParams.get('newSubdomain') || '';
    const baseDomain = parsedUrl.searchParams.get('baseDomain') || 'absenta.id';
    const customDomain = parsedUrl.searchParams.get('customDomain') || '';

    const presets = getPresets();
    const preset = presets.find(p => p.id === presetId);

    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    if (!preset) {
        res.write(`data: [DOMAIN_UPDATE_FAILED] Preset dengan ID ${presetId} tidak ditemukan.\n\n`);
        res.end();
        return;
    }

    cancelProcess(presetId);

    let keyPath;
    try {
        keyPath = createSafeKeyFile(preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem');
    } catch (err) {
        res.write(`data: [DOMAIN_UPDATE_FAILED] Gagal membaca kunci SSH: ${err.message}\n\n`);
        res.end();
        return;
    }

    const psArgs = [
        '-ExecutionPolicy', 'Bypass',
        '-File', path.join(ROOT_DIR, 'easy-update-config.ps1'),
        '-Silent',
        '-TargetIP', preset.vpsIp || '',
        '-TargetUser', preset.vpsUser || 'asepsuryadi',
        '-KeyPath', keyPath,
        '-SudoPass', preset.vpsSudoPass || '',
        '-OldSubdomain', oldSubdomain,
        '-NewSubdomain', newSubdomain,
        '-NewBaseDomain', baseDomain,
        '-CustomDomain', customDomain
    ];

    const targetDesc = customDomain ? customDomain : (newSubdomain ? `${newSubdomain}.${baseDomain}` : baseDomain);
    const logMsg = `[DOMAIN_UPDATE] Memulai guided domain update untuk server: ${preset.name} (${preset.vpsIp})\nDomain Baru: https://${targetDesc}\nSubdomain: ${oldSubdomain || '(default)'} -> ${newSubdomain || '(default)'}\n\n`;
    res.write(`data: ${logMsg.replace(/\n/g, '\ndata: ')}\n\n`);

    const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
    }, 10000);

    const psProcess = spawn('powershell.exe', psArgs);
    activeProcesses.set(presetId, psProcess);

    psProcess.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: [ERROR] ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.on('close', (code) => {
        clearInterval(heartbeat);
        activeProcesses.delete(presetId);
        if (keyPath) cleanupSafeKey(keyPath);
        if (code === 0) {
            res.write(`data: [DOMAIN_UPDATE_COMPLETE] Domain berhasil diperbarui ke: https://${targetDesc}\n\n`);
        } else {
            res.write(`data: [DOMAIN_UPDATE_FAILED] Proses selesai dengan kode error: ${code}\n\n`);
        }
        res.end();
    });

    req.on('close', () => {
        clearInterval(heartbeat);
        if (keyPath) cleanupSafeKey(keyPath);
    });
}

function handleStreamFactoryReset(req, res, parsedUrl) {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    const presetId = parsedUrl.searchParams.get('id');
    const presets = getPresets();
    const preset = presetId ? presets.find(p => p.id === presetId) : null;

    const targetIp = preset ? preset.vpsIp : (parsedUrl.searchParams.get('ip') || '');
    const targetUser = preset ? (preset.vpsUser || 'asep') : (parsedUrl.searchParams.get('user') || 'asep');
    const rawKey = preset ? (preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem') : (parsedUrl.searchParams.get('key') || 'nginxonly.pem');
    const sudoPass = preset ? (preset.vpsSudoPass || '1') : (parsedUrl.searchParams.get('sudoPass') || '1');
    const purgeMode = parsedUrl.searchParams.get('mode') || '1'; // '1' = Standar, '2' = Total Wipe

    if (!targetIp) {
        res.write(`data: [PURGE_FAILED] Target IP tidak boleh kosong.\n\n`);
        res.end();
        return;
    }

    const processKey = presetId || `purge-${targetIp}`;
    cancelProcess(processKey);

    let keyPath;
    try {
        keyPath = createSafeKeyFile(rawKey);
    } catch (err) {
        res.write(`data: [PURGE_FAILED] Gagal membaca SSH key: ${err.message}\n\n`);
        res.end();
        return;
    }

    const psArgs = [
        '-ExecutionPolicy', 'Bypass',
        '-File', path.join(ROOT_DIR, 'easy-purge.ps1'),
        '-Silent',
        '-TargetIP', targetIp,
        '-TargetUser', targetUser,
        '-KeyPath', keyPath,
        '-SudoPass', sudoPass,
        '-PurgeMode', purgeMode
    ];

    const modeLabel = purgeMode === '2' ? '⚠️ Total Wipe (/var/www dibersihkan penuh)' : 'Standard Absenta Purge';
    const logMsg = `[START] Memulai Factory Reset VPS (${targetUser}@${targetIp})\nMode: ${modeLabel}\nMenghapus: Caddy, WireGuard, Node.js, PM2, Postgres, Redis, MinIO, SSL configs\nCommand: powershell.exe ${psArgs.join(' ')}\n\n`;
    res.write(`data: ${logMsg.replace(/\n/g, '\ndata: ')}\n\n`);

    const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
    }, 10000);

    const proc = spawn('powershell.exe', psArgs);
    activeProcesses.set(processKey, proc);

    proc.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    proc.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: [WARN] ${line.trim()}\n\n`);
            }
        });
    });

    proc.on('close', (code) => {
        clearInterval(heartbeat);
        activeProcesses.delete(processKey);
        if (keyPath) cleanupSafeKey(keyPath);
        if (code === 0) {
            res.write(`data: [PURGE_COMPLETE] Factory Reset VPS selesai! Server telah kembali ke status kertas kosong.\n\n`);
        } else {
            res.write(`data: [PURGE_FAILED] Proses selesai dengan kode error: ${code}\n\n`);
        }
        res.end();
    });

    req.on('close', () => {
        clearInterval(heartbeat);
        if (keyPath) cleanupSafeKey(keyPath);
    });
}

function handleStreamOtaRelease(req, res, parsedUrl) {
    const releaseNotes = parsedUrl.searchParams.get('notes') || 'Pembaruan rutin fitur dan stabilitas Absenta';
    const skipBuild = parsedUrl.searchParams.get('skipBuild') === 'true';

    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive'
    });

    const psArgs = [
        '-ExecutionPolicy', 'Bypass',
        '-File', path.join(ROOT_DIR, 'easy-update-ota.ps1'),
        '-Silent',
        '-ReleaseNotes', releaseNotes
    ];
    if (skipBuild) {
        psArgs.push('-SkipBuild');
    }

    const hasR2 = fs.existsSync(path.join(ROOT_DIR, '.env.r2'));
    const initMsg = hasR2
        ? `[OTA] Memulai Rilis Bundle OTA Mobile ke Cloudflare R2 (ota.absenta.id)...`
        : `[OTA] Memulai Rilis Bundle OTA Mobile ke Server OTA (103.127.133.113 / ota.absenta.id)...`;
    res.write(`data: ${initMsg}\n\n`);

    const heartbeat = setInterval(() => {
        res.write(': heartbeat\n\n');
    }, 10000);

    const psProcess = spawn('powershell.exe', psArgs);

    psProcess.stdout.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.stderr.on('data', (data) => {
        const lines = data.toString().split('\n');
        lines.forEach(line => {
            if (line.trim()) {
                res.write(`data: [ERROR] ${line.trim()}\n\n`);
            }
        });
    });

    psProcess.on('close', (code) => {
        clearInterval(heartbeat);
        if (code === 0) {
            res.write(`data: [OTA_COMPLETE] Rilis OTA Mobile berhasil dipublikasikan ke ota.absenta.id!\n\n`);
        } else {
            res.write(`data: [OTA_FAILED] Rilis OTA gagal dengan kode error: ${code}\n\n`);
        }
        res.end();
    });

    req.on('close', () => {
        clearInterval(heartbeat);
        try { psProcess.kill(); } catch {}
    });
}

module.exports = {
    handleStreamQuickUpdate,
    handleStreamSeedWilayah,
    handleStreamInstall,
    handleStreamUndanganInstall,
    handleStreamClusterInstall,
    handleStreamSetupSsh,
    handleStreamPm2Logs,
    handleStreamHardening,
    handleStreamTuning,
    handleStreamUpdateDomain,
    handleStreamFactoryReset,
    handleStreamOtaRelease,
    cancelProcess
};

