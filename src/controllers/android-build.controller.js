const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');

const ROOT_DIR = path.join(__dirname, '..', '..');
const LOGS_DIR = path.join(ROOT_DIR, 'logs');
const LAST_BUILD_LOG_PATH = path.join(LOGS_DIR, 'android-build-last.log');
const FRONTEND_DIR = path.resolve(ROOT_DIR, '..', 'Project Absenta', 'absenta_frontend');
const ANDROID_DIR = path.join(FRONTEND_DIR, 'android');

const APK_REL_PATH = path.join('app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const AAB_REL_PATH = path.join('app', 'build', 'outputs', 'bundle', 'release', 'app-release.aab');

let activeBuildProc = null;
let activeBuildFormat = null;

function resolveJavaHome() {
    const candidates = [
        'C:\\Program Files\\Android\\Android Studio\\jbr',
        'C:\\Program Files\\Microsoft\\jdk-17.0.19.10-hotspot',
        process.env.JAVA_HOME
    ].filter(Boolean);

    for (const dir of candidates) {
        if (fs.existsSync(path.join(dir, 'bin', 'java.exe')) || fs.existsSync(path.join(dir, 'bin', 'java'))) {
            return dir;
        }
    }
    return null;
}

function readGradleMetadata() {
    const gradlePath = path.join(ANDROID_DIR, 'app', 'build.gradle');
    let applicationId = 'id.absenta.app';
    let versionName = '1.0.0';
    let versionCode = 1;

    try {
        if (fs.existsSync(gradlePath)) {
            const content = fs.readFileSync(gradlePath, 'utf8');
            const appIdMatch = content.match(/applicationId\s+["']([^"']+)["']/);
            const vNameMatch = content.match(/versionName\s+["']([^"']+)["']/);
            const vCodeMatch = content.match(/versionCode\s+(\d+)/);
            if (appIdMatch) applicationId = appIdMatch[1];
            if (vNameMatch) versionName = vNameMatch[1];
            if (vCodeMatch) versionCode = parseInt(vCodeMatch[1], 10);
        }
    } catch (_) {}

    return { applicationId, versionName, versionCode };
}

function getVersionedFileName(meta, format) {
    return `Absenta-v${meta.versionName}-b${meta.versionCode}-release.${format}`;
}

/**
 * SSOT Version Sync Helper:
 * Menyelaraskan versionName & versionCode secara atomik di:
 * 1. absenta_frontend/android/app/build.gradle (versionName & versionCode)
 * 2. absenta_frontend/package.json (version)
 */
function syncProjectVersion(targetVersionName, targetVersionCode) {
    const gradlePath = path.join(ANDROID_DIR, 'app', 'build.gradle');
    const pkgPath = path.join(FRONTEND_DIR, 'package.json');
    const updated = [];

    if (fs.existsSync(gradlePath)) {
        let gradle = fs.readFileSync(gradlePath, 'utf8');
        const nextGradle = gradle
            .replace(/(versionCode\s+)\d+/, `$1${targetVersionCode}`)
            .replace(/(versionName\s+["'])[^"']+(["'])/, `$1${targetVersionName}$2`);
        if (nextGradle !== gradle) {
            fs.writeFileSync(gradlePath, nextGradle, 'utf8');
            updated.push('android/app/build.gradle');
        }
    }

    if (fs.existsSync(pkgPath)) {
        const pkgRaw = fs.readFileSync(pkgPath, 'utf8');
        const nextPkgRaw = pkgRaw.replace(/("version"\s*:\s*")[^"]+(")/, `$1${targetVersionName}$2`);
        if (nextPkgRaw !== pkgRaw) {
            fs.writeFileSync(pkgPath, nextPkgRaw, 'utf8');
            updated.push('package.json');
        }
    }

    return { versionName: targetVersionName, versionCode: targetVersionCode, updated };
}

async function handleAndroidBuildUpdateVersion(req, res) {
    const body = await readJsonBody(req);
    const versionName = String(body.versionName || '').trim();
    const versionCode = parseInt(body.versionCode, 10);

    if (!/^\d+\.\d+\.\d+(-[a-zA-Z0-9.]+)?$/.test(versionName)) {
        return sendJson(res, 400, { success: false, message: 'Format versionName tidak valid (gunakan format semver misal 1.1.0).' });
    }
    if (!Number.isInteger(versionCode) || versionCode < 1) {
        return sendJson(res, 400, { success: false, message: 'versionCode harus berupa angka bulat >= 1.' });
    }

    try {
        const result = syncProjectVersion(versionName, versionCode);
        return sendJson(res, 200, {
            success: true,
            ...result,
            message: `Versi disinkronkan ke v${versionName} (code ${versionCode}) di build.gradle & package.json.`
        });
    } catch (err) {
        return sendJson(res, 500, { success: false, message: `Gagal memperbarui versi: ${err.message}` });
    }
}

function getArtifactInfo(filePath) {
    try {
        if (fs.existsSync(filePath)) {
            const stat = fs.statSync(filePath);
            return {
                exists: true,
                path: filePath,
                dir: path.dirname(filePath),
                fileName: path.basename(filePath),
                size: stat.size,
                sizeMB: (stat.size / (1024 * 1024)).toFixed(2),
                mtime: stat.mtime.toISOString()
            };
        }
    } catch (_) {}

    return {
        exists: false,
        path: filePath,
        dir: path.dirname(filePath),
        fileName: path.basename(filePath),
        size: 0,
        sizeMB: '0.00',
        mtime: null
    };
}

function sendJson(res, statusCode, payload) {
    res.writeHead(statusCode, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(payload));
}

function readJsonBody(req) {
    return new Promise((resolve) => {
        let body = '';
        req.on('data', (chunk) => { body += chunk.toString(); });
        req.on('end', () => {
            try {
                resolve(body ? JSON.parse(body) : {});
            } catch (_) {
                resolve({});
            }
        });
        req.on('error', () => resolve({}));
    });
}

function killProcessTree(proc) {
    if (!proc || proc.killed) return;
    try {
        if (process.platform === 'win32' && proc.pid) {
            spawn('taskkill', ['/pid', String(proc.pid), '/T', '/F'], { windowsHide: true });
        } else {
            proc.kill('SIGTERM');
        }
    } catch (_) {}
}

function handleAndroidBuildStatus(req, res) {
    const meta = readGradleMetadata();
    const apkPath = path.join(ANDROID_DIR, APK_REL_PATH);
    const aabPath = path.join(ANDROID_DIR, AAB_REL_PATH);
    const otaCopyPath = path.join(ROOT_DIR, 'Absenta-Master-OTA.apk');
    const keystorePropsPath = path.join(ANDROID_DIR, 'keystore.properties');

    sendJson(res, 200, {
        success: true,
        isBuilding: Boolean(activeBuildProc),
        activeFormat: activeBuildFormat,
        androidDir: ANDROID_DIR,
        androidDirExists: fs.existsSync(ANDROID_DIR),
        javaHome: resolveJavaHome(),
        applicationId: meta.applicationId,
        versionName: meta.versionName,
        versionCode: meta.versionCode,
        hasReleaseKeystore: fs.existsSync(keystorePropsPath),
        apk: getArtifactInfo(apkPath),
        aab: getArtifactInfo(aabPath),
        otaCopy: getArtifactInfo(otaCopyPath)
    });
}

function handleAndroidBuildStream(req, res, parsedUrl) {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive'
    });

    if (!fs.existsSync(LOGS_DIR)) {
        try { fs.mkdirSync(LOGS_DIR, { recursive: true }); } catch (_) {}
    }
    let logStream = null;
    try {
        logStream = fs.createWriteStream(LAST_BUILD_LOG_PATH, { flags: 'w', encoding: 'utf8' });
    } catch (_) {}

    const emit = (payload) => {
        if (payload && payload.type === 'log' && payload.text && logStream) {
            try { logStream.write(`[${new Date().toISOString()}] ${payload.text}\n`); } catch (_) {}
        }
        if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
        }
    };
    const closeLog = () => {
        if (logStream) {
            try { logStream.end(); } catch (_) {}
            logStream = null;
        }
    };

    const format = (parsedUrl.searchParams.get('format') || 'apk').toLowerCase() === 'aab' ? 'aab' : 'apk';
    const runCapSync = parsedUrl.searchParams.get('capSync') === '1';

    if (activeBuildProc) {
        emit({ type: 'log', stream: 'stderr', text: `❌ Masih ada proses build (${activeBuildFormat?.toUpperCase()}) yang sedang berjalan.` });
        emit({ type: 'done', success: false, message: 'Proses build lain masih berjalan.' });
        return res.end();
    }

    if (!fs.existsSync(ANDROID_DIR)) {
        emit({ type: 'log', stream: 'stderr', text: `❌ Direktori Android tidak ditemukan: ${ANDROID_DIR}` });
        emit({ type: 'done', success: false, message: 'Direktori android tidak ditemukan.' });
        return res.end();
    }

    const javaHome = resolveJavaHome();
    if (!javaHome) {
        emit({ type: 'log', stream: 'stderr', text: '❌ JDK/JBR tidak ditemukan. Pastikan Android Studio JBR atau JDK 17 terpasang.' });
        emit({ type: 'done', success: false, message: 'JAVA_HOME tidak ditemukan.' });
        return res.end();
    }

    const meta = readGradleMetadata();
    // SSOT Auto-Sync: pastikan package.json selalu sinkron dengan build.gradle sebelum build jalan
    try {
        const syncRes = syncProjectVersion(meta.versionName, meta.versionCode);
        if (syncRes.updated.length > 0) {
            emit({ type: 'log', stream: 'info', text: `🔄 SSOT Version Sync otomatis memperbarui: ${syncRes.updated.join(', ')} → v${meta.versionName}` });
        }
    } catch (_) {}
    const hasReleaseKeystore = fs.existsSync(path.join(ANDROID_DIR, 'keystore.properties'));
    const gradleTask = format === 'aab' ? 'bundleRelease' : 'assembleRelease';

    const buildEnv = {
        ...process.env,
        JAVA_HOME: javaHome,
        PATH: `${path.join(javaHome, 'bin')}${path.delimiter}${process.env.PATH || ''}`
    };

    emit({ type: 'progress', pct: 5, stage: 'Menyiapkan lingkungan build...' });
    emit({ type: 'log', stream: 'info', text: `══════════════════════════════════════════════════════════` });
    emit({ type: 'log', stream: 'info', text: `🤖 ABSENTA ANDROID BUILDER — Format: ${format.toUpperCase()} (${gradleTask})` });
    emit({ type: 'log', stream: 'info', text: `📦 App: ${meta.applicationId} | Versi: v${meta.versionName} (code ${meta.versionCode})` });
    emit({ type: 'log', stream: 'info', text: `☕ JAVA_HOME: ${javaHome}` });
    emit({
        type: 'log',
        stream: hasReleaseKeystore ? 'success' : 'warn',
        text: hasReleaseKeystore
            ? '🔐 Signing: Play Store Release Keystore (keystore.properties aktif)'
            : '⚠️ Signing: Debug Keystore (keystore.properties belum dibuat — cocok untuk uji coba, bukan upload Play Store)'
    });
    emit({ type: 'log', stream: 'info', text: `══════════════════════════════════════════════════════════` });

    activeBuildFormat = format;
    let cancelledByClient = false;

    const runStep = (cmd, args, cwd, onDone) => {
        const proc = spawn(cmd, args, {
            cwd,
            env: buildEnv,
            windowsHide: true
        });
        activeBuildProc = proc;

        const handleChunk = (streamName) => (buf) => {
            const lines = buf.toString('utf8').split(/\r?\n/);
            for (const rawLine of lines) {
                const line = rawLine.trimEnd();
                if (!line) continue;
                emit({ type: 'log', stream: streamName, text: line });

                // Progress heuristics from Gradle task names
                if (line.includes('preBuild') || line.includes('Configure project')) {
                    emit({ type: 'progress', pct: 20, stage: 'Konfigurasi proyek Gradle...' });
                } else if (line.includes('processReleaseResources') || line.includes('mergeReleaseResources')) {
                    emit({ type: 'progress', pct: 40, stage: 'Memproses resource & manifest...' });
                } else if (line.includes('compileReleaseJavaWithJavac') || line.includes('compileReleaseKotlin')) {
                    emit({ type: 'progress', pct: 60, stage: 'Kompilasi kode native Android...' });
                } else if (line.includes('dexBuilder') || line.includes('mergeDex')) {
                    emit({ type: 'progress', pct: 75, stage: 'Mengemas bytecode DEX...' });
                } else if (line.includes('packageRelease') || line.includes('signReleaseBundle') || line.includes('bundleRelease')) {
                    emit({ type: 'progress', pct: 90, stage: `Menandatangani & mengemas ${format.toUpperCase()}...` });
                }
            }
        };

        proc.stdout.on('data', handleChunk('stdout'));
        proc.stderr.on('data', handleChunk('stderr'));

        proc.on('error', (err) => {
            activeBuildProc = null;
            onDone(1, err.message);
        });

        proc.on('close', (code) => {
            activeBuildProc = null;
            onDone(code, null);
        });
    };

    const startGradle = () => {
        emit({ type: 'progress', pct: runCapSync ? 22 : 12, stage: `Menjalankan gradlew ${gradleTask}...` });
        emit({ type: 'log', stream: 'info', text: `▶ Menjalankan: gradlew.bat ${gradleTask} --no-daemon` });

        runStep('cmd.exe', ['/c', 'gradlew.bat', gradleTask, '--no-daemon'], ANDROID_DIR, (code, errMsg) => {
            activeBuildFormat = null;
            if (cancelledByClient) {
                emit({ type: 'log', stream: 'warn', text: '🛑 Build dibatalkan.' });
                emit({ type: 'done', success: false, cancelled: true, message: 'Build dibatalkan.' });
                closeLog();
                return res.end();
            }

            if (code !== 0) {
                emit({ type: 'log', stream: 'stderr', text: `❌ Gradle selesai dengan exit code ${code}${errMsg ? ` (${errMsg})` : ''}` });
                emit({ type: 'log', stream: 'info', text: `📄 Log lengkap tersimpan di: ${LAST_BUILD_LOG_PATH}` });
                emit({ type: 'done', success: false, message: `Build Gradle gagal (exit code ${code}). Cek log di atas.` });
                closeLog();
                return res.end();
            }

            const targetPath = path.join(ANDROID_DIR, format === 'aab' ? AAB_REL_PATH : APK_REL_PATH);
            if (!fs.existsSync(targetPath)) {
                emit({ type: 'log', stream: 'stderr', text: `❌ Build selesai, tetapi file output tidak ditemukan di ${targetPath}` });
                emit({ type: 'done', success: false, message: 'File hasil build tidak ditemukan.' });
                return res.end();
            }

            // Buat salinan berversi di folder output agar nama file di Explorer ikut sinkron
            const versionedName = getVersionedFileName(meta, format);
            const versionedPath = path.join(path.dirname(targetPath), versionedName);
            try {
                fs.copyFileSync(targetPath, versionedPath);
                emit({ type: 'log', stream: 'success', text: `🏷️ File berversi dibuat: ${versionedPath}` });
            } catch (_) {}

            // Copy APK to deployer root for OTA convenience (matching build-apk.bat)
            if (format === 'apk') {
                try {
                    const otaDest = path.join(ROOT_DIR, 'Absenta-Master-OTA.apk');
                    fs.copyFileSync(targetPath, otaDest);
                    emit({ type: 'log', stream: 'success', text: `📋 Salinan OTA diperbarui: ${otaDest}` });
                } catch (copyErr) {
                    emit({ type: 'log', stream: 'warn', text: `⚠️ Gagal menyalin ke Absenta-Master-OTA.apk: ${copyErr.message}` });
                }
            }

            const artifact = getArtifactInfo(targetPath);
            emit({ type: 'progress', pct: 100, stage: `Build ${format.toUpperCase()} selesai!` });
            emit({ type: 'log', stream: 'success', text: `✅ BUILD BERHASIL! File: ${artifact.path} (${artifact.sizeMB} MB)` });
            emit({
                type: 'done',
                success: true,
                format,
                versionName: meta.versionName,
                versionCode: meta.versionCode,
                hasReleaseKeystore,
                artifact,
                downloadUrl: `/api/android-build/download?format=${format}`
            });
            closeLog();
            res.end();
        });
    };

    if (runCapSync) {
        emit({ type: 'progress', pct: 10, stage: 'Menjalankan npx cap sync android...' });
        emit({ type: 'log', stream: 'info', text: '▶ Menjalankan: npx cap sync android (sinkronisasi plugin & aset Capacitor)...' });
        runStep('cmd.exe', ['/c', 'npx', 'cap', 'sync', 'android'], FRONTEND_DIR, (code, errMsg) => {
            if (code !== 0) {
                activeBuildFormat = null;
                emit({ type: 'log', stream: 'stderr', text: `❌ cap sync android gagal (exit code ${code}${errMsg ? `: ${errMsg}` : ''})` });
                emit({ type: 'done', success: false, message: 'Gagal menjalankan npx cap sync android.' });
                return res.end();
            }
            emit({ type: 'log', stream: 'success', text: '✅ cap sync android selesai.' });
            startGradle();
        });
    } else {
        startGradle();
    }

    req.on('close', () => {
        // Keep build running if browser tab closes accidentally, unless explicitly cancelled via /cancel
        // Only mark stream ended cleanly
    });
}

function handleAndroidBuildDownload(req, res, parsedUrl) {
    const format = (parsedUrl.searchParams.get('format') || 'apk').toLowerCase() === 'aab' ? 'aab' : 'apk';
    const filePath = path.join(ANDROID_DIR, format === 'aab' ? AAB_REL_PATH : APK_REL_PATH);

    if (!fs.existsSync(filePath)) {
        return sendJson(res, 404, {
            success: false,
            message: `File ${format.toUpperCase()} belum tersedia. Jalankan build terlebih dahulu.`
        });
    }

    const meta = readGradleMetadata();
    const stat = fs.statSync(filePath);
    const downloadName = getVersionedFileName(meta, format);
    const contentType = format === 'apk'
        ? 'application/vnd.android.package-archive'
        : 'application/octet-stream';

    res.writeHead(200, {
        'Content-Type': contentType,
        'Content-Length': stat.size,
        'Content-Disposition': `attachment; filename="${downloadName}"`
    });

    const stream = fs.createReadStream(filePath);
    stream.pipe(res);
    stream.on('error', () => {
        if (!res.headersSent) {
            sendJson(res, 500, { success: false, message: 'Gagal membaca file hasil build.' });
        } else {
            res.end();
        }
    });
}

async function handleAndroidBuildOpenFolder(req, res) {
    const body = await readJsonBody(req);
    const format = (body.format || 'apk').toLowerCase() === 'aab' ? 'aab' : 'apk';
    const filePath = path.join(ANDROID_DIR, format === 'aab' ? AAB_REL_PATH : APK_REL_PATH);
    const dirPath = path.dirname(filePath);
    const meta = readGradleMetadata();
    const versionedPath = path.join(dirPath, getVersionedFileName(meta, format));

    let openedPath = filePath;
    try {
        if (fs.existsSync(versionedPath)) {
            spawn('explorer.exe', [`/select,${versionedPath}`], { detached: true, stdio: 'ignore' }).unref();
            openedPath = versionedPath;
        } else if (fs.existsSync(filePath)) {
            spawn('explorer.exe', [`/select,${filePath}`], { detached: true, stdio: 'ignore' }).unref();
            openedPath = filePath;
        } else if (fs.existsSync(dirPath)) {
            spawn('explorer.exe', [dirPath], { detached: true, stdio: 'ignore' }).unref();
            openedPath = dirPath;
        } else if (fs.existsSync(ANDROID_DIR)) {
            spawn('explorer.exe', [ANDROID_DIR], { detached: true, stdio: 'ignore' }).unref();
            openedPath = ANDROID_DIR;
        } else {
            return sendJson(res, 404, { success: false, message: 'Direktori Android tidak ditemukan.' });
        }

        return sendJson(res, 200, {
            success: true,
            openedPath,
            message: `Membuka Windows Explorer: ${openedPath}`
        });
    } catch (err) {
        return sendJson(res, 500, { success: false, message: `Gagal membuka Explorer: ${err.message}` });
    }
}

function handleAndroidBuildCancel(req, res) {
    if (activeBuildProc) {
        killProcessTree(activeBuildProc);
        activeBuildProc = null;
        activeBuildFormat = null;
        return sendJson(res, 200, { success: true, message: 'Proses build/upload Android dihentikan.' });
    }
    return sendJson(res, 200, { success: true, message: 'Tidak ada proses build/upload yang berjalan.' });
}

function handleAndroidUploadOtaApk(req, res) {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        'Connection': 'keep-alive'
    });

    if (!fs.existsSync(LOGS_DIR)) {
        try { fs.mkdirSync(LOGS_DIR, { recursive: true }); } catch (_) {}
    }
    let logStream = null;
    try {
        logStream = fs.createWriteStream(LAST_BUILD_LOG_PATH, { flags: 'w', encoding: 'utf8' });
    } catch (_) {}

    const emit = (payload) => {
        if (payload && payload.type === 'log' && payload.text && logStream) {
            try { logStream.write(`[${new Date().toISOString()}] ${payload.text}\n`); } catch (_) {}
        }
        if (!res.writableEnded) {
            res.write(`data: ${JSON.stringify(payload)}\n\n`);
        }
    };
    const closeLog = () => {
        if (logStream) {
            try { logStream.end(); } catch (_) {}
            logStream = null;
        }
    };

    if (activeBuildProc) {
        emit({ type: 'log', stream: 'stderr', text: `❌ Masih ada proses (${activeBuildFormat?.toUpperCase()}) yang sedang berjalan.` });
        emit({ type: 'done', success: false, message: 'Proses lain masih berjalan.' });
        return res.end();
    }

    const gradleApkPath = path.join(ANDROID_DIR, APK_REL_PATH);
    const otaMasterPath = path.join(ROOT_DIR, 'Absenta-Master-OTA.apk');
    const uploadScriptPath = path.join(ROOT_DIR, 'upload-apk-ota.ps1');

    if (!fs.existsSync(uploadScriptPath)) {
        emit({ type: 'log', stream: 'stderr', text: `❌ Skrip upload OTA tidak ditemukan: ${uploadScriptPath}` });
        emit({ type: 'done', success: false, message: 'Skrip upload-apk-ota.ps1 tidak ditemukan.' });
        return res.end();
    }

    let sourceApk = null;
    if (fs.existsSync(gradleApkPath)) {
        sourceApk = gradleApkPath;
        try {
            fs.copyFileSync(gradleApkPath, otaMasterPath);
        } catch (_) {}
    } else if (fs.existsSync(otaMasterPath)) {
        sourceApk = otaMasterPath;
    }

    if (!sourceApk) {
        emit({ type: 'log', stream: 'stderr', text: '❌ File APK belum tersedia. Silakan jalankan Build APK terlebih dahulu.' });
        emit({ type: 'done', success: false, message: 'File APK belum tersedia.' });
        return res.end();
    }

    const meta = readGradleMetadata();
    const artifact = getArtifactInfo(sourceApk);

    activeBuildFormat = 'ota-upload';
    emit({ type: 'progress', pct: 10, stage: 'Menyiapkan unggah APK ke Server OTA (ota.absenta.id)...' });
    emit({ type: 'log', stream: 'info', text: '══════════════════════════════════════════════════════════' });
    emit({ type: 'log', stream: 'info', text: `☁️ UPLOAD MASTER APK KE SERVER OTA (ota.absenta.id)` });
    emit({ type: 'log', stream: 'info', text: `📦 File: ${artifact.path} (${artifact.sizeMB} MB) | Versi: v${meta.versionName}` });
    emit({ type: 'log', stream: 'info', text: '══════════════════════════════════════════════════════════' });

    const psArgs = [
        '-NoProfile',
        '-ExecutionPolicy', 'Bypass',
        '-File', uploadScriptPath,
        '-Silent',
        '-ApkSource', sourceApk,
        '-AppVersion', meta.versionName
    ];

    const proc = spawn('powershell.exe', psArgs, {
        cwd: ROOT_DIR,
        windowsHide: true
    });
    activeBuildProc = proc;

    const handleChunk = (streamName) => (buf) => {
        const lines = buf.toString('utf8').split(/\r?\n/);
        for (const rawLine of lines) {
            const line = rawLine.trimEnd();
            if (!line) continue;
            emit({ type: 'log', stream: streamName, text: line });

            if (line.includes('Mengunggah Master APK')) {
                emit({ type: 'progress', pct: 40, stage: 'Mengunggah file APK via SCP ke VPS OTA...' });
            } else if (line.includes('Mengunggah Landing Page')) {
                emit({ type: 'progress', pct: 70, stage: 'Memperbarui halaman download ota.absenta.id...' });
            } else if (line.includes('Menempatkan file ke direktori web server')) {
                emit({ type: 'progress', pct: 88, stage: 'Finalisasi izin & manifest di VPS OTA...' });
            }
        }
    };

    proc.stdout.on('data', handleChunk('stdout'));
    proc.stderr.on('data', handleChunk('stderr'));

    proc.on('error', (err) => {
        activeBuildProc = null;
        activeBuildFormat = null;
        emit({ type: 'log', stream: 'stderr', text: `❌ Gagal menjalankan PowerShell uploader: ${err.message}` });
        emit({ type: 'done', success: false, message: err.message });
        res.end();
    });

    proc.on('close', (code) => {
        activeBuildProc = null;
        activeBuildFormat = null;
        if (code === 0) {
            emit({ type: 'progress', pct: 100, stage: 'APK berhasil dipublikasikan ke ota.absenta.id!' });
            emit({ type: 'log', stream: 'success', text: '✅ SELESAI! APK terbaru sudah live di https://ota.absenta.id/absenta.apk' });
            emit({
                type: 'done',
                success: true,
                action: 'ota-upload',
                versionName: meta.versionName,
                otaUrl: 'https://ota.absenta.id/',
                apkUrl: 'https://ota.absenta.id/absenta.apk'
            });
        } else {
            emit({ type: 'log', stream: 'stderr', text: `❌ Upload ke Server OTA gagal (exit code ${code}).` });
            emit({ type: 'done', success: false, message: `Upload OTA gagal (exit code ${code}).` });
        }
        res.end();
    });
}

module.exports = {
    handleAndroidBuildStatus,
    handleAndroidBuildStream,
    handleAndroidBuildDownload,
    handleAndroidBuildOpenFolder,
    handleAndroidBuildCancel,
    handleAndroidUploadOtaApk,
    handleAndroidBuildUpdateVersion
};
