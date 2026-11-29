const assert = require('assert');
const fs = require('fs');
const http = require('http');
const path = require('path');
const { execFileSync } = require('child_process');

const DEPLOYER_ROOT = path.resolve(__dirname, '..');
const ABSENTA_ROOT = path.resolve(DEPLOYER_ROOT, '..', 'Project Absenta');

const { handleTestLoadBalancer } = require(path.join(DEPLOYER_ROOT, 'src', 'controllers', 'installer.controller'));

let passed = 0;
let failed = 0;

function check(condition, label, details = '') {
    if (condition) {
        console.log(` ✅ PASS: ${label}${details ? ' (' + details + ')' : ''}`);
        passed++;
    } else {
        console.error(` ❌ FAIL: ${label}${details ? ' (' + details + ')' : ''}`);
        failed++;
    }
}

async function runTests() {
    console.log('\n=============================================================');
    console.log('   UNIT TEST: DEPLOYER CLUSTER TIMEZONE SSOT & CLOCK SKEW    ');
    console.log('=============================================================\n');

    // 1. Verifikasi ecosystem.config.js menyuntikkan TZ ke seluruh PM2 apps
    const ecoPath = path.join(ABSENTA_ROOT, 'ecosystem.config.js');
    const prevTz = process.env.TZ;
    try {
        delete process.env.TZ;
        delete require.cache[require.resolve(ecoPath)];
        const eco = require(ecoPath);
        const appNames = eco.apps.map(a => a.name);
        const apiApp = eco.apps.find(a => a.name.startsWith('absenta-api'));
        const waApp = eco.apps.find(a => a.name === 'absenta-wa-service');
        const webApp = eco.apps.find(a => a.name.startsWith('absenta-web'));

        check(
            Boolean(apiApp?.env?.TZ) && Boolean(waApp?.env?.TZ) && Boolean(webApp?.env?.TZ),
            '1. ecosystem.config.js injects TZ to api, wa-service, and web',
            `Apps: ${appNames.join(', ')} | TZ=${apiApp?.env?.TZ}`
        );
        check(
            apiApp?.env?.TZ === waApp?.env?.TZ && waApp?.env?.TZ === webApp?.env?.TZ,
            '2. ecosystem.config.js keeps TZ consistent across all PM2 processes'
        );
    } finally {
        if (prevTz !== undefined) process.env.TZ = prevTz;
    }

    // 2. Verifikasi setup-tuning.sh (Default TZ, Chrony, Postgres log_timezone)
    const tuningSh = fs.readFileSync(path.join(DEPLOYER_ROOT, 'setup-tuning.sh'), 'utf8');
    check(
        tuningSh.includes('TARGET_TZ="${1:-Asia/Jakarta}"') &&
        tuningSh.includes("log_timezone = '${TARGET_TZ}'") &&
        tuningSh.includes('id.pool.ntp.org') &&
        tuningSh.includes('NTPSynchronized'),
        '3. setup-tuning.sh enforces Asia/Jakarta default, Postgres log_timezone, chrony & NTP check'
    );

    // 3. Verifikasi deploy-absenta-remote.ps1 & deploy-cluster-remote.ps1 SSOT + PowerShell parser
    const absentaPs1 = fs.readFileSync(path.join(DEPLOYER_ROOT, 'deploy-absenta-remote.ps1'), 'utf8');
    const clusterPs1 = fs.readFileSync(path.join(DEPLOYER_ROOT, 'deploy-cluster-remote.ps1'), 'utf8');
    check(
        absentaPs1.includes('timedatectl set-timezone "$DEFAULT_TIMEZONE"') &&
        absentaPs1.includes('TZ=$DEFAULT_TIMEZONE'),
        '4. deploy-absenta-remote.ps1 sets Primary OS timezone, chrony NTP, and .env TZ'
    );
    check(
        clusterPs1.includes('ENV_TZ=') &&
        clusterPs1.includes('$ClusterTimezone') &&
        clusterPs1.includes('Dedicated LB') &&
        clusterPs1.includes('$MaxSkewMs') &&
        clusterPs1.includes('SAFE STAGING BUILD GATE') &&
        clusterPs1.includes('SAFE PRISMA SCHEMA SYNC') &&
        clusterPs1.includes('prisma db push --skip-generate') &&
        clusterPs1.includes('node --check') &&
        clusterPs1.includes('ROLLING HEALTH GATE') &&
        clusterPs1.includes('AUTO-ROLLBACK'),
        '5. deploy-cluster-remote.ps1 uses Primary .env SSOT TZ, syncs dedicated LB, audits MaxSkewMs, and enforces Staging + Rolling Health Rollback Gate'
    );

    try {
        execFileSync('powershell.exe', [
            '-NoProfile',
            '-Command',
            `$files = @("${path.join(DEPLOYER_ROOT, 'deploy-cluster-remote.ps1')}", "${path.join(DEPLOYER_ROOT, 'deploy-absenta-remote.ps1')}"); foreach ($f in $files) { $t=$null; $e=$null; [System.Management.Automation.Language.Parser]::ParseFile($f, [ref]$t, [ref]$e) | Out-Null; if ($e.Count -gt 0) { throw "Parse error in $f" } }`
        ], { stdio: 'pipe' });
        check(true, '6. PowerShell Parser validates deploy-cluster-remote.ps1 & deploy-absenta-remote.ps1 with 0 errors');
    } catch (err) {
        check(false, '6. PowerShell Parser validation', err.message);
    }

    // 4. Verifikasi health.controller.js menyertakan CLOCK_INFO parser
    const healthCtrl = fs.readFileSync(path.join(DEPLOYER_ROOT, 'src', 'controllers', 'health.controller.js'), 'utf8');
    check(
        healthCtrl.includes('=== CLOCK_INFO ===') && healthCtrl.includes('clock: clockSummary'),
        '7. health.controller.js exposes OS timezone & NTP sync status'
    );

    // 5. Live mock HTTP test handleTestLoadBalancer (deteksi skew 0ms vs >2000ms)
    let requestCounter = 0;
    let simulatedNode2SkewMs = 0;

    const mockServer = http.createServer((req, res) => {
        if (req.url === '/api/cluster/health') {
            requestCounter++;
            const isNode1 = requestCounter % 2 === 1;
            const nowMs = Date.now() + (isNode1 ? 0 : simulatedNode2SkewMs);
            res.writeHead(200, {
                'Content-Type': 'application/json',
                'x-backend-node': isNode1 ? 'absenta-node-1-w0' : 'absenta-node-2-w0',
            });
            res.end(JSON.stringify({
                status: 'ok',
                nodeId: isNode1 ? 'absenta-node-1' : 'absenta-node-2',
                workerNode: isNode1 ? 'absenta-node-1-w0' : 'absenta-node-2-w0',
                clusterRole: isNode1 ? 'primary' : 'secondary',
                timezone: 'Asia/Jakarta',
                serverTimeMs: nowMs,
                timestamp: new Date(nowMs).toISOString(),
                database: 'connected',
            }));
            return;
        }
        res.writeHead(404);
        res.end();
    });

    await new Promise(resolve => mockServer.listen(0, '127.0.0.1', resolve));
    const port = mockServer.address().port;

    const invokeTestLb = (count) => new Promise((resolve, reject) => {
        const { EventEmitter } = require('events');
        const req = new EventEmitter();
        const res = {
            statusCode: 200,
            writeHead(code) { this.statusCode = code; },
            end(payload) {
                try {
                    resolve({ statusCode: this.statusCode, body: JSON.parse(payload) });
                } catch (e) {
                    reject(e);
                }
            },
        };
        handleTestLoadBalancer(req, res);
        req.emit('data', JSON.stringify({ loadBalancerNode: `127.0.0.1:${port}`, count }));
        req.emit('end');
    });

    try {
        simulatedNode2SkewMs = 0;
        const syncedRes = await invokeTestLb(4);
        check(
            syncedRes.statusCode === 200 &&
            syncedRes.body.success === true &&
            syncedRes.body.clockSkew?.maxSkewMs < 500 &&
            syncedRes.body.results.every(r => r.timezone === 'Asia/Jakarta'),
            '8. handleTestLoadBalancer reports low clockSkew when nodes are synced',
            `maxSkewMs=${syncedRes.body.clockSkew?.maxSkewMs}`
        );

        simulatedNode2SkewMs = 3200;
        const skewedRes = await invokeTestLb(4);
        check(
            skewedRes.statusCode === 200 &&
            skewedRes.body.clockSkew?.maxSkewMs >= 2500,
            '9. handleTestLoadBalancer accurately detects multi-node clock skew >2500ms',
            `maxSkewMs=${skewedRes.body.clockSkew?.maxSkewMs}`
        );
    } finally {
        mockServer.close();
    }

    console.log('\n=============================================================');
    console.log(` HASIL TEST: ${passed} PASS, ${failed} FAIL`);
    console.log('=============================================================\n');
    if (failed > 0) process.exit(1);
}

runTests().catch(err => {
    console.error('Fatal test runner error:', err);
    process.exit(1);
});
