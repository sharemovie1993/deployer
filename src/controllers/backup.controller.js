const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { getPresets } = require('../preset-store');
const { executeSshCommand, createSafeKeyFile } = require('../ssh-helper');

const ROOT_DIR = path.join(__dirname, '..', '..');
const LOCAL_BACKUPS_ROOT = path.join(ROOT_DIR, 'backups');
const SCHEDULE_CONFIG_FILE = path.join(ROOT_DIR, 'backup-schedules.json');
const activeAutoBackupSet = new Set();

function loadSchedulesMap() {
    try {
        if (!fs.existsSync(SCHEDULE_CONFIG_FILE)) return {};
        const raw = fs.readFileSync(SCHEDULE_CONFIG_FILE, 'utf8');
        const parsed = JSON.parse(raw);
        return parsed && typeof parsed === 'object' ? parsed : {};
    } catch (_) {
        return {};
    }
}

function saveSchedulesMap(map) {
    try {
        fs.writeFileSync(SCHEDULE_CONFIG_FILE, JSON.stringify(map, null, 2), 'utf8');
    } catch (e) {
        console.error('[AUTO-BACKUP] Gagal menyimpan backup-schedules.json:', e.message);
    }
}

function getLocalYmd(date = new Date()) {
    const y = date.getFullYear();
    const m = String(date.getMonth() + 1).padStart(2, '0');
    const d = String(date.getDate()).padStart(2, '0');
    return `${y}-${m}-${d}`;
}

function computeNextRunIso(cfg, now = new Date()) {
    if (!cfg || !cfg.enabled) return null;
    if (cfg.mode === 'daily') {
        const [hhStr, mmStr] = String(cfg.dailyTime || '15:30').split(':');
        const hh = Math.min(23, Math.max(0, parseInt(hhStr, 10) || 15));
        const mm = Math.min(59, Math.max(0, parseInt(mmStr, 10) || 30));
        const target = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh, mm, 0, 0);
        const alreadyRanToday = cfg.lastRunAt && getLocalYmd(new Date(cfg.lastRunAt)) === getLocalYmd(now);
        if (target.getTime() <= now.getTime() || alreadyRanToday) {
            target.setDate(target.getDate() + 1);
        }
        return target.toISOString();
    }
    const mins = Math.max(15, Number(cfg.intervalMinutes) || 120);
    const baseMs = cfg.lastRunAt ? new Date(cfg.lastRunAt).getTime() : now.getTime();
    const nextMs = baseMs + mins * 60 * 1000;
    return new Date(Math.max(nextMs, now.getTime() + 30000)).toISOString();
}

function pruneOldLocalBackups(localDir, keepCount) {
    const limit = Number(keepCount) || 0;
    if (limit <= 0 || !fs.existsSync(localDir)) return;
    try {
        const files = fs.readdirSync(localDir)
            .filter((f) => /\.(dump|sql\.gz|tar\.gz)$/.test(f))
            .map((f) => {
                const full = path.join(localDir, f);
                const st = fs.statSync(full);
                return { full, mtimeMs: st.mtimeMs };
            })
            .sort((a, b) => b.mtimeMs - a.mtimeMs);
        if (files.length > limit) {
            files.slice(limit).forEach((item) => {
                try { fs.unlinkSync(item.full); } catch (_) {}
            });
        }
    } catch (_) {}
}

function sanitizeSegment(raw, fallback = 'backup') {
    const clean = String(raw || '')
        .trim()
        .replace(/[^a-zA-Z0-9._-]/g, '_')
        .replace(/_+/g, '_')
        .replace(/^_+|_+$/g, '');
    return clean || fallback;
}

function getLocalServerBackupDir(preset) {
    const folderName = sanitizeSegment(preset.name || preset.vpsIp, 'server');
    const dir = path.join(LOCAL_BACKUPS_ROOT, folderName);
    if (!fs.existsSync(dir)) {
        fs.mkdirSync(dir, { recursive: true });
    }
    return dir;
}

function scpDownloadFile({ rawKeyPath, user, ip, remotePath, localPath, timeoutMs = 180000 }) {
    return new Promise((resolve) => {
        let safeKey;
        try {
            safeKey = createSafeKeyFile(rawKeyPath);
        } catch (e) {
            return resolve({ success: false, error: e.message });
        }

        const args = [
            '-i', safeKey,
            '-o', 'StrictHostKeyChecking=no',
            '-o', 'ConnectTimeout=15',
            '-o', 'BatchMode=yes',
            `${user || 'asepsuryadi'}@${ip}:${remotePath}`,
            localPath
        ];

        const proc = spawn('scp', args, { windowsHide: true });
        let stderr = '';
        let finished = false;

        const timer = setTimeout(() => {
            if (!finished) {
                finished = true;
                try { proc.kill(); } catch (_) {}
                resolve({ success: false, error: 'Timeout saat mengunduh file backup via SCP.' });
            }
        }, timeoutMs);

        proc.stderr.on('data', (d) => { stderr += d.toString(); });
        proc.on('close', (code) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            if (code === 0 && fs.existsSync(localPath)) {
                resolve({ success: true, localPath });
            } else {
                resolve({ success: false, error: stderr.trim() || `SCP gagal (exit ${code})` });
            }
        });
        proc.on('error', (err) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            resolve({ success: false, error: err.message });
        });
    });
}

function resolvePreset(parsedUrl, res) {
    const presetId = parsedUrl.searchParams.get('id');
    const presets = getPresets();
    const preset = presets.find((p) => p.id === presetId);
    if (!preset) {
        res.writeHead(404, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Server preset tidak ditemukan.' }));
        return null;
    }
    return preset;
}

/**
 * Hapus backup lama di server produksi/VPS setelah file berhasil di-download ke lokal,
 * sehingga disk VPS tidak penuh (default sisakan 2 file terbaru di VPS).
 */
async function pruneOldRemoteBackups({ rawKey, vpsUser, ip, keepRemoteCount = 2 }) {
    if (!keepRemoteCount || keepRemoteCount < 1) return;
    const pruneCmd = [
        'BACKUP_DIR="$HOME/backups/absenta";',
        'if [ -d "$BACKUP_DIR" ]; then',
        `  ls -1t "$BACKUP_DIR"/*.dump "$BACKUP_DIR"/*.sql 2>/dev/null | tail -n +${keepRemoteCount + 1} | xargs -r rm -f;`,
        `  ls -1t "$BACKUP_DIR"/*_uploads_*.tar.gz 2>/dev/null | tail -n +${keepRemoteCount + 1} | xargs -r rm -f;`,
        'fi;'
    ].join(' ');

    await executeSshCommand({
        rawKeyPath: rawKey,
        user: vpsUser,
        ip,
        command: pruneCmd,
        timeoutMs: 30000
    });
}

/**
 * Eksekusi inti backup (Redis BGSAVE + pg_dump -Fc + SCP ke lokal + auto-prune retensi lokal & remote).
 * Dipakai bersama oleh klik manual (/api/backup-now) dan Auto-Backup Scheduler.
 */
async function performBackupForPreset(preset, { label = 'manual', copyLocal = true, includeUploads = true, keepLocalCount = 0, keepRemoteCount = 2 } = {}) {
    const cleanLabel = sanitizeSegment(label, 'manual');
    const rawKey = preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem';
    const vpsUser = preset.vpsUser || 'asepsuryadi';

    const remoteScript = [
        'set -e;',
        'BACKUP_DIR="$HOME/backups/absenta";',
        'mkdir -p "$BACKUP_DIR";',
        'ENV_FILE=""; APP_PREFIX="absenta"; UPLOADS_DIR="";',
        'if [ -f "/var/www/project-absenta/absenta_backend/.env" ]; then',
        '  ENV_FILE="/var/www/project-absenta/absenta_backend/.env"; APP_PREFIX="absenta";',
        'elif [ -f "/var/www/licensing-server/.env" ]; then',
        '  ENV_FILE="/var/www/licensing-server/.env"; APP_PREFIX="licensing"; UPLOADS_DIR="/var/www/licensing-server/public/uploads";',
        'fi;',
        'if [ -z "$ENV_FILE" ]; then echo "ERR:File .env backend tidak ditemukan"; exit 1; fi;',
        'DB_URL=$(grep -E "^DATABASE_URL=" "$ENV_FILE" | head -n1 | cut -d= -f2- | tr -d "\\r" | sed -e "s/^\\"//" -e "s/\\"$//" -e "s/^\'//" -e "s/\'$//");',
        'if [ -z "$DB_URL" ]; then echo "ERR:DATABASE_URL tidak ditemukan di $ENV_FILE"; exit 1; fi;',
        'CLEAN_DB_URL=$(echo "$DB_URL" | sed -E "s/\\?.*$//");',
        'REDIS_STATUS="SKIP";',
        'if command -v redis-cli >/dev/null 2>&1; then',
        '  REDIS_PASS=$(grep -E "^REDIS_PASSWORD=" "$ENV_FILE" | head -n1 | cut -d= -f2- | tr -d "\\r\\"\'" || true);',
        '  if [ -n "$REDIS_PASS" ]; then',
        '    REDIS_OUT=$(redis-cli -a "$REDIS_PASS" --no-auth-warning BGSAVE 2>&1 || true);',
        '  else',
        '    REDIS_OUT=$(redis-cli BGSAVE 2>&1 || true);',
        '  fi;',
        '  REDIS_STATUS=$(echo "$REDIS_OUT" | tr "\\n" " " | head -c 120);',
        'fi;',
        'TS=$(date +%Y%m%d_%H%M%S);',
        `FNAME="\${APP_PREFIX}_${cleanLabel}_\${TS}.dump";`,
        'OUT_PATH="$BACKUP_DIR/$FNAME";',
        'pg_dump "$CLEAN_DB_URL" -Fc -f "$OUT_PATH";',
        'SIZE_BYTES=$(stat -c%s "$OUT_PATH" 2>/dev/null || wc -c < "$OUT_PATH");',
        'SIZE_HUMAN=$(du -h "$OUT_PATH" | awk \'{print $1}\');',
        'UPLOADS_FILE=""; UPLOADS_PATH=""; UPLOADS_SIZE="";',
        includeUploads
            ? [
                'if [ -n "$UPLOADS_DIR" ] && [ -d "$UPLOADS_DIR" ]; then',
                `  UPLOADS_FILE="\${APP_PREFIX}_uploads_${cleanLabel}_\${TS}.tar.gz";`,
                '  UPLOADS_PATH="$BACKUP_DIR/$UPLOADS_FILE";',
                '  tar -czf "$UPLOADS_PATH" -C "$(dirname "$UPLOADS_DIR")" "$(basename "$UPLOADS_DIR")";',
                '  UPLOADS_SIZE=$(du -h "$UPLOADS_PATH" | awk \'{print $1}\');',
                'fi;'
              ].join(' ')
            : '',
        'echo "===BACKUP_OK===";',
        'echo "app:$APP_PREFIX";',
        'echo "file:$FNAME";',
        'echo "path:$OUT_PATH";',
        'echo "size_bytes:$SIZE_BYTES";',
        'echo "size_human:$SIZE_HUMAN";',
        'echo "redis:$REDIS_STATUS";',
        'echo "uploads_file:$UPLOADS_FILE";',
        'echo "uploads_path:$UPLOADS_PATH";',
        'echo "uploads_size:$UPLOADS_SIZE";'
    ].filter(Boolean).join(' ');

    const startMs = Date.now();
    const result = await executeSshCommand({
        rawKeyPath: rawKey,
        user: vpsUser,
        ip: preset.vpsIp,
        command: remoteScript,
        timeoutMs: 180000
    });

    if (!result.success || !result.stdout.includes('===BACKUP_OK===')) {
        return {
            success: false,
            durationMs: Date.now() - startMs,
            message: result.stderr || result.stdout || 'Gagal menjalankan backup PostgreSQL di server.'
        };
    }

    const extract = (key) => {
        const line = result.stdout.split('\n').find((l) => l.startsWith(`${key}:`));
        return line ? line.slice(key.length + 1).trim() : '';
    };

    const appType = extract('app') || 'absenta';
    const fileName = extract('file');
    const remotePath = extract('path');
    const sizeBytes = Number(extract('size_bytes') || 0);
    const sizeHuman = extract('size_human') || `${(sizeBytes / (1024 * 1024)).toFixed(2)} MB`;
    const redisStatus = extract('redis') || 'OK';
    const uploadsFile = extract('uploads_file') || null;
    const uploadsRemotePath = extract('uploads_path') || null;
    const uploadsSizeHuman = extract('uploads_size') || null;

    let localCopyPath = null;
    let localCopyError = null;
    let uploadsLocalCopyPath = null;
    if (copyLocal && fileName && remotePath) {
        const localDir = getLocalServerBackupDir(preset);
        const targetLocal = path.join(localDir, fileName);
        const scpRes = await scpDownloadFile({
            rawKeyPath: rawKey,
            user: vpsUser,
            ip: preset.vpsIp,
            remotePath,
            localPath: targetLocal
        });
        if (scpRes.success) {
            localCopyPath = targetLocal;
            if (uploadsFile && uploadsRemotePath) {
                const targetUploadsLocal = path.join(localDir, uploadsFile);
                const scpUploads = await scpDownloadFile({
                    rawKeyPath: rawKey,
                    user: vpsUser,
                    ip: preset.vpsIp,
                    remotePath: uploadsRemotePath,
                    localPath: targetUploadsLocal
                });
                if (scpUploads.success) {
                    uploadsLocalCopyPath = targetUploadsLocal;
                }
            }
            if (keepLocalCount > 0) {
                pruneOldLocalBackups(localDir, keepLocalCount);
            }
            if (keepRemoteCount > 0) {
                await pruneOldRemoteBackups({
                    rawKey,
                    vpsUser,
                    ip: preset.vpsIp,
                    keepRemoteCount
                }).catch((err) => {
                    console.warn(`[BACKUP] Gagal auto-prune remote (${preset.vpsIp}):`, err?.message || err);
                });
            }
        } else {
            localCopyError = scpRes.error;
        }
    }

    return {
        success: true,
        durationMs: Date.now() - startMs,
        data: {
            appType,
            file: fileName,
            remotePath,
            sizeBytes,
            sizeHuman,
            redisStatus,
            localCopyPath,
            localCopyError,
            uploadsFile,
            uploadsRemotePath,
            uploadsSizeHuman,
            uploadsLocalCopyPath
        }
    };
}

/**
 * POST/GET /api/backup-now?id=<presetId>&label=<opsional>&copyLocal=1&includeUploads=1
 */
async function handleRunBackup(req, res, parsedUrl) {
    const preset = resolvePreset(parsedUrl, res);
    if (!preset) return;

    const rawLabel = parsedUrl.searchParams.get('label') || '';
    const copyLocal = parsedUrl.searchParams.get('copyLocal') !== '0';
    const includeUploads = parsedUrl.searchParams.get('includeUploads') !== '0';
    const outcome = await performBackupForPreset(preset, { label: rawLabel || 'manual', copyLocal, includeUploads });

    if (!outcome.success) {
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: outcome.message }));
        return;
    }

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(outcome));
}

/**
 * GET /api/backup-list?id=<presetId>
 */
async function handleListBackups(req, res, parsedUrl) {
    const preset = resolvePreset(parsedUrl, res);
    if (!preset) return;

    const rawKey = preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem';
    const vpsUser = preset.vpsUser || 'asepsuryadi';
    const localDir = getLocalServerBackupDir(preset);

    const remoteCmd = [
        'BACKUP_DIR="$HOME/backups/absenta";',
        'echo "===LIST_OK===";',
        'if [ -d "$BACKUP_DIR" ]; then',
        '  ls -1t "$BACKUP_DIR"/*.dump "$BACKUP_DIR"/*.sql.gz "$BACKUP_DIR"/*.tar.gz 2>/dev/null | head -n 30 | while read -r f; do',
        '    [ -f "$f" ] || continue;',
        '    BN=$(basename "$f");',
        '    SZ=$(du -h "$f" | awk \'{print $1}\');',
        '    MT=$(stat -c %Y "$f" 2>/dev/null || echo 0);',
        '    echo "$BN|$SZ|$MT|$f";',
        '  done;',
        'fi'
    ].join(' ');

    const result = await executeSshCommand({
        rawKeyPath: rawKey,
        user: vpsUser,
        ip: preset.vpsIp,
        command: remoteCmd,
        timeoutMs: 15000
    });

    if (!result.success || !result.stdout.includes('===LIST_OK===')) {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: result.stderr || 'Gagal membaca daftar backup di server.', data: [] }));
        return;
    }

    const lines = result.stdout.split('===LIST_OK===')[1].split('\n').map((l) => l.trim()).filter(Boolean);
    const items = lines.map((line) => {
        const [file, sizeHuman, mtimeSec, remotePath] = line.split('|');
        const localPath = path.join(localDir, path.basename(file || ''));
        return {
            file,
            sizeHuman: sizeHuman || '-',
            createdAt: Number(mtimeSec) ? new Date(Number(mtimeSec) * 1000).toISOString() : null,
            remotePath,
            hasLocalCopy: fs.existsSync(localPath),
            localPath: fs.existsSync(localPath) ? localPath : null
        };
    });

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ success: true, localDir, data: items }));
}

/**
 * GET /api/backup-download?id=<presetId>&file=<filename>
 */
async function handleDownloadBackup(req, res, parsedUrl) {
    const preset = resolvePreset(parsedUrl, res);
    if (!preset) return;

    const rawFile = parsedUrl.searchParams.get('file') || '';
    const safeFile = path.basename(rawFile);
    if (!safeFile || !/^[a-zA-Z0-9._-]+\.(dump|sql\.gz|tar\.gz)$/.test(safeFile)) {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ success: false, message: 'Nama file backup tidak valid.' }));
        return;
    }

    const localDir = getLocalServerBackupDir(preset);
    const localPath = path.join(localDir, safeFile);

    if (!fs.existsSync(localPath)) {
        const rawKey = preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem';
        const vpsUser = preset.vpsUser || 'asepsuryadi';
        const scpRes = await scpDownloadFile({
            rawKeyPath: rawKey,
            user: vpsUser,
            ip: preset.vpsIp,
            remotePath: `~/backups/absenta/${safeFile}`,
            localPath
        });
        if (!scpRes.success) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ success: false, message: scpRes.error || 'Gagal mengunduh file dari VPS.' }));
            return;
        }
    }

    const stat = fs.statSync(localPath);
    res.writeHead(200, {
        'Content-Type': 'application/octet-stream',
        'Content-Disposition': `attachment; filename="${safeFile}"`,
        'Content-Length': stat.size
    });
    fs.createReadStream(localPath).pipe(res);
}

/**
 * GET /api/backup-schedule?id=<presetId>
 */
function handleGetBackupSchedule(req, res, parsedUrl) {
    const preset = resolvePreset(parsedUrl, res);
    if (!preset) return;

    const map = loadSchedulesMap();
    const existing = map[preset.id] || {
        enabled: false,
        mode: 'interval',
        intervalMinutes: 120,
        dailyTime: '15:30',
        keepLocalCount: 14,
        lastRunAt: null,
        lastStatus: null,
        lastFile: null,
        lastSize: null,
        lastError: null
    };

    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({
        success: true,
        data: {
            ...existing,
            running: activeAutoBackupSet.has(preset.id),
            nextRunAt: computeNextRunIso(existing)
        }
    }));
}

/**
 * POST /api/backup-schedule?id=<presetId>
 */
function handleSaveBackupSchedule(req, res, parsedUrl) {
    const preset = resolvePreset(parsedUrl, res);
    if (!preset) return;

    let bodyRaw = '';
    req.on('data', (chunk) => { bodyRaw += chunk.toString(); });
    req.on('end', () => {
        let parsed = {};
        try { parsed = JSON.parse(bodyRaw || '{}'); } catch (_) {}

        const map = loadSchedulesMap();
        const prev = map[preset.id] || {};
        const updated = {
            ...prev,
            enabled: Boolean(parsed.enabled),
            mode: parsed.mode === 'daily' ? 'daily' : 'interval',
            intervalMinutes: Math.max(15, Math.min(1440, Number(parsed.intervalMinutes) || 120)),
            dailyTime: /^\d{2}:\d{2}$/.test(String(parsed.dailyTime || '')) ? String(parsed.dailyTime) : '15:30',
            keepLocalCount: Math.max(0, Math.min(200, Number(parsed.keepLocalCount ?? 14))),
            updatedAt: new Date().toISOString()
        };
        map[preset.id] = updated;
        saveSchedulesMap(map);

        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
            success: true,
            message: updated.enabled
                ? `Auto-Backup aktif (${updated.mode === 'daily' ? `Harian jam ${updated.dailyTime}` : `Setiap ${Math.round(updated.intervalMinutes / 60)} jam`}).`
                : 'Auto-Backup dinonaktifkan.',
            data: {
                ...updated,
                running: activeAutoBackupSet.has(preset.id),
                nextRunAt: computeNextRunIso(updated)
            }
        }));
    });
}

async function runAutoBackupSchedulerTick() {
    const map = loadSchedulesMap();
    const presetIds = Object.keys(map);
    if (presetIds.length === 0) return;

    const presets = getPresets();
    const now = new Date();
    const todayYmd = getLocalYmd(now);
    const nowHHMM = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;

    for (const presetId of presetIds) {
        const cfg = map[presetId];
        if (!cfg || !cfg.enabled || activeAutoBackupSet.has(presetId)) continue;

        const preset = presets.find((p) => p.id === presetId);
        if (!preset) continue;

        let isDue = false;
        if (cfg.mode === 'daily') {
            const targetHHMM = String(cfg.dailyTime || '15:30');
            const alreadyRanToday = cfg.lastRunAt && getLocalYmd(new Date(cfg.lastRunAt)) === todayYmd;
            if (!alreadyRanToday && nowHHMM >= targetHHMM) {
                isDue = true;
            }
        } else {
            const intervalMs = Math.max(15, Number(cfg.intervalMinutes) || 120) * 60 * 1000;
            const lastMs = cfg.lastRunAt ? new Date(cfg.lastRunAt).getTime() : 0;
            if (!lastMs || (now.getTime() - lastMs) >= intervalMs) {
                isDue = true;
            }
        }

        if (!isDue) continue;

        activeAutoBackupSet.add(presetId);
        console.log(`[AUTO-BACKUP] ⏳ Memulai backup otomatis untuk ${preset.name || preset.vpsIp}...`);
        performBackupForPreset(preset, {
            label: 'auto',
            copyLocal: true,
            keepLocalCount: Number(cfg.keepLocalCount ?? 14)
        })
            .then((outcome) => {
                const latestMap = loadSchedulesMap();
                const cur = latestMap[presetId] || cfg;
                cur.lastRunAt = new Date().toISOString();
                if (outcome.success) {
                    cur.lastStatus = 'ok';
                    cur.lastFile = outcome.data?.file || null;
                    cur.lastSize = outcome.data?.sizeHuman || null;
                    cur.lastError = null;
                    console.log(`[AUTO-BACKUP] ✅ Sukses (${preset.vpsIp}): ${cur.lastFile} (${cur.lastSize}) -> PC Lokal`);
                } else {
                    cur.lastStatus = 'error';
                    cur.lastError = String(outcome.message || 'Backup gagal').slice(0, 160);
                    console.error(`[AUTO-BACKUP] ❌ Gagal (${preset.vpsIp}): ${cur.lastError}`);
                }
                latestMap[presetId] = cur;
                saveSchedulesMap(latestMap);
            })
            .catch((err) => {
                const latestMap = loadSchedulesMap();
                const cur = latestMap[presetId] || cfg;
                cur.lastRunAt = new Date().toISOString();
                cur.lastStatus = 'error';
                cur.lastError = String(err?.message || err).slice(0, 160);
                latestMap[presetId] = cur;
                saveSchedulesMap(latestMap);
            })
            .finally(() => {
                activeAutoBackupSet.delete(presetId);
            });
    }
}

// Mulai Background Tick Loop (setiap 30 detik, unref agar tidak menghalangi exit proses)
const autoBackupTimer = setInterval(runAutoBackupSchedulerTick, 30000);
if (typeof autoBackupTimer.unref === 'function') {
    autoBackupTimer.unref();
}

module.exports = {
    handleRunBackup,
    handleListBackups,
    handleDownloadBackup,
    handleGetBackupSchedule,
    handleSaveBackupSchedule
};
