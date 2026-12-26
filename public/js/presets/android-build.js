let _abEventSource = null;
let _abTimerInterval = null;
let _abStartTime = 0;
let _abSelectedFormat = 'apk';

function openAndroidBuildModal() {
    const modal = document.getElementById('android-build-modal');
    if (!modal) return;
    modal.style.display = 'flex';
    refreshAndroidBuildStatus();
}

function closeAndroidBuildModal() {
    const modal = document.getElementById('android-build-modal');
    if (modal) modal.style.display = 'none';
}

function selectAndroidBuildFormat(fmt) {
    _abSelectedFormat = fmt === 'aab' ? 'aab' : 'apk';
    const cardApk = document.getElementById('ab-card-apk');
    const cardAab = document.getElementById('ab-card-aab');
    const radioApk = document.getElementById('ab-radio-apk');
    const radioAab = document.getElementById('ab-radio-aab');
    const startBtn = document.getElementById('ab-btn-start');
    const autoOtaWrap = document.getElementById('ab-auto-ota-wrap');
    if (autoOtaWrap) autoOtaWrap.style.display = _abSelectedFormat === 'apk' ? 'flex' : 'none';

    if (radioApk) radioApk.checked = _abSelectedFormat === 'apk';
    if (radioAab) radioAab.checked = _abSelectedFormat === 'aab';

    if (cardApk) {
        cardApk.style.borderColor = _abSelectedFormat === 'apk' ? '#10b981' : 'rgba(148,163,184,0.22)';
        cardApk.style.background = _abSelectedFormat === 'apk' ? 'rgba(16, 185, 129, 0.14)' : 'rgba(15, 23, 42, 0.6)';
    }
    if (cardAab) {
        cardAab.style.borderColor = _abSelectedFormat === 'aab' ? '#38bdf8' : 'rgba(148,163,184,0.22)';
        cardAab.style.background = _abSelectedFormat === 'aab' ? 'rgba(56, 189, 248, 0.14)' : 'rgba(15, 23, 42, 0.6)';
    }
    if (startBtn && !startBtn.disabled) {
        if (_abSelectedFormat === 'aab') {
            startBtn.textContent = '🚀 Mulai Build AAB (Google Play Store)';
            startBtn.style.background = 'linear-gradient(135deg, #0284c7, #38bdf8)';
        } else {
            startBtn.textContent = '🚀 Mulai Build APK Sekarang';
            startBtn.style.background = 'linear-gradient(135deg, #059669, #10b981)';
        }
    }
}

function _formatAbDate(iso) {
    if (!iso) return '-';
    try {
        return new Date(iso).toLocaleString('id-ID', {
            day: '2-digit', month: '2-digit', year: 'numeric',
            hour: '2-digit', minute: '2-digit', second: '2-digit'
        });
    } catch (_) {
        return iso;
    }
}

function _renderArtifactCard(type, info) {
    const badge = document.getElementById(`ab-${type}-badge`);
    const meta = document.getElementById(`ab-${type}-meta`);
    const dlBtn = document.getElementById(`ab-btn-dl-${type}`);
    if (!badge || !meta || !dlBtn) return;

    if (info && info.exists) {
        badge.textContent = `✅ ${info.sizeMB} MB`;
        badge.style.background = type === 'apk' ? 'rgba(16,185,129,0.2)' : 'rgba(56,189,248,0.2)';
        badge.style.color = type === 'apk' ? '#6ee7b7' : '#7dd3fc';
        meta.innerHTML = `Terakhir dibuild: <strong style="color:#e2e8f0;">${_formatAbDate(info.mtime)}</strong>`;
        dlBtn.style.pointerEvents = 'auto';
        dlBtn.style.opacity = '1';
        if (type === 'apk') {
            const otaBtn = document.getElementById('ab-btn-upload-ota');
            if (otaBtn) { otaBtn.disabled = false; otaBtn.style.opacity = '1'; }
        }
    } else {
        badge.textContent = 'Belum Dibuild';
        badge.style.background = 'rgba(148,163,184,0.16)';
        badge.style.color = '#94a3b8';
        meta.textContent = `Belum ada file app-release.${type}. Klik Mulai Build di atas.`;
        dlBtn.style.pointerEvents = 'none';
        dlBtn.style.opacity = '0.45';
        if (type === 'apk') {
            const otaBtn = document.getElementById('ab-btn-upload-ota');
            if (otaBtn) { otaBtn.disabled = true; otaBtn.style.opacity = '0.45'; }
        }
    }
}

async function refreshAndroidBuildStatus() {
    const subtitle = document.getElementById('ab-subtitle');
    const banner = document.getElementById('ab-env-banner');

    try {
        const res = await fetch('/api/android-build/status');
        const data = await res.json();
        if (!data.success) throw new Error(data.message || 'Gagal memuat status');

        if (subtitle) {
            subtitle.innerHTML = `<code style="color:#38bdf8;">${data.applicationId}</code> • Versi <strong style="color:#e2e8f0;">v${data.versionName}</strong> (versionCode ${data.versionCode})`;
        }
        const vNameInput = document.getElementById('ab-input-vname');
        const vCodeInput = document.getElementById('ab-input-vcode');
        if (vNameInput && document.activeElement !== vNameInput) vNameInput.value = data.versionName;
        if (vCodeInput && document.activeElement !== vCodeInput) vCodeInput.value = data.versionCode;

        const smartNote = document.getElementById('ab-smart-version-note');
        if (smartNote && data.smartVersion) {
            const sv = data.smartVersion;
            if (sv.hasChanges) {
                smartNote.style.color = '#6ee7b7';
                smartNote.innerHTML = `✨ <strong>${sv.reason}</strong>`;
            } else {
                smartNote.style.color = '#94a3b8';
                smartNote.textContent = `✅ ${sv.reason}`;
            }
        }

        if (banner) {
            if (!data.androidDirExists || !data.javaHome) {
                banner.style.background = 'rgba(239, 68, 68, 0.14)';
                banner.style.borderColor = 'rgba(239, 68, 68, 0.45)';
                banner.style.color = '#fca5a5';
                banner.innerHTML = `❌ Lingkungan belum siap: ${!data.androidDirExists ? 'Folder Android tidak ditemukan. ' : ''}${!data.javaHome ? 'JDK/JBR tidak ditemukan.' : ''}`;
            } else if (data.hasReleaseKeystore) {
                banner.style.background = 'rgba(16, 185, 129, 0.12)';
                banner.style.borderColor = 'rgba(16, 185, 129, 0.4)';
                banner.style.color = '#a7f3d0';
                banner.innerHTML = `🔐 <strong>Play Store Release Keystore Aktif</strong> (<code>keystore.properties</code> terdeteksi) • JDK siap di <code>${data.javaHome}</code>`;
            } else {
                banner.style.background = 'rgba(245, 158, 11, 0.12)';
                banner.style.borderColor = 'rgba(245, 158, 11, 0.42)';
                banner.style.color = '#fde68a';
                banner.innerHTML = `⚠️ <strong>Mode Debug Keystore</strong> (<code>keystore.properties</code> belum dibuat). APK bisa langsung diinstall untuk uji coba; untuk upload <strong>.aab</strong> ke Google Play Console, buat file <code>absenta_frontend/android/keystore.properties</code> terlebih dahulu.`;
            }
        }

        _renderArtifactCard('apk', data.apk);
        _renderArtifactCard('aab', data.aab);
    } catch (err) {
        if (banner) {
            banner.style.color = '#fca5a5';
            banner.textContent = `❌ Gagal membaca status proyek Android: ${err.message}`;
        }
    }
}

function _appendAbLog(text, stream) {
    const box = document.getElementById('ab-log-box');
    if (!box) return;
    const span = document.createElement('span');
    if (stream === 'stderr') span.style.color = '#fca5a5';
    else if (stream === 'success') span.style.color = '#6ee7b7';
    else if (stream === 'warn') span.style.color = '#fde68a';
    else if (stream === 'info') span.style.color = '#7dd3fc';
    else span.style.color = '#cbd5e1';
    span.textContent = text + '\n';
    box.appendChild(span);
    box.scrollTop = box.scrollHeight;
}

function _setAbBuildingState(isBuilding) {
    const startBtn = document.getElementById('ab-btn-start');
    const autoOtaWrap = document.getElementById('ab-auto-ota-wrap');
    if (autoOtaWrap) autoOtaWrap.style.display = _abSelectedFormat === 'apk' ? 'flex' : 'none';
    const cancelBtn = document.getElementById('ab-btn-cancel');
    if (startBtn) {
        startBtn.disabled = isBuilding;
        startBtn.style.opacity = isBuilding ? '0.55' : '1';
        if (isBuilding) {
            startBtn.textContent = `⏳ Sedang Build ${_abSelectedFormat.toUpperCase()}...`;
        } else {
            selectAndroidBuildFormat(_abSelectedFormat);
        }
    }
    if (cancelBtn) {
        cancelBtn.style.display = isBuilding ? 'inline-block' : 'none';
    }
}

function _stopAbTimer() {
    if (_abTimerInterval) {
        clearInterval(_abTimerInterval);
        _abTimerInterval = null;
    }
}

function startAndroidBuild() {
    if (_abEventSource) {
        _abEventSource.close();
        _abEventSource = null;
    }

    const wrap = document.getElementById('ab-progress-wrap');
    const logBox = document.getElementById('ab-log-box');
    const bar = document.getElementById('ab-progress-bar');
    const pctEl = document.getElementById('ab-pct');
    const stageEl = document.getElementById('ab-stage-label');
    const timerEl = document.getElementById('ab-timer');
    const capSyncChk = document.getElementById('ab-capsync-chk');

    if (wrap) wrap.style.display = 'flex';
    if (logBox) logBox.innerHTML = '';
    if (bar) bar.style.width = '5%';
    if (pctEl) pctEl.textContent = '5%';
    if (stageEl) stageEl.textContent = `Memulai build ${_abSelectedFormat.toUpperCase()}...`;

    _setAbBuildingState(true);
    _abStartTime = Date.now();
    _stopAbTimer();
    _abTimerInterval = setInterval(() => {
        const secs = Math.floor((Date.now() - _abStartTime) / 1000);
        const mm = String(Math.floor(secs / 60)).padStart(2, '0');
        const ss = String(secs % 60).padStart(2, '0');
        if (timerEl) timerEl.textContent = `⏱️ ${mm}:${ss}`;
    }, 1000);

    const capSync = capSyncChk && capSyncChk.checked ? '1' : '0';
    const smartBumpChk = document.getElementById('ab-smart-bump-chk');
    const smartBump = smartBumpChk && !smartBumpChk.checked ? '0' : '1';
    const url = `/api/android-build/stream?format=${encodeURIComponent(_abSelectedFormat)}&capSync=${capSync}&smartBump=${smartBump}`;

    const es = new EventSource(url);
    _abEventSource = es;

    es.onmessage = (evt) => {
        let msg;
        try { msg = JSON.parse(evt.data); } catch (_) { return; }

        if (msg.type === 'log') {
            _appendAbLog(msg.text, msg.stream);
        } else if (msg.type === 'progress') {
            if (bar && typeof msg.pct === 'number') bar.style.width = `${msg.pct}%`;
            if (pctEl && typeof msg.pct === 'number') pctEl.textContent = `${msg.pct}%`;
            if (stageEl && msg.stage) stageEl.textContent = msg.stage;
        } else if (msg.type === 'done') {
            es.close();
            _abEventSource = null;
            _stopAbTimer();
            _setAbBuildingState(false);

            if (msg.success) {
                if (bar) bar.style.width = '100%';
                if (pctEl) pctEl.textContent = '100%';
                if (stageEl) {
                    stageEl.textContent = `✅ Build ${msg.format.toUpperCase()} selesai! Siap diunduh di bawah.`;
                    stageEl.style.color = '#34d399';
                }
                const autoOtaChk = document.getElementById('ab-auto-ota-chk');
                if (msg.format === 'apk' && autoOtaChk && autoOtaChk.checked) {
                    refreshAndroidBuildStatus();
                    setTimeout(() => uploadApkToOtaServer(true), 400);
                    return;
                }
            } else {
                if (stageEl) {
                    stageEl.textContent = `❌ ${msg.message || 'Build gagal.'}`;
                    stageEl.style.color = '#fca5a5';
                }
            }
            refreshAndroidBuildStatus();
        }
    };

    es.onerror = () => {
        es.close();
        _abEventSource = null;
        _stopAbTimer();
        _setAbBuildingState(false);
        _appendAbLog('⚠️ Koneksi stream terputus.', 'warn');
        refreshAndroidBuildStatus();
    };
}

async function cancelAndroidBuild() {
    try {
        await fetch('/api/android-build/cancel', { method: 'POST' });
    } catch (_) {}
    if (_abEventSource) {
        _abEventSource.close();
        _abEventSource = null;
    }
    _stopAbTimer();
    _setAbBuildingState(false);
    _appendAbLog('🛑 Proses build dibatalkan oleh pengguna.', 'warn');
    const stageEl = document.getElementById('ab-stage-label');
    if (stageEl) {
        stageEl.textContent = '🛑 Build dibatalkan.';
        stageEl.style.color = '#fde68a';
    }
}

function bumpAndroidPatchVersion() {
    const vNameInput = document.getElementById('ab-input-vname');
    const vCodeInput = document.getElementById('ab-input-vcode');
    if (!vNameInput || !vCodeInput) return;
    const parts = (vNameInput.value || '1.0.0').split('.').map((n) => parseInt(n, 10) || 0);
    while (parts.length < 3) parts.push(0);
    parts[2] += 1;
    vNameInput.value = `${parts[0]}.${parts[1]}.${parts[2]}`;
    vCodeInput.value = String((parseInt(vCodeInput.value, 10) || 1) + 1);
}

async function saveAndroidSsotVersion() {
    const vNameInput = document.getElementById('ab-input-vname');
    const vCodeInput = document.getElementById('ab-input-vcode');
    const btn = document.getElementById('ab-btn-save-version');
    if (!vNameInput || !vCodeInput) return;

    const versionName = vNameInput.value.trim();
    const versionCode = parseInt(vCodeInput.value, 10);
    if (btn) { btn.disabled = true; btn.textContent = '⏳ Menyimpan...'; }

    try {
        const res = await fetch('/api/android-build/version', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ versionName, versionCode })
        });
        const data = await res.json();
        if (!data.success) {
            alert(data.message || 'Gagal menyimpan versi.');
        } else {
            await refreshAndroidBuildStatus();
            if (btn) {
                btn.textContent = '✅ Tersinkron!';
                setTimeout(() => { btn.textContent = '💾 Simpan & Sinkronkan'; }, 1800);
            }
        }
    } catch (err) {
        alert(`Error: ${err.message}`);
    } finally {
        if (btn) btn.disabled = false;
    }
}

function copyAndroidBuildLog() {
    const box = document.getElementById('ab-log-box');
    if (!box) return;
    navigator.clipboard?.writeText(box.textContent || '').then(() => {
        alert('Log build berhasil disalin ke clipboard.');
    }).catch(() => {});
}

async function openAndroidBuildFolder(format) {
    try {
        const res = await fetch('/api/android-build/open-folder', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ format })
        });
        const data = await res.json();
        if (!data.success) {
            alert(data.message || 'Gagal membuka folder hasil build.');
        }
    } catch (err) {
        alert(`Gagal membuka folder: ${err.message}`);
    }
}

function uploadApkToOtaServer(appendLog = false) {
    if (_abEventSource) {
        _abEventSource.close();
        _abEventSource = null;
    }

    const wrap = document.getElementById('ab-progress-wrap');
    const logBox = document.getElementById('ab-log-box');
    const bar = document.getElementById('ab-progress-bar');
    const pctEl = document.getElementById('ab-pct');
    const stageEl = document.getElementById('ab-stage-label');
    const timerEl = document.getElementById('ab-timer');
    const otaBtn = document.getElementById('ab-btn-upload-ota');

    if (wrap) wrap.style.display = 'flex';
    if (logBox && !appendLog) logBox.innerHTML = '';
    if (bar) bar.style.width = '10%';
    if (pctEl) pctEl.textContent = '10%';
    if (stageEl) {
        stageEl.textContent = '☁️ Mengunggah APK ke Server OTA (ota.absenta.id)...';
        stageEl.style.color = '#c4b5fd';
    }

    _setAbBuildingState(true);
    if (otaBtn) {
        otaBtn.disabled = true;
        otaBtn.textContent = '⏳ Mengunggah ke Server OTA...';
        otaBtn.style.opacity = '0.6';
    }

    _abStartTime = Date.now();
    _stopAbTimer();
    _abTimerInterval = setInterval(() => {
        const secs = Math.floor((Date.now() - _abStartTime) / 1000);
        const mm = String(Math.floor(secs / 60)).padStart(2, '0');
        const ss = String(secs % 60).padStart(2, '0');
        if (timerEl) timerEl.textContent = `⏱️ ${mm}:${ss}`;
    }, 1000);

    const es = new EventSource('/api/android-build/upload-ota-apk');
    _abEventSource = es;

    const resetOtaBtn = () => {
        if (otaBtn) {
            otaBtn.textContent = '☁️ Upload APK ke Server OTA (ota.absenta.id)';
        }
    };

    es.onmessage = (evt) => {
        let msg;
        try { msg = JSON.parse(evt.data); } catch (_) { return; }

        if (msg.type === 'log') {
            _appendAbLog(msg.text, msg.stream);
        } else if (msg.type === 'progress') {
            if (bar && typeof msg.pct === 'number') bar.style.width = `${msg.pct}%`;
            if (pctEl && typeof msg.pct === 'number') pctEl.textContent = `${msg.pct}%`;
            if (stageEl && msg.stage) stageEl.textContent = msg.stage;
        } else if (msg.type === 'done') {
            es.close();
            _abEventSource = null;
            _stopAbTimer();
            _setAbBuildingState(false);
            resetOtaBtn();

            if (msg.success) {
                if (bar) bar.style.width = '100%';
                if (pctEl) pctEl.textContent = '100%';
                if (stageEl) {
                    stageEl.innerHTML = `✅ Master APK live di <a href="${msg.otaUrl}" target="_blank" style="color:#6ee7b7; text-decoration:underline;">ota.absenta.id</a>!`;
                    stageEl.style.color = '#34d399';
                }
            } else {
                if (stageEl) {
                    stageEl.textContent = `❌ ${msg.message || 'Upload OTA gagal.'}`;
                    stageEl.style.color = '#fca5a5';
                }
            }
            refreshAndroidBuildStatus();
        }
    };

    es.onerror = () => {
        es.close();
        _abEventSource = null;
        _stopAbTimer();
        _setAbBuildingState(false);
        resetOtaBtn();
        _appendAbLog('⚠️ Koneksi stream upload OTA terputus.', 'warn');
        refreshAndroidBuildStatus();
    };
}
