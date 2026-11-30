const { getPresets } = require('../preset-store');
const { executeSshCommand } = require('../ssh-helper');

/**
 * Resolve SSH target credentials for a preset or an overridden cluster nodeIp.
 * Matches a saved preset with vpsIp === nodeIp first, otherwise falls back to
 * the base preset's SSH user/key/sudo credentials.
 */
function resolveTargetNodeConfig(preset, presets, nodeIp) {
    const cleanNodeIp = (nodeIp || '').trim();
    const isLocalBase = !preset;
    const isOverride = cleanNodeIp && cleanNodeIp !== '127.0.0.1' && cleanNodeIp !== 'localhost' && (!preset || cleanNodeIp !== preset.vpsIp);

    if (isOverride) {
        const matched = (presets || []).find(p => p.vpsIp === cleanNodeIp);
        const ref = matched || preset || {};
        return {
            isLocal: false,
            ip: cleanNodeIp,
            user: ref.vpsUser || 'asepsuryadi',
            rawKey: ref.vpsKeyPath || ref.sshKeyChoice || 'nginxonly.pem',
            sudoPass: ref.vpsSudoPass || '1'
        };
    }

    return {
        isLocal: isLocalBase,
        ip: isLocalBase ? '127.0.0.1' : preset.vpsIp,
        user: isLocalBase ? '' : (preset.vpsUser || 'asepsuryadi'),
        rawKey: isLocalBase ? '' : (preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem'),
        sudoPass: isLocalBase ? '' : (preset.vpsSudoPass || '1')
    };
}

function handleServerHealth(req, res, parsedUrl) {
    const presetId = parsedUrl.searchParams.get('id');
    const nodeIp = parsedUrl.searchParams.get('nodeIp') || '';
    const presets = getPresets();
    const preset = presets.find(p => p.id === presetId);

    if (!preset && presetId !== 'local') {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Preset tidak ditemukan.' }));
        return;
    }

    const target = resolveTargetNodeConfig(presetId === 'local' ? null : preset, presets, nodeIp);
    const isLocal = target.isLocal;
    const ip = target.ip;
    const user = target.user;
    const rawKey = target.rawKey;

    const checkScript = [
        'APP_DIR="/var/www/project-absenta"',
        'if [ ! -d "$APP_DIR" ]; then DET=$(find /var/www -maxdepth 2 -name "ecosystem.config.js" 2>/dev/null | head -n 1 | xargs -r dirname); [ -n "$DET" ] && APP_DIR="$DET"; fi',
        'B_PORT=$(grep -E "^PORT=" "$APP_DIR/absenta_backend/.env" 2>/dev/null | tail -n 1 | cut -d"=" -f2- | tr -d "\\"\x27 " || echo "3003")',
        'F_PORT=$(grep -E "^PORT=" "$APP_DIR/absenta_frontend/.env" 2>/dev/null | tail -n 1 | cut -d"=" -f2- | tr -d "\\"\x27 " || echo "5175")',
        'B_PORT=${B_PORT:-3003}',
        'F_PORT=${F_PORT:-5175}',
        'echo "=== CADDY_STATUS ==="',
        'systemctl is-active caddy 2>/dev/null || echo "inactive"',
        'echo "=== CADDY_LISTEN ==="',
        '(sudo -n ss -tulpn 2>/dev/null | grep caddy) || (ss -tln 2>/dev/null | grep -E ":(80|443)\\b") || true',
        'echo "=== RAM_INFO ==="',
        'free -m 2>/dev/null || true',
        'echo "=== DISK_INFO ==="',
        'df -h / 2>/dev/null || true',
        'echo "=== BACKEND_HTTP ==="',
        'curl -s -o /dev/null -w "%{http_code}" --connect-timeout 2 "http://127.0.0.1:${B_PORT}/api/cluster/health" || echo "000"',
        'echo ""',
        'echo "=== CLUSTER_HEALTH_JSON ==="',
        'curl -s --connect-timeout 2 "http://127.0.0.1:${B_PORT}/api/cluster/health" || echo "{}"',
        'echo ""',
        'echo "=== CLUSTER_ENV_INFO ==="',
        'ENV_ROLE=$(grep "^CLUSTER_NODE_ROLE=" "$APP_DIR/absenta_backend/.env" 2>/dev/null | cut -d"=" -f2- | tr -d "\\"\x27 " || echo "primary")',
        'ENV_NODE=$(grep -E "^(NODE_NAME|NODE_ID)=" "$APP_DIR/absenta_backend/.env" 2>/dev/null | head -n 1 | cut -d"=" -f2- | tr -d "\\"\x27 " || hostname)',
        'ENV_REDIS=$(grep "^REDIS_URL=" "$APP_DIR/absenta_backend/.env" 2>/dev/null | cut -d"=" -f2- | tr -d "\\"\x27 " || echo "redis://127.0.0.1:6379")',
        'ENV_DB=$(grep "^DATABASE_URL=" "$APP_DIR/absenta_backend/.env" 2>/dev/null | head -n 1 | cut -d"=" -f2- | tr -d "\\"\x27 " | sed "s/?.*//")',
        'LB_UPSTREAMS=$(grep -E "reverse_proxy /api/\\*" /etc/caddy/Caddyfile 2>/dev/null | head -n 1 | sed "s/.*reverse_proxy \\/api\\/\\* //;s/{.*//" | xargs || echo "127.0.0.1:${B_PORT}")',
        'echo "ROLE=${ENV_ROLE:-primary}|NODE=${ENV_NODE}|REDIS=${ENV_REDIS}|UPSTREAMS=${LB_UPSTREAMS}"',
        'echo "=== LOAD_AVG ==="',
        'cat /proc/loadavg 2>/dev/null || echo "0 0 0"',
        'echo "=== REDIS_INFO ==="',
        '(redis-cli info 2>/dev/null || redis-cli -u "$ENV_REDIS" info 2>/dev/null) | grep -E "^(connected_clients|used_memory:|keyspace_hits|keyspace_misses)" || true',
        'echo "=== PG_INFO ==="',
        'PG_SQL="SELECT count(*) FILTER (WHERE state=\'active\'), count(*) FILTER (WHERE state=\'idle\'), count(*) FILTER (WHERE state=\'idle in transaction\'), count(*) FILTER (WHERE wait_event_type IS NOT NULL AND state=\'active\'), current_setting(\'max_connections\')::int FROM pg_stat_activity WHERE datname IS NOT NULL AND pid <> pg_backend_pid();"',
        'PG_OUT=$( ( [ -n "$ENV_DB" ] && psql "$ENV_DB" -At -F"," -c "$PG_SQL" 2>/dev/null ) || sudo -n -u postgres psql -At -F"," -c "$PG_SQL" 2>/dev/null || echo "0,0,0,0,450" )',
        'LOCAL_DB_CONNS=$(ss -Htn state established "( dport = :5432 or dport = :6432 )" 2>/dev/null | wc -l)',
        'echo "${PG_OUT},${LOCAL_DB_CONNS:-0}"',
        'echo "=== PGB_INFO ==="',
        'ENV_DB_PORT=$(echo "$ENV_DB" | sed -nE "s|.*:([0-9]+)/.*|\\1|p")',
        'PGB_ACT=0; if systemctl is-active --quiet pgbouncer 2>/dev/null; then PGB_ACT=1; fi',
        'PGB_CLI=$(ss -Htn state established "( sport = :6432 )" 2>/dev/null | wc -l)',
        'echo "${PGB_ACT}|${PGB_CLI:-0}|${ENV_DB_PORT:-5432}"',
        'echo "=== TCP_INFO ==="',
        'echo "$(ss -Htn state established "( sport = :${B_PORT} or dport = :${B_PORT} )" 2>/dev/null | wc -l),$(ss -Htn state established "( sport = :80 or sport = :443 or sport = :${F_PORT} )" 2>/dev/null | wc -l)"',
        'echo "=== ZOMBIE_NODE_INFO ==="',
        'PM2_LIST=$(pm2 jlist 2>/dev/null || echo "[]")',
        'PM2_D=$(pgrep -f "PM2 v" 2>/dev/null | tr "\\n" " ")',
        'ps -eo pid,ppid,rss,etime,comm,args | node -e \'const fs=require("fs");const prot=new Set((process.argv[1]+" "+(() =>{try{return JSON.parse(process.argv[2]).map(x=>x.pid).join(" ")}catch{return ""}})()).split(/\\s+/).filter(Boolean));const self=String(process.pid);let cnt=0,rssKb=0,samples=[];for(const l of fs.readFileSync(0,"utf8").split("\\n").slice(1)){const m=l.trim().match(/^(\\d+)\\s+(\\d+)\\s+(\\d+)\\s+(\\S+)\\s+(\\S+)\\s+(.*)$/);if(!m)continue;const[,pid,ppid,rss,et,comm,args]=m;if(pid===self||prot.has(pid)||args.includes("pm2")||args.includes("npm ")||args.includes("tsc")||args.includes("vite"))continue;const isNode=comm==="node"||args==="node"||args.startsWith("node ")||args.includes("/node ");if(isNode){cnt++;rssKb+=parseInt(rss,10)||0;if(samples.length<3)samples.push(pid+":"+args.slice(0,38));}}console.log(JSON.stringify({count:cnt,ram_mb:Math.round(rssKb/1024),samples}));\' "$PM2_D" "$PM2_LIST" 2>/dev/null || echo "{\"count\":0,\"ram_mb\":0,\"samples\":[]}"',
        'echo "=== CLOCK_INFO ==="',
        'echo "$(timedatectl show -p Timezone --value 2>/dev/null || cat /etc/timezone 2>/dev/null || echo UTC)|$(timedatectl show -p NTP --value 2>/dev/null || echo unknown)|$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo unknown)|$(date +%s%3N 2>/dev/null || echo 0)"',
        'echo "=== GIT_INFO ==="',
        'git -C "$APP_DIR" log -1 --format="%h|%cr|%s" 2>/dev/null || echo "unknown|-|-"',
        'echo "=== NET_INFO ==="',
        'awk \'NR>2 && $1!~/lo:/{rx+=$2; tx+=$10} END{printf "%.0f|%.0f\\n", rx, tx}\' /proc/net/dev 2>/dev/null || echo "0|0"',
        'echo "=== LIC_GW_INFO ==="',
        'LIC_URL=$(grep "^LICENSE_SERVER_URL=" "$APP_DIR/absenta_backend/.env" 2>/dev/null | head -n 1 | cut -d"=" -f2- | tr -d "\\"\x27 " || echo "https://api.absenta.id")',
        'if [ "$ENV_ROLE" = "primary" ] || [ -z "$ENV_ROLE" ]; then RES=$(curl -s -o /dev/null -w "%{http_code}|%{time_total}" --connect-timeout 1 --max-time 2 "${LIC_URL:-https://api.absenta.id}" 2>/dev/null || echo "000|0"); echo "${RES}|${LIC_URL:-https://api.absenta.id}"; else echo "skip|0|"; fi',
        'echo "=== PM2_JSON ==="',
        'pm2 jlist 2>/dev/null || echo "[]"',
        'echo "=== END_PM2 ==="'
    ].join('\n');

    executeSshCommand({
        rawKeyPath: rawKey,
        user,
        ip,
        command: checkScript,
        timeoutMs: 15000
    }).then(result => {
        const stdout = result.stdout || '';

        const caddyActive = stdout.includes('=== CADDY_STATUS ===\nactive') || stdout.includes('=== CADDY_STATUS ===\r\nactive');
        const caddyPorts = stdout.includes(':443') || stdout.includes(':80');
        const backendCodeMatch = stdout.match(/=== BACKEND_HTTP ===\s*(\d+)/);
        const backendCode = backendCodeMatch ? backendCodeMatch[1] : '000';

        let clusterSummary = {
            role: 'primary',
            node_id: 'absenta-node-1',
            current_api_leader: null,
            current_wa_leader: null,
            lb_upstreams: '127.0.0.1:3003',
            redis_url: 'redis://127.0.0.1:6379'
        };
        const clusterHealthMatch = stdout.match(/=== CLUSTER_HEALTH_JSON ===\s*([\s\S]*?)\s*=== CLUSTER_ENV_INFO ===/);
        if (clusterHealthMatch && clusterHealthMatch[1]) {
            try {
                const ch = JSON.parse(clusterHealthMatch[1].trim());
                if (ch && ch.nodeId) clusterSummary.node_id = ch.nodeId;
                if (ch && ch.clusterRole) clusterSummary.role = ch.clusterRole;
                if (ch && ch.currentApiLeader) clusterSummary.current_api_leader = ch.currentApiLeader;
                if (ch && ch.currentWaLeader) clusterSummary.current_wa_leader = ch.currentWaLeader;
            } catch (e) {}
        }
        const clusterEnvMatch = stdout.match(/=== CLUSTER_ENV_INFO ===\s*([^\r\n]+)/);
        if (clusterEnvMatch && clusterEnvMatch[1]) {
            const parts = clusterEnvMatch[1].split('|');
            parts.forEach(kv => {
                const idx = kv.indexOf('=');
                if (idx > 0) {
                    const k = kv.slice(0, idx).trim();
                    const v = kv.slice(idx + 1).trim();
                    if (k === 'ROLE' && v) clusterSummary.role = v.toLowerCase();
                    if (k === 'NODE' && v && (!clusterSummary.node_id || clusterSummary.node_id === 'windows-node-1')) clusterSummary.node_id = v;
                    if (k === 'REDIS' && v) clusterSummary.redis_url = v;
                    if (k === 'UPSTREAMS' && v) clusterSummary.lb_upstreams = v;
                }
            });
        }

        let pm2Processes = [];
        const pm2Match = stdout.match(/=== PM2_JSON ===\s*([\s\S]*?)\s*=== END_PM2 ===/);
        if (pm2Match && pm2Match[1]) {
            try {
                const rawJson = JSON.parse(pm2Match[1].trim());
                pm2Processes = rawJson.map(p => ({
                    name: p.name,
                    pm_id: p.pm_id,
                    status: p.pm2_env ? p.pm2_env.status : 'unknown',
                    restarts: p.pm2_env ? p.pm2_env.restart_time : 0,
                    unstable_restarts: p.pm2_env ? (p.pm2_env.unstable_restarts || 0) : 0,
                    memory_mb: p.monit ? Math.round((p.monit.memory || 0) / (1024 * 1024)) : 0,
                    cpu_percent: p.monit ? p.monit.cpu || 0 : 0,
                    uptime_sec: p.pm2_env && p.pm2_env.pm_uptime ? Math.floor((Date.now() - p.pm2_env.pm_uptime) / 1000) : 0
                }));
            } catch (e) {}
        }

        let ramSummary = { total_mb: 0, used_mb: 0, free_mb: 0 };
        const ramMatch = stdout.match(/Mem:\s+(\d+)\s+(\d+)\s+(\d+)/);
        if (ramMatch) {
            ramSummary = { total_mb: parseInt(ramMatch[1]), used_mb: parseInt(ramMatch[2]), free_mb: parseInt(ramMatch[3]) };
        }

        let diskSummary = { usage_pct: '0%' };
        const diskMatch = stdout.match(/(\d+%)\s+\//);
        if (diskMatch) {
            diskSummary = { usage_pct: diskMatch[1] };
        }

        let totalCpuPct = 0;
        if (pm2Processes.length > 0) {
            totalCpuPct = Math.round(pm2Processes.reduce((acc, curr) => acc + (curr.cpu_percent || 0), 0));
        }

        let loadAvg = { m1: 0, m5: 0, m15: 0 };
        const loadMatch = stdout.match(/=== LOAD_AVG ===\s*([\d.]+)\s+([\d.]+)\s+([\d.]+)/);
        if (loadMatch) {
            loadAvg = {
                m1: parseFloat(loadMatch[1]) || 0,
                m5: parseFloat(loadMatch[2]) || 0,
                m15: parseFloat(loadMatch[3]) || 0
            };
        }

        let redisSummary = { online: false, clients: 0, mem_mb: 0, hits: 0, misses: 0, hit_pct: 100 };
        const redisMatch = stdout.match(/=== REDIS_INFO ===\s*([\s\S]*?)\s*=== PG_INFO ===/);
        if (redisMatch && redisMatch[1] && redisMatch[1].includes('connected_clients')) {
            const rText = redisMatch[1];
            const clients = parseInt((rText.match(/connected_clients:(\d+)/) || [])[1] || '0', 10);
            const usedBytes = parseInt((rText.match(/used_memory:(\d+)/) || [])[1] || '0', 10);
            const hits = parseInt((rText.match(/keyspace_hits:(\d+)/) || [])[1] || '0', 10);
            const misses = parseInt((rText.match(/keyspace_misses:(\d+)/) || [])[1] || '0', 10);
            const totalOps = hits + misses;
            const hitPct = totalOps > 0 ? Math.round((hits / totalOps) * 1000) / 10 : 100;
            redisSummary = {
                online: true,
                clients,
                mem_mb: Math.round(usedBytes / (1024 * 1024)),
                hits,
                misses,
                hit_pct: hitPct
            };
        }

        let pgSummary = { active: 0, idle_pool: 0, idle_tx: 0, waiting: 0, max_conn: 450, total_used: 0, local_conns: 0 };
        const pgMatch = stdout.match(/=== PG_INFO ===\s*(\d+),(\d+),(\d+)(?:,(\d+))?(?:,(\d+))?(?:,(\d+))?/);
        if (pgMatch) {
            if (pgMatch[4] !== undefined) {
                const active = parseInt(pgMatch[1], 10) || 0;
                const idlePool = parseInt(pgMatch[2], 10) || 0;
                const idleTx = parseInt(pgMatch[3], 10) || 0;
                pgSummary = {
                    active,
                    idle_pool: idlePool,
                    idle_tx: idleTx,
                    waiting: parseInt(pgMatch[4], 10) || 0,
                    max_conn: parseInt(pgMatch[5], 10) || 450,
                    total_used: active + idlePool + idleTx,
                    local_conns: parseInt(pgMatch[6], 10) || 0
                };
            } else {
                pgSummary = {
                    active: parseInt(pgMatch[1], 10) || 0,
                    idle_pool: 0,
                    idle_tx: parseInt(pgMatch[2], 10) || 0,
                    waiting: parseInt(pgMatch[3], 10) || 0,
                    max_conn: 300
                };
            }
        }

        let pgbSummary = { active: false, clients: 0, db_port: '5432' };
        const pgbMatch = stdout.match(/=== PGB_INFO ===\s*(\d+)\|(\d+)\|(\d+)/);
        if (pgbMatch) {
            pgbSummary = {
                active: pgbMatch[1] === '1',
                clients: parseInt(pgbMatch[2], 10) || 0,
                db_port: pgbMatch[3] || '5432'
            };
        }

        let gitSummary = { hash: '', rel_time: '', subject: '' };
        const gitMatch = stdout.match(/=== GIT_INFO ===\s*([^\r\n]+)/);
        if (gitMatch && gitMatch[1]) {
            const parts = gitMatch[1].trim().split('|');
            if (parts[0] && parts[0] !== 'unknown') {
                gitSummary = {
                    hash: parts[0],
                    rel_time: parts[1] || '',
                    subject: parts.slice(2).join('|') || ''
                };
            }
        }

        let netSummary = { rx_bytes: 0, tx_bytes: 0, ts_ms: Date.now() };
        const netMatch = stdout.match(/=== NET_INFO ===\s*(\d+)\|(\d+)/);
        if (netMatch) {
            netSummary = {
                rx_bytes: parseFloat(netMatch[1]) || 0,
                tx_bytes: parseFloat(netMatch[2]) || 0,
                ts_ms: Date.now()
            };
        }

        let licGwSummary = { checked: false, ok: false, code: '000', ms: 0, url: '' };
        const licGwMatch = stdout.match(/=== LIC_GW_INFO ===\s*([^\r\n]+)/);
        if (licGwMatch && licGwMatch[1]) {
            const parts = licGwMatch[1].trim().split('|');
            if (parts[0] && parts[0] !== 'skip') {
                const code = parts[0];
                const sec = parseFloat(parts[1]) || 0;
                licGwSummary = {
                    checked: true,
                    ok: code !== '000' && parseInt(code, 10) > 0,
                    code,
                    ms: Math.round(sec * 1000),
                    url: parts[2] || ''
                };
            }
        }

        let tcpSummary = { api_estab: 0, web_estab: 0 };
        const tcpMatch = stdout.match(/=== TCP_INFO ===\s*(\d+),(\d+)/);
        if (tcpMatch) {
            tcpSummary = {
                api_estab: parseInt(tcpMatch[1], 10) || 0,
                web_estab: parseInt(tcpMatch[2], 10) || 0
            };
        }

        let zombieSummary = { count: 0, ram_mb: 0, samples: [] };
        const zMatch = stdout.match(/=== ZOMBIE_NODE_INFO ===\s*(\{[^\r\n]+\})/);
        if (zMatch && zMatch[1]) {
            try { zombieSummary = JSON.parse(zMatch[1]); } catch (e) {}
        }

        let clockSummary = { timezone: 'UTC', ntp_active: 'unknown', ntp_synced: 'unknown', server_epoch_ms: 0 };
        const clockMatch = stdout.match(/=== CLOCK_INFO ===\s*([^\r\n]+)/);
        if (clockMatch && clockMatch[1]) {
            const cParts = clockMatch[1].split('|');
            clockSummary = {
                timezone: (cParts[0] || 'UTC').trim(),
                ntp_active: (cParts[1] || 'unknown').trim(),
                ntp_synced: (cParts[2] || 'unknown').trim(),
                server_epoch_ms: parseInt(cParts[3] || '0', 10) || 0
            };
        }

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            success: true,
            server_ip: ip,
            cluster: clusterSummary,
            caddy: {
                active: caddyActive,
                ports_bound: caddyPorts
            },
            backend_http_code: backendCode,
            pm2_workers: pm2Processes,
            ram: ramSummary,
            disk: diskSummary,
            cpu: {
                usage_pct: totalCpuPct
            },
            load_avg: loadAvg,
            redis: redisSummary,
            postgres: pgSummary,
            pgbouncer: pgbSummary,
            git: gitSummary,
            net: netSummary,
            license_gateway: licGwSummary,
            tcp: tcpSummary,
            zombies: zombieSummary,
            clock: clockSummary,
            raw_output: stdout
        }));
    });
}

function handlePm2List(req, res, parsedUrl) {
    const presetId = parsedUrl.searchParams.get('id');
    const presets = getPresets();
    const preset = presets.find(p => p.id === presetId);

    if (!preset || presetId === 'local') {
        const { exec } = require('child_process');
        exec('pm2 jlist', (err, stdout) => {
            if (err || !stdout) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: true, apps: [], data: [] }));
                return;
            }
            try {
                const list = JSON.parse(stdout);
                const data = Array.isArray(list) ? list.map(a => ({
                    name: a.name,
                    status: a.pm2_env ? a.pm2_env.status : 'online',
                    memory_mb: a.monit ? Math.round((a.monit.memory || 0) / (1024 * 1024)) : 0
                })) : [];
                const apps = data.map(a => a.name);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: true, apps, data }));
            } catch (e) {
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ success: true, apps: [], data: [] }));
            }
        });
        return;
    }

    const rawKey = preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem';
    executeSshCommand({
        rawKeyPath: rawKey,
        user: preset.vpsUser || 'asepsuryadi',
        ip: preset.vpsIp,
        command: 'pm2 jlist 2>/dev/null || echo "[]"',
        timeoutMs: 10000
    }).then(result => {
        try {
            const list = JSON.parse(result.stdout.trim() || '[]');
            const data = Array.isArray(list) ? list.map(a => ({
                name: a.name,
                status: a.pm2_env ? a.pm2_env.status : 'online',
                memory_mb: a.monit ? Math.round((a.monit.memory || 0) / (1024 * 1024)) : 0
            })) : [];
            const apps = data.map(a => a.name);
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, apps, data }));
        } catch (e) {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, apps: [], data: [] }));
        }
    });
}

function handleRestartService(req, res, parsedUrl) {
    const presetId = parsedUrl.searchParams.get('id');
    const nodeIp = parsedUrl.searchParams.get('nodeIp') || '';
    const serviceName = parsedUrl.searchParams.get('service') || 'caddy';
    const presets = getPresets();
    const preset = presets.find(p => p.id === presetId);

    if (!preset) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Preset tidak ditemukan.' }));
        return;
    }

    const target = resolveTargetNodeConfig(preset, presets, nodeIp);
    const rawKey = target.rawKey;
    const sudoPass = target.sudoPass;
    const sudoPrefix = sudoPass ? `echo '${sudoPass}' | sudo -S` : 'sudo';
    let restartCmd = `${sudoPrefix} systemctl restart ${serviceName} 2>/dev/null || true`;

    if (serviceName.startsWith('pm2:')) {
        const pm2App = serviceName.replace('pm2:', '');
        restartCmd = `pm2 restart ${pm2App} 2>/dev/null || pm2 restart all`;
    } else if (serviceName === 'reap_zombies') {
        // Reap all non-PM2 orphaned/debug node processes immediately (manual 1-click UI trigger)
        const reaperJs = `const fs=require('fs');const prot=new Set((process.argv[1]+' '+(() =>{try{return JSON.parse(process.argv[2]).map(x=>x.pid).join(' ')}catch{return ''}})()).split(/\\s+/).filter(Boolean));const self=String(process.pid);const out=new Set();for(const l of fs.readFileSync(0,'utf8').split('\\n').slice(1)){const m=l.trim().match(/^(\\d+)\\s+(\\d+)\\s+(\\S+)\\s+(.*)$/);if(!m)continue;const[,pid,ppid,comm,args]=m;if(pid===self||prot.has(pid)||args.includes('pm2')||args.includes('npm ')||args.includes('tsc')||args.includes('vite'))continue;const isNode=comm==='node'||args==='node'||args.startsWith('node ')||args.includes('/node ');if(isNode)out.add(pid);}if(out.size>0)console.log(Array.from(out).join(' '));`;
        const b64Reaper = Buffer.from(reaperJs, 'utf8').toString('base64');
        restartCmd = `PM2_L=$(pm2 jlist 2>/dev/null || echo "[]"); PM2_D=$(pgrep -f "PM2 v" 2>/dev/null | tr "\\n" " "); Z=$(ps -eo pid,ppid,comm,args | node -e "eval(Buffer.from('${b64Reaper}','base64').toString())" "$PM2_D" "$PM2_L"); [ -n "$Z" ] && kill -TERM $Z 2>/dev/null || true; sleep 1; for p in $Z; do kill -KILL "$p" 2>/dev/null || true; done; find /tmp -maxdepth 1 -type f \\( -name "*.js" -o -name "*.mjs" \\) -mtime +1 -delete 2>/dev/null || true; echo "REAPED=$Z"`;
    } else if (serviceName === 'expand_disk') {
        const sudoNoPrompt = sudoPass ? `echo '${sudoPass}' | sudo -S -p ''` : 'sudo -n';
        restartCmd = `ROOT_DEV=$(findmnt -n -o SOURCE /); if echo "$ROOT_DEV" | grep -qE '^/dev/mapper/|^/dev/.*vg'; then ${sudoNoPrompt} lvextend -l +100%FREE "$ROOT_DEV" 2>/dev/null || true; ${sudoNoPrompt} resize2fs "$ROOT_DEV" 2>/dev/null || ${sudoNoPrompt} xfs_growfs / 2>/dev/null || true; fi; df -h / | tail -n 1`;
    }

    executeSshCommand({
        rawKeyPath: rawKey,
        user: target.user,
        ip: target.ip,
        command: restartCmd,
        timeoutMs: serviceName === 'expand_disk' ? 30000 : 12000
    }).then(result => {
        const outLine = (result.stdout || '').trim().split(/\r?\n/).pop() || '';
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            success: result.success,
            message: serviceName === 'reap_zombies'
                ? 'Pembersihan proses Node zombie & koneksi pool menggantung selesai.'
                : serviceName === 'expand_disk'
                ? `Perluasan disk LVM selesai (${outLine || 'OK'}).`
                : `Restart ${serviceName} selesai.`
        }));
    });
}

function handleFlushPm2Logs(req, res, parsedUrl) {
    const presetId = parsedUrl.searchParams.get('id');
    const presets = getPresets();
    const preset = presets.find(p => p.id === presetId);

    if (!preset || presetId === 'local') {
        const { exec } = require('child_process');
        exec('pm2 flush', () => {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: true, message: 'Log PM2 lokal berhasil dibersihkan.' }));
        });
        return;
    }

    const rawKey = preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem';
    executeSshCommand({
        rawKeyPath: rawKey,
        user: preset.vpsUser || 'asepsuryadi',
        ip: preset.vpsIp,
        command: 'pm2 flush 2>/dev/null || true',
        timeoutMs: 10000
    }).then(result => {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            success: result.success,
            message: 'Log PM2 remote VPS berhasil dibersihkan.'
        }));
    });
}

module.exports = {
    handleServerHealth,
    handlePm2List,
    handleRestartService,
    handleFlushPm2Logs
};
