const fs = require('fs');
const path = require('path');

const { handleGetPresets, handleSavePreset, handleDeletePreset } = require('./controllers/preset.controller');
const { handleTestConnection, handleFixPortConflict, handleCheckDomainConfig } = require('./controllers/connection.controller');
const { handleServerHealth, handleGatewayHealth, handleSmartHealth, handlePm2List, handleRestartService, handleFlushPm2Logs } = require('./controllers/health.controller');
const { handleAuditTunnels, handleFixTunnels, handleCleanGhostTunnels, handleRemoveSelectedTunnel, handleWatchdogStatus } = require('./controllers/tunnel.controller');
const { handleBrowseFile, handleTestSsh, handleTestDb, handleCreateDb, handleRegisterLicense, handleVerifyLicense, handleRequestMigrationOtp, handleConfirmMigrationOtp, handleSaveConfig, handleTestClusterNodes, handleTestLoadBalancer, handleSyncCloudflareDns } = require('./controllers/installer.controller');
const { handleAuditHardeningTuning } = require('./controllers/audit.controller');
const { handleBenchmarkIops } = require('./controllers/benchmark.controller');
const { handleGetGitStatus } = require('./controllers/git.controller');
const { handleStreamCbtStressTest, handleStopCbtStressTest } = require('./controllers/stress.controller');
const { handleRunBackup, handleListBackups, handleDownloadBackup, handleGetBackupSchedule, handleSaveBackupSchedule } = require('./controllers/backup.controller');
const { handleAndroidBuildStatus, handleAndroidBuildStream, handleAndroidBuildDownload, handleAndroidBuildOpenFolder, handleAndroidBuildCancel, handleAndroidUploadOtaApk, handleAndroidBuildUpdateVersion } = require('./controllers/android-build.controller');
const { handleProxmoxStatus, handleProxmoxFixQuorum, handleProxmoxVmAction, handleProxmoxSetupSsh } = require('./controllers/proxmox.controller');

const {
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
} = require('./sse');

const ROOT_DIR = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT_DIR, 'public');
const UPLOADS_DIR = path.join(ROOT_DIR, 'uploads');

if (!fs.existsSync(UPLOADS_DIR)) {
    fs.mkdirSync(UPLOADS_DIR, { recursive: true });
}

function serveFile(res, filePath, contentType) {
    fs.readFile(filePath, (err, data) => {
        if (err) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('File Not Found');
            return;
        }
        res.writeHead(200, { 'Content-Type': contentType });
        res.end(data);
    });
}

function serveHtmlWithIncludes(res, filePath) {
    fs.readFile(filePath, 'utf8', (err, content) => {
        if (err) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('File Not Found');
            return;
        }
        const assembled = content.replace(/<!--\s*@@include\(['"]([^'"]+)['"]\)\s*-->/g, (match, includePath) => {
            const targetPath = path.join(PUBLIC_DIR, includePath);
            if (fs.existsSync(targetPath)) {
                return fs.readFileSync(targetPath, 'utf8');
            }
            console.warn(`[Template Warning] Include file not found: ${targetPath}`);
            return match;
        });
        res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
        res.end(assembled);
    });
}

function handleRequest(req, res) {
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

    if (req.method === 'OPTIONS') {
        res.writeHead(204);
        res.end();
        return;
    }

    const parsedUrl = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    const pathname = parsedUrl.pathname;

    if (pathname === '/favicon.ico') {
        res.writeHead(204);
        res.end();
        return;
    }

    // Static Files Handler
    if (pathname === '/' || pathname === '/index.html') {
        serveHtmlWithIncludes(res, path.join(PUBLIC_DIR, 'index.html'));
        return;
    }
    if (pathname.startsWith('/css/')) {
        serveFile(res, path.join(PUBLIC_DIR, pathname), 'text/css');
        return;
    }
    if (pathname.startsWith('/js/')) {
        serveFile(res, path.join(PUBLIC_DIR, pathname), 'application/javascript');
        return;
    }

    // 1. Preset Management API
    if (pathname === '/api/presets' && req.method === 'GET') return handleGetPresets(req, res);
    if (pathname === '/api/presets' && req.method === 'POST') return handleSavePreset(req, res);
    if (pathname === '/api/presets' && req.method === 'DELETE') return handleDeletePreset(req, res, parsedUrl);
    if (pathname === '/api/git-status' && req.method === 'GET') return handleGetGitStatus(req, res, parsedUrl);

    // 2. SSH Connection & Port Resolution
    if (pathname === '/api/test-connection' && req.method === 'GET') return handleTestConnection(req, res, parsedUrl);
    if (pathname === '/api/fix-port-conflict' && req.method === 'GET') return handleFixPortConflict(req, res, parsedUrl);
    if (pathname === '/api/check-domain-config' && req.method === 'GET') return handleCheckDomainConfig(req, res, parsedUrl);

    // 3. System Health & PM2 Management
    if (pathname === '/api/server-health' && (req.method === 'GET' || req.method === 'POST')) return handleServerHealth(req, res, parsedUrl);
    if (pathname === '/api/gateway-health' && (req.method === 'GET' || req.method === 'POST')) return handleGatewayHealth(req, res, parsedUrl);
    if (pathname === '/api/smart-health' && (req.method === 'GET' || req.method === 'POST')) return handleSmartHealth(req, res, parsedUrl);
    if (pathname === '/api/pm2-list' && (req.method === 'GET' || req.method === 'POST')) return handlePm2List(req, res, parsedUrl);
    if (pathname === '/api/restart-service' && (req.method === 'GET' || req.method === 'POST')) return handleRestartService(req, res, parsedUrl);
    if (pathname === '/api/flush-pm2-logs' && (req.method === 'GET' || req.method === 'POST')) return handleFlushPm2Logs(req, res, parsedUrl);

    // 4. WireGuard Tunnel Tools & Watchdog
    if (pathname === '/api/watchdog-status' && (req.method === 'GET' || req.method === 'POST')) return handleWatchdogStatus(req, res, parsedUrl);
    if (pathname === '/api/audit-tunnels' && (req.method === 'GET' || req.method === 'POST')) return handleAuditTunnels(req, res, parsedUrl);
    if (pathname === '/api/fix-tunnels' && (req.method === 'GET' || req.method === 'POST')) return handleFixTunnels(req, res, parsedUrl);
    if (pathname === '/api/clean-ghost-tunnels' && (req.method === 'GET' || req.method === 'POST')) return handleCleanGhostTunnels(req, res, parsedUrl);
    if (pathname === '/api/remove-selected-tunnel' && (req.method === 'GET' || req.method === 'POST')) return handleRemoveSelectedTunnel(req, res, parsedUrl);

    // 5. Installer Wizard Tools
    if (pathname === '/api/browse-file' && req.method === 'GET') return handleBrowseFile(req, res, parsedUrl);
    if (pathname === '/api/test-ssh' && req.method === 'POST') return handleTestSsh(req, res);
    if (pathname === '/api/test-db' && req.method === 'POST') return handleTestDb(req, res);
    if (pathname === '/api/create-db' && req.method === 'POST') return handleCreateDb(req, res);
    if (pathname === '/api/register-license' && req.method === 'POST') return handleRegisterLicense(req, res);
    if (pathname === '/api/verify-license' && req.method === 'POST') return handleVerifyLicense(req, res);
    if (pathname === '/api/request-migration-otp' && req.method === 'POST') return handleRequestMigrationOtp(req, res);
    if (pathname === '/api/confirm-migration-otp' && req.method === 'POST') return handleConfirmMigrationOtp(req, res);
    if (pathname === '/api/save-config' && req.method === 'POST') return handleSaveConfig(req, res);
    if (pathname === '/api/test-cluster-nodes' && req.method === 'POST') return handleTestClusterNodes(req, res);
    if (pathname === '/api/test-load-balancer' && req.method === 'POST') return handleTestLoadBalancer(req, res);
    if (pathname === '/api/cloudflare/sync-dns' && req.method === 'POST') return handleSyncCloudflareDns(req, res);
    if (pathname === '/api/stream-cbt-stress' && req.method === 'GET') return handleStreamCbtStressTest(req, res, parsedUrl);
    if (pathname === '/api/stop-cbt-stress' && req.method === 'POST') return handleStopCbtStressTest(req, res);

    // 6. Hardening & Tuning Audit API
    if (pathname === '/api/audit-hardening-tuning' && (req.method === 'GET' || req.method === 'POST')) return handleAuditHardeningTuning(req, res, parsedUrl);
    if (pathname === '/api/benchmark-iops' && (req.method === 'GET' || req.method === 'POST')) return handleBenchmarkIops(req, res, parsedUrl);

    // 6b. 1-Click Database (PostgreSQL) & Redis Backup API
    if (pathname === '/api/backup-now' && (req.method === 'GET' || req.method === 'POST')) return handleRunBackup(req, res, parsedUrl);
    if (pathname === '/api/backup-list' && req.method === 'GET') return handleListBackups(req, res, parsedUrl);
    if (pathname === '/api/backup-download' && req.method === 'GET') return handleDownloadBackup(req, res, parsedUrl);
    if (pathname === '/api/backup-schedule' && req.method === 'GET') return handleGetBackupSchedule(req, res, parsedUrl);
    if (pathname === '/api/backup-schedule' && req.method === 'POST') return handleSaveBackupSchedule(req, res, parsedUrl);

    // 6c. Local Android APK & Play Store AAB Builder API
    if (pathname === '/api/android-build/status' && req.method === 'GET') return handleAndroidBuildStatus(req, res);
    if (pathname === '/api/android-build/stream' && req.method === 'GET') return handleAndroidBuildStream(req, res, parsedUrl);
    if (pathname === '/api/android-build/download' && req.method === 'GET') return handleAndroidBuildDownload(req, res, parsedUrl);
    if (pathname === '/api/android-build/open-folder' && req.method === 'POST') return handleAndroidBuildOpenFolder(req, res);
    if (pathname === '/api/android-build/cancel' && req.method === 'POST') return handleAndroidBuildCancel(req, res);
    if (pathname === '/api/android-build/upload-ota-apk' && req.method === 'GET') return handleAndroidUploadOtaApk(req, res);
    if (pathname === '/api/android-build/version' && req.method === 'POST') return handleAndroidBuildUpdateVersion(req, res);

    // 6d. Proxmox Cluster Quorum Rescue & Online PVE Tools API
    if (pathname === '/api/proxmox/status' && req.method === 'POST') return handleProxmoxStatus(req, res);
    if (pathname === '/api/proxmox/fix-quorum' && req.method === 'POST') return handleProxmoxFixQuorum(req, res);
    if (pathname === '/api/proxmox/vm-action' && req.method === 'POST') return handleProxmoxVmAction(req, res);
    if (pathname === '/api/proxmox/setup-ssh' && req.method === 'POST') return handleProxmoxSetupSsh(req, res);

    // 7. SSE Real-Time Stream Handlers
    if (pathname === '/api/stream-quick-update' && req.method === 'GET') return handleStreamQuickUpdate(req, res, parsedUrl);
    if (pathname === '/api/stream-seed-wilayah' && req.method === 'GET') return handleStreamSeedWilayah(req, res, parsedUrl);
    if (pathname === '/api/stream-install' && req.method === 'GET') return handleStreamInstall(req, res, global.installParams || {});
    if (pathname === '/api/stream-undangan-install' && req.method === 'GET') return handleStreamUndanganInstall(req, res, global.installParams || {});
    if (pathname === '/api/stream-cluster-install' && req.method === 'GET') return handleStreamClusterInstall(req, res, parsedUrl);
    if (pathname === '/api/stream-setup-ssh' && req.method === 'GET') return handleStreamSetupSsh(req, res, parsedUrl);
    if (pathname === '/api/stream-pm2-logs' && req.method === 'GET') return handleStreamPm2Logs(req, res, parsedUrl);
    if (pathname === '/api/stream-hardening' && req.method === 'GET') return handleStreamHardening(req, res, parsedUrl);
    if (pathname === '/api/stream-tuning' && req.method === 'GET') return handleStreamTuning(req, res, parsedUrl);
    if (pathname === '/api/stream-update-domain' && req.method === 'GET') return handleStreamUpdateDomain(req, res, parsedUrl);
    if (pathname === '/api/stream-factory-reset' && req.method === 'GET') return handleStreamFactoryReset(req, res, parsedUrl);
    if (pathname === '/api/stream-ota-release' && req.method === 'GET') return handleStreamOtaRelease(req, res, parsedUrl);

    if ((pathname === '/api/quick-update/cancel' || pathname === '/api/factory-reset/cancel') && req.method === 'POST') {
        const presetId = parsedUrl.searchParams.get('id') || parsedUrl.searchParams.get('key');
        cancelProcess(presetId);
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: true, message: 'Proses pembatalan dikirim.' }));
        return;
    }

    // 404 Fallback
    res.writeHead(404, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: false, message: `Rute API '${pathname}' tidak ditemukan.` }));
}

module.exports = {
    handleRequest
};
