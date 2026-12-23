// =============================================================================
// ABSENTA DEPLOYER - 1-KLIK BACKUP POSTGRESQL + REDIS MODULE
// =============================================================================

function openWorkspaceBackupModal() {
    const presetId = window.currentSelectedPresetId;
    if (!presetId) return;
    const p = (window.globalPresets || []).find((item) => item.id === presetId);
    if (!p) return;

    const modal = document.getElementById('backup-db-modal');
    const sub = document.getElementById('backup-modal-subtitle');
    const labelInput = document.getElementById('backup-label-input');
    const statusBox = document.getElementById('backup-status-box');

    if (sub) sub.innerText = `Server target: ${p.name || p.vpsIp} (${p.vpsUser || 'asepsuryadi'}@${p.vpsIp})`;
    if (labelInput && !labelInput.value) {
        const d = new Date();
        const ymd = `${d.getFullYear()}${String(d.getMonth() + 1).padStart(2, '0')}${String(d.getDate()).padStart(2, '0')}`;
        labelInput.value = `pasca_ujian_${ymd}`;
    }
    if (statusBox) {
        statusBox.style.display = 'none';
        statusBox.innerHTML = '';
    }
    if (modal) modal.style.display = 'flex';

    refreshWorkspaceBackupList();
    loadWorkspaceAutoBackupSchedule();
}

function toggleAutoBackupModeFields() {
    const mode = document.getElementById('auto-backup-mode')?.value || 'interval';
    const intWrap = document.getElementById('auto-backup-interval-wrap');
    const dailyWrap = document.getElementById('auto-backup-daily-wrap');
    if (intWrap) intWrap.style.display = mode === 'interval' ? 'block' : 'none';
    if (dailyWrap) dailyWrap.style.display = mode === 'daily' ? 'block' : 'none';
}

function renderAutoBackupStatusLine(cfg) {
    const el = document.getElementById('auto-backup-status-line');
    if (!el) return;
    if (!cfg) {
        el.innerHTML = 'Status: <span style="color:#94a3b8;">Nonaktif</span>';
        return;
    }
    const parts = [];
    if (cfg.running) {
        parts.push('<span style="color:#38bdf8; font-weight:700;">⏳ Sedang berjalan...</span>');
    } else if (cfg.enabled) {
        const nextTxt = cfg.nextRunAt ? new Date(cfg.nextRunAt).toLocaleString('id-ID') : '-';
        parts.push(`<span style="color:#34d399; font-weight:700;">● Aktif</span> • Berikutnya: <strong style="color:#e2e8f0;">${nextTxt}</strong>`);
    } else {
        parts.push('<span style="color:#94a3b8; font-weight:700;">○ Nonaktif</span>');
    }
    if (cfg.lastRunAt) {
        const lastTxt = new Date(cfg.lastRunAt).toLocaleString('id-ID');
        if (cfg.lastStatus === 'ok') {
            parts.push(`<br>Terakhir: <span style="color:#a7f3d0;">✅ ${lastTxt}</span> (${cfg.lastSize || '-'})`);
        } else if (cfg.lastStatus === 'error') {
            parts.push(`<br>Terakhir: <span style="color:#fca5a5;">❌ ${lastTxt}</span> (${cfg.lastError || 'Gagal'})`);
        }
    }
    el.innerHTML = parts.join(' ');
}

function loadWorkspaceAutoBackupSchedule() {
    const presetId = window.currentSelectedPresetId;
    if (!presetId) return;
    fetch('/api/backup-schedule?id=' + encodeURIComponent(presetId))
        .then((r) => r.json())
        .then((res) => {
            if (!res.success || !res.data) return;
            const cfg = res.data;
            const chk = document.getElementById('auto-backup-enabled-chk');
            const modeSel = document.getElementById('auto-backup-mode');
            const intSel = document.getElementById('auto-backup-interval');
            const dailyInp = document.getElementById('auto-backup-daily-time');
            const keepSel = document.getElementById('auto-backup-keep');
            if (chk) chk.checked = Boolean(cfg.enabled);
            if (modeSel) modeSel.value = cfg.mode === 'daily' ? 'daily' : 'interval';
            if (intSel) intSel.value = String(cfg.intervalMinutes || 120);
            if (dailyInp) dailyInp.value = cfg.dailyTime || '15:30';
            if (keepSel) keepSel.value = String(cfg.keepLocalCount ?? 14);
            toggleAutoBackupModeFields();
            renderAutoBackupStatusLine(cfg);
        })
        .catch(() => {});
}

function saveWorkspaceAutoBackupSchedule() {
    const presetId = window.currentSelectedPresetId;
    if (!presetId) return;
    const btn = document.getElementById('btn-save-auto-backup');
    const payload = {
        enabled: Boolean(document.getElementById('auto-backup-enabled-chk')?.checked),
        mode: document.getElementById('auto-backup-mode')?.value || 'interval',
        intervalMinutes: Number(document.getElementById('auto-backup-interval')?.value || 120),
        dailyTime: document.getElementById('auto-backup-daily-time')?.value || '15:30',
        keepLocalCount: Number(document.getElementById('auto-backup-keep')?.value ?? 14),
    };
    if (btn) {
        btn.disabled = true;
        btn.innerText = '⏳ Menyimpan...';
    }
    fetch('/api/backup-schedule?id=' + encodeURIComponent(presetId), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
    })
        .then((r) => r.json())
        .then((res) => {
            if (btn) {
                btn.disabled = false;
                btn.innerText = '💾 Simpan Jadwal';
            }
            if (res.success && res.data) {
                renderAutoBackupStatusLine(res.data);
                if (typeof showToast === 'function') {
                    showToast(res.message || 'Jadwal auto-backup disimpan!', 'success');
                }
            }
        })
        .catch(() => {
            if (btn) {
                btn.disabled = false;
                btn.innerText = '💾 Simpan Jadwal';
            }
        });
}

function closeBackupModal() {
    const modal = document.getElementById('backup-db-modal');
    if (modal) modal.style.display = 'none';
}

function refreshWorkspaceBackupList() {
    const presetId = window.currentSelectedPresetId;
    const container = document.getElementById('backup-list-container');
    if (!presetId || !container) return;

    container.innerHTML = '<div style="text-align:center; padding:12px; color:#94a3b8;">⏳ Membaca daftar backup di server...</div>';

    fetch('/api/backup-list?id=' + encodeURIComponent(presetId))
        .then((r) => r.json())
        .then((res) => {
            if (!res.success) {
                container.innerHTML = `<div style="color:#f87171;">⚠️ ${res.message || 'Gagal memuat daftar backup.'}</div>`;
                return;
            }
            const items = res.data || [];
            if (items.length === 0) {
                container.innerHTML = '<div style="text-align:center; padding:14px; color:#64748b;">Belum ada file backup di <code>~/backups/absenta</code>. Klik tombol di atas untuk membuat cadangan pertama.</div>';
                return;
            }
            let html = '<div style="display:flex; flex-direction:column; gap:6px;">';
            items.forEach((it) => {
                const tgl = it.createdAt ? new Date(it.createdAt).toLocaleString('id-ID') : '-';
                const localBadge = it.hasLocalCopy
                    ? '<span style="color:#34d399; font-size:10px; font-weight:700; background:rgba(52,211,153,0.12); padding:2px 6px; border-radius:4px;">✅ Ada di PC Lokal</span>'
                    : '<span style="color:#94a3b8; font-size:10px; background:rgba(148,163,184,0.12); padding:2px 6px; border-radius:4px;">VPS Only</span>';
                const dlUrl = `/api/backup-download?id=${encodeURIComponent(presetId)}&file=${encodeURIComponent(it.file)}`;
                html += `
                    <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; padding:8px 10px; background:rgba(30,41,59,0.55); border:1px solid rgba(148,163,184,0.15); border-radius:8px; flex-wrap:wrap;">
                        <div style="min-width:0; flex:1;">
                            <div style="font-family:monospace; font-weight:700; color:#f1f5f9; font-size:12px; word-break:break-all;">${it.file}</div>
                            <div style="font-size:10.5px; color:#94a3b8; margin-top:2px; display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                                <span>📦 <strong>${it.sizeHuman}</strong></span>
                                <span>🕒 ${tgl}</span>
                                ${localBadge}
                            </div>
                        </div>
                        <a href="${dlUrl}" class="btn-action-inline" style="text-decoration:none; font-size:11px; padding:5px 10px; color:#38bdf8; border-color:rgba(56,189,248,0.4);">
                            ⬇️ Unduh
                        </a>
                    </div>
                `;
            });
            html += '</div>';
            container.innerHTML = html;
        })
        .catch((err) => {
            container.innerHTML = `<div style="color:#f87171;">⚠️ Error jaringan: ${err.message}</div>`;
        });
}

function executeWorkspaceBackupNow() {
    const presetId = window.currentSelectedPresetId;
    if (!presetId) return;

    const btn = document.getElementById('btn-run-backup-now');
    const statusBox = document.getElementById('backup-status-box');
    const labelVal = (document.getElementById('backup-label-input')?.value || '').trim();
    const copyLocal = document.getElementById('backup-copy-local-chk')?.checked ? '1' : '0';
    const includeUploads = document.getElementById('backup-include-uploads-chk')?.checked ? '1' : '0';

    if (btn) {
        btn.disabled = true;
        btn.innerText = '⏳ Menjalankan Redis BGSAVE + pg_dump...';
    }
    if (statusBox) {
        statusBox.style.display = 'block';
        statusBox.style.background = 'rgba(56, 189, 248, 0.1)';
        statusBox.style.border = '1px solid rgba(56, 189, 248, 0.35)';
        statusBox.style.color = '#bae6fd';
        statusBox.innerHTML = '⏳ Sedang membekukan snapshot Redis &amp; mengompresi database PostgreSQL (mohon tunggu 10–30 detik)...';
    }

    const url = `/api/backup-now?id=${encodeURIComponent(presetId)}&label=${encodeURIComponent(labelVal)}&copyLocal=${copyLocal}&includeUploads=${includeUploads}`;
    fetch(url, { method: 'POST' })
        .then((r) => r.json())
        .then((res) => {
            if (btn) {
                btn.disabled = false;
                btn.innerText = '💾 Jalankan Backup PostgreSQL + Redis Sekarang';
            }
            if (!res.success) {
                if (statusBox) {
                    statusBox.style.background = 'rgba(239, 68, 68, 0.12)';
                    statusBox.style.border = '1px solid rgba(239, 68, 68, 0.4)';
                    statusBox.style.color = '#fca5a5';
                    statusBox.innerHTML = `❌ <strong>Backup Gagal:</strong> ${res.message || 'Terjadi kesalahan.'}`;
                }
                return;
            }
            const d = res.data || {};
            const sec = ((res.durationMs || 0) / 1000).toFixed(1);
            if (statusBox) {
                statusBox.style.background = 'rgba(16, 185, 129, 0.14)';
                statusBox.style.border = '1px solid rgba(16, 185, 129, 0.45)';
                statusBox.style.color = '#a7f3d0';
                statusBox.innerHTML = `
                    ✅ <strong>Backup ${d.appType === 'licensing' ? 'Server Lisensi' : 'Absenta'} Berhasil dalam ${sec} detik!</strong><br>
                    • Dump DB VPS: <code>${d.remotePath}</code> (<strong>${d.sizeHuman}</strong>)<br>
                    ${d.uploadsFile ? `• Arsip Foto/Media: <code>${d.uploadsFile}</code> (<strong>${d.uploadsSizeHuman || '-'}</strong>)<br>` : ''}
                    • Redis BGSAVE: <code>${d.redisStatus}</code><br>
                    ${d.localCopyPath ? `• Salinan PC Lokal: <code>${d.localCopyPath}</code>` : (d.localCopyError ? `• ⚠️ Gagal salin lokal: ${d.localCopyError}` : '• Salinan lokal: dilewati')}
                    ${d.uploadsLocalCopyPath ? `<br>• Media Lokal: <code>${d.uploadsLocalCopyPath}</code>` : ''}
                `;
            }
            refreshWorkspaceBackupList();
        })
        .catch((err) => {
            if (btn) {
                btn.disabled = false;
                btn.innerText = '💾 Jalankan Backup PostgreSQL + Redis Sekarang';
            }
            if (statusBox) {
                statusBox.style.background = 'rgba(239, 68, 68, 0.12)';
                statusBox.style.border = '1px solid rgba(239, 68, 68, 0.4)';
                statusBox.style.color = '#fca5a5';
                statusBox.innerHTML = `❌ <strong>Error koneksi:</strong> ${err.message}`;
            }
        });
}
