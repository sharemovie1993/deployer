// Cluster Deployment JS Controller (100% Dynamic + Smart Assistant Guardrails + 5-Phase Progress Tracker)
let clusterEventSource = null;
let cachedClusterPresets = [];
let clusterTimerInterval = null;
let clusterStartTimeMs = 0;

function isValidIpv4(ip) {
    return /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/.test(String(ip || '').trim());
}

function getSelectedPrimaryPreset() {
    const select = document.getElementById('cluster-preset-select');
    const selectedId = select ? select.value : window.activePresetId;
    return cachedClusterPresets.find(p => p.id === selectedId) || cachedClusterPresets[0] || null;
}

function initClusterPresetBindings() {
    fetch('/api/presets')
        .then(r => r.json())
        .then(res => {
            if (!res.success || !Array.isArray(res.data)) return;
            cachedClusterPresets = res.data.filter(p => p.project !== 'licensing');
            if (cachedClusterPresets.length === 0) cachedClusterPresets = res.data;

            const select = document.getElementById('cluster-preset-select');
            if (select) {
                select.innerHTML = cachedClusterPresets.map(p =>
                    `<option value="${p.id}">🌐 ${p.name || p.vpsIp} (${p.vpsIp})</option>`
                ).join('');
                if (window.activePresetId && cachedClusterPresets.some(p => p.id === window.activePresetId)) {
                    select.value = window.activePresetId;
                }
            }
            applyClusterPresetToFields(true);
        })
        .catch(() => {});
}

function onClusterPresetChange() {
    applyClusterPresetToFields(true);
}

function applyClusterPresetToFields(forceOverwrite = false) {
    const preset = getSelectedPrimaryPreset();
    if (!preset) return;

    const apiInput = document.getElementById('cluster-api-nodes');
    const waInput = document.getElementById('cluster-wa-node');
    const lbInput = document.getElementById('cluster-lb-node');
    const dbInput = document.getElementById('cluster-db-node');
    const userInput = document.getElementById('cluster-vps-user');
    const sudoInput = document.getElementById('cluster-sudo-pass');
    const keyChoice = document.getElementById('cluster-key-choice');
    const keyPathInput = document.getElementById('cluster-key-path');

    if (apiInput && (forceOverwrite || !apiInput.value.trim())) apiInput.value = preset.clusterApiNodes || preset.vpsIp || '';
    if (waInput && (forceOverwrite || !waInput.value.trim())) waInput.value = preset.vpsIp || '';
    if (lbInput && (forceOverwrite || !lbInput.value.trim())) lbInput.value = preset.vpsIp || '';
    if (dbInput && (forceOverwrite || !dbInput.value.trim())) dbInput.value = preset.vpsIp || '';
    if (userInput && (forceOverwrite || !userInput.value.trim())) userInput.value = preset.vpsUser || '';
    if (sudoInput && preset.vpsSudoPass) sudoInput.value = preset.vpsSudoPass;

    const rawKey = preset.vpsKeyPath || preset.sshKeyChoice || 'nginxonly.pem';
    if (keyChoice) {
        if (rawKey === 'nginxonly.pem' || rawKey === 'ls-key.pem') {
            keyChoice.value = rawKey;
        } else {
            keyChoice.value = 'custom';
            if (keyPathInput) keyPathInput.value = rawKey;
        }
        toggleClusterCustomKey();
    }

    renderClusterAssistantUI();
}

function parseApiNodeList() {
    const raw = document.getElementById('cluster-api-nodes')?.value || '';
    const seen = new Set();
    const list = [];
    raw.split(',').forEach(part => {
        const clean = part.trim();
        if (clean && !seen.has(clean)) {
            seen.add(clean);
            list.push(clean);
        }
    });
    return list;
}

function addSecondaryWorkerIpUI() {
    const input = document.getElementById('cluster-add-worker-ip');
    const apiInput = document.getElementById('cluster-api-nodes');
    if (!input || !apiInput) return;

    const candidateIp = input.value.trim();
    if (!candidateIp) {
        alert('Ketik alamat IPv4 VM Linux baru terlebih dahulu (contoh: 10.10.10.20).');
        return;
    }
    if (!isValidIpv4(candidateIp)) {
        alert(`Format alamat IP "${candidateIp}" tidak valid! Harap masukkan IPv4 yang benar (contoh: 10.10.10.20).`);
        return;
    }

    const currentList = parseApiNodeList();
    if (currentList.includes(candidateIp)) {
        alert(`Node ${candidateIp} sudah ada di dalam daftar cluster.`);
        input.value = '';
        return;
    }

    currentList.push(candidateIp);
    apiInput.value = currentList.join(', ');
    input.value = '';
    renderClusterAssistantUI();
    persistClusterNodesToPreset();
}

function removeSecondaryWorkerIpUI(ipToRemove) {
    const primaryIp = document.getElementById('cluster-db-node')?.value.trim();
    if (ipToRemove === primaryIp) {
        alert('Proteksi Asisten: Server Utama (Primary Node) tidak boleh dihapus dari cluster.');
        return;
    }
    const apiInput = document.getElementById('cluster-api-nodes');
    if (!apiInput) return;
    const nextList = parseApiNodeList().filter(ip => ip !== ipToRemove);
    apiInput.value = nextList.join(', ');
    renderClusterAssistantUI();
    persistClusterNodesToPreset();
}

function resetToSinglePrimaryNodeUI() {
    const preset = getSelectedPrimaryPreset();
    const primaryIp = document.getElementById('cluster-db-node')?.value.trim() || preset?.vpsIp || '';
    const apiInput = document.getElementById('cluster-api-nodes');
    if (apiInput && primaryIp) {
        apiInput.value = primaryIp;
    }
    renderClusterAssistantUI();
    persistClusterNodesToPreset();
}

let clusterNodesSaveTimer = null;
function persistClusterNodesToPreset() {
    const preset = getSelectedPrimaryPreset();
    if (!preset || !preset.id) return;
    const nodesStr = parseApiNodeList().join(', ');
    if ((preset.clusterApiNodes || '') === nodesStr) return;
    preset.clusterApiNodes = nodesStr;

    fetch('/api/presets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...preset, clusterApiNodes: nodesStr })
    }).catch(() => {});
}

function onClusterApiNodesInput() {
    renderClusterAssistantUI();
    clearTimeout(clusterNodesSaveTimer);
    clusterNodesSaveTimer = setTimeout(persistClusterNodesToPreset, 400);
}

function toggleClusterAdvancedRoles() {
    const box = document.getElementById('cluster-advanced-roles-box');
    const btn = document.getElementById('btn-toggle-cluster-advanced');
    if (!box) return;
    const isHidden = box.style.display === 'none';
    box.style.display = isHidden ? 'block' : 'none';
    if (btn) {
        btn.textContent = isHidden ? '🔼 Sembunyikan Parameter Lanjutan' : '⚙️ Tampilkan Parameter Lanjutan / SSH';
    }
}

function renderClusterAssistantUI() {
    const chipsContainer = document.getElementById('cluster-visual-chips');
    const assistantBox = document.getElementById('cluster-assistant-box');
    const primaryIp = document.getElementById('cluster-db-node')?.value.trim() || getSelectedPrimaryPreset()?.vpsIp || '';
    const lbIp = document.getElementById('cluster-lb-node')?.value.trim() || primaryIp;
    const nodes = parseApiNodeList();

    // 1. Render Adaptive Visual Node Grid (skalabel untuk 4 hingga 20+ node)
    if (chipsContainer) {
        if (nodes.length === 0) {
            chipsContainer.style.display = 'block';
            chipsContainer.innerHTML = '<span style="font-size: 11.5px; color: #f87171;">⚠️ Belum ada IP Node yang dimasukkan.</span>';
        } else {
            const isCompact = nodes.length >= 8;
            const secCount = nodes.filter(ip => ip !== primaryIp && isValidIpv4(ip)).length;
            chipsContainer.style.display = 'grid';
            chipsContainer.style.gridTemplateColumns = `repeat(auto-fill, minmax(${isCompact ? '148px' : '175px'}, 1fr))`;
            chipsContainer.style.gap = '8px';

            const summaryBar = `
                <div style="grid-column:1/-1; display:flex; justify-content:space-between; align-items:center; flex-wrap:wrap; gap:6px; padding:5px 10px; border-radius:8px; background:rgba(255,255,255,0.035); border:1px solid rgba(255,255,255,0.08); font-size:11px;">
                    <span style="color:#e2e8f0; font-weight:700;">🖧 Topologi Target Cluster (${nodes.length} Node)</span>
                    <span style="color:#94a3b8; font-family:monospace;">👑 1 Primary • ⚡ ${secCount} Worker${isCompact ? ' • Mode Padat' : ''}</span>
                </div>
            `;

            const cardsHtml = nodes.map((ip, idx) => {
                const isPrimary = ip === primaryIp;
                const valid = isValidIpv4(ip);
                const safeIp = ip.replace(/\./g, '_');
                if (!valid) {
                    return `
                        <div style="background:rgba(239,68,68,0.16); border:1px solid #ef4444; border-radius:9px; padding:7px 9px; font-size:11px;">
                            <div style="color:#fca5a5; font-weight:700;">❌ IP Tidak Valid</div>
                            <div style="font-family:monospace; color:#fff; margin-top:2px;">${ip}</div>
                        </div>`;
                }
                const borderCol = isPrimary ? 'rgba(16,185,129,0.45)' : 'rgba(56,189,248,0.38)';
                const bgCol = isPrimary ? 'rgba(16,185,129,0.12)' : 'rgba(56,189,248,0.10)';
                const roleBadge = isPrimary
                    ? '<span style="color:#34d399; font-weight:800; font-size:9.5px;">👑 PRIMARY</span>'
                    : `<span style="color:#38bdf8; font-weight:800; font-size:9.5px;">⚡ WORKER #${idx + 1}</span>`;
                const delBtn = isPrimary
                    ? '<span style="font-size:9px; color:#34d399; opacity:0.8;">Hub</span>'
                    : `<button type="button" onclick="removeSecondaryWorkerIpUI('${ip}')" style="background:rgba(239,68,68,0.22); border:none; color:#fca5a5; border-radius:4px; padding:0 5px; cursor:pointer; font-size:10px; line-height:1.4;" title="Hapus Node ${ip}">✕</button>`;

                return `
                    <div id="cluster-node-card-${safeIp}" style="background:${bgCol}; border:1px solid ${borderCol}; border-radius:9px; padding:${isCompact ? '6px 8px' : '7px 10px'}; display:flex; flex-direction:column; gap:3px; transition:all 0.2s ease;">
                        <div style="display:flex; justify-content:space-between; align-items:center; gap:4px;">
                            ${roleBadge}
                            ${delBtn}
                        </div>
                        <div style="font-family:monospace; font-size:${isCompact ? '11.5px' : '12.5px'}; font-weight:800; color:#fff;">${ip}</div>
                        <div id="cluster-node-badge-${safeIp}" style="font-size:9.5px; color:#94a3b8; font-weight:600;">⏸️ Siap Deploy</div>
                    </div>
                `;
            }).join('');

            chipsContainer.innerHTML = summaryBar + cardsHtml;
        }
    }

    // 2. Render Smart Guardrail & Assistant Guidance
    if (!assistantBox) return;

    const invalidIps = nodes.filter(ip => !isValidIpv4(ip));
    if (invalidIps.length > 0) {
        assistantBox.style.background = 'rgba(239,68,68,0.14)';
        assistantBox.style.borderColor = 'rgba(239,68,68,0.45)';
        assistantBox.style.color = '#fecaca';
        assistantBox.innerHTML = `⛔ <strong>Guardrail Asisten:</strong> Ditemukan format alamat IP yang tidak valid (<code>${invalidIps.join(', ')}</code>). Harap perbaiki sebelum menjalankan orkestrasi.`;
        return;
    }

    if (primaryIp && !nodes.includes(primaryIp)) {
        assistantBox.style.background = 'rgba(245,158,11,0.14)';
        assistantBox.style.borderColor = 'rgba(245,158,11,0.45)';
        assistantBox.style.color = '#fde68a';
        assistantBox.innerHTML = `⚠️ <strong>Peringatan Asisten:</strong> IP Server Utama (<code>${primaryIp}</code>) tidak ada di dalam daftar API Worker. Klik <strong>"🔄 Reset ke Single-Node"</strong> lalu tambahkan IP server ke-2 agar Server Utama tetap ikut melayani API.`;
        return;
    }

    if (lbIp !== primaryIp) {
        assistantBox.style.background = 'rgba(245,158,11,0.14)';
        assistantBox.style.borderColor = 'rgba(245,158,11,0.45)';
        assistantBox.style.color = '#fde68a';
        assistantBox.innerHTML = `⚠️ <strong>Catatan Asisten (2-Tier EasyTunnel):</strong> Interface WireGuard EasyTunnel berada di Server Utama (<code>${primaryIp}</code>). Sangat disarankan agar Load Balancer Node tetap bernilai <code>${primaryIp}</code>.`;
        return;
    }

    const secondaryNodes = nodes.filter(ip => ip !== primaryIp);
    assistantBox.style.background = 'rgba(16,185,129,0.1)';
    assistantBox.style.borderColor = 'rgba(16,185,129,0.35)';
    assistantBox.style.color = '#d1fae5';

    if (secondaryNodes.length === 0) {
        assistantBox.innerHTML = `
            🤖 <strong>Analisis Asisten — Mode Single-Node Scale-Out Ready (1 Server: <code>${primaryIp}</code>):</strong><br>
            • Seluruh trafik saat ini diarahkan ke <code>127.0.0.1:3003</code> pada Server Utama.<br>
            • Untuk melakukan ekspansi (Scale-Out), ketik IP VM Linux baru di kotak atas lalu klik <strong>"➕ Tambahkan ke Daftar Cluster"</strong>.
        `;
    } else {
        assistantBox.innerHTML = `
            🤖 <strong>Analisis Asisten — Mode Multi-Node Cluster Aktif (${nodes.length} Server: 1 Primary + ${secondaryNodes.length} Secondary):</strong><br>
            • <strong>Langkah 1:</strong> Klik <strong>"🔍 1A. Tes Koneksi SSH Seluruh Node"</strong> untuk memastikan SSH Key terhubung ke seluruh ${secondaryNodes.length} worker.<br>
            • <strong>Langkah 2:</strong> Untuk VM baru atau update kode terbaru, klik <strong>"🚀 2B. Provisioning Penuh &amp; Sync Zero-Touch .env"</strong>. Untuk ubah rute Load Balancer saja dalam 3 detik, klik <strong>"⚡ 2A. Update Saklar Load Balancer Saja"</strong>.
        `;
    }
}

function toggleClusterCustomKey() {
    const choice = document.getElementById('cluster-key-choice')?.value;
    const group = document.getElementById('cluster-custom-key-group');
    if (group) {
        group.style.display = choice === 'custom' ? 'block' : 'none';
    }
}

function getClusterKeyPath() {
    const choice = document.getElementById('cluster-key-choice') ? document.getElementById('cluster-key-choice').value : 'nginxonly.pem';
    if (choice === 'custom') {
        const customPath = document.getElementById('cluster-key-path') ? document.getElementById('cluster-key-path').value.trim() : '';
        return customPath || 'nginxonly.pem';
    }
    return choice;
}

function setClusterNodeBadge(ip, state, text) {
    if (!ip) return;
    const safeIp = ip.replace(/\./g, '_');
    const badge = document.getElementById(`cluster-node-badge-${safeIp}`);
    const card = document.getElementById(`cluster-node-card-${safeIp}`);
    if (!badge) return;
    if (state === 'active') {
        badge.textContent = text || '🔄 Memproses...';
        badge.style.color = '#38bdf8';
        if (card) card.style.boxShadow = '0 0 12px rgba(56,189,248,0.28)';
    } else if (state === 'done') {
        badge.textContent = text || '✅ Selesai';
        badge.style.color = '#34d399';
        if (card) card.style.boxShadow = 'none';
    } else if (state === 'error') {
        badge.textContent = text || '❌ Gagal';
        badge.style.color = '#f87171';
        if (card) card.style.boxShadow = '0 0 12px rgba(239,68,68,0.3)';
    } else {
        badge.textContent = text || '⏸️ Siap Deploy';
        badge.style.color = '#94a3b8';
        if (card) card.style.boxShadow = 'none';
    }
}

function resetClusterNodeBadges() {
    parseApiNodeList().forEach((ip) => setClusterNodeBadge(ip, 'idle', '⏸️ Siap Deploy'));
}

// ── VISUAL 5-PHASE PROGRESS TRACKER HELPERS ─────────────────────────────────
function resetClusterPhaseTracker(switchOnly = false) {
    resetClusterNodeBadges();
    if (clusterTimerInterval) clearInterval(clusterTimerInterval);
    clusterStartTimeMs = Date.now();
    const timerEl = document.getElementById('cluster-elapsed-timer');
    if (timerEl) timerEl.textContent = '⏱️ 00:00';

    clusterTimerInterval = setInterval(() => {
        const elapsedSec = Math.floor((Date.now() - clusterStartTimeMs) / 1000);
        const mm = String(Math.floor(elapsedSec / 60)).padStart(2, '0');
        const ss = String(elapsedSec % 60).padStart(2, '0');
        if (timerEl) timerEl.textContent = `⏱️ ${mm}:${ss}`;
    }, 1000);

    setClusterProgressBar(5, switchOnly ? 'Memulai Mode Saklar Instan (Switch-Only)...' : 'Memulai Orkestrasi Multi-Node Cluster...');

    for (let i = 1; i <= 5; i++) {
        const card = document.getElementById(`cphase-card-${i}`);
        const icon = document.getElementById(`cphase-icon-${i}`);
        if (card) {
            card.style.background = 'rgba(255,255,255,0.03)';
            card.style.borderColor = 'rgba(255,255,255,0.07)';
        }
        if (icon) {
            if (switchOnly && (i === 2 || i === 3)) {
                icon.innerHTML = `<span style="color: var(--text-muted);">⏭️ FASE ${i} (Dilewati)</span>`;
            } else {
                icon.innerHTML = `⏸️ FASE ${i}`;
            }
        }
    }
}

function setClusterProgressBar(pct, stageText) {
    const bar = document.getElementById('cluster-progress-bar');
    const pctEl = document.getElementById('cluster-progress-pct');
    const stageEl = document.getElementById('cluster-progress-stage-label');
    if (bar) bar.style.width = `${Math.min(100, Math.max(0, pct))}%`;
    if (pctEl) pctEl.textContent = `${Math.min(100, Math.max(0, pct))}%`;
    if (stageEl && stageText) stageEl.textContent = stageText;
}

function markClusterPhaseState(phaseNum, state) {
    const card = document.getElementById(`cphase-card-${phaseNum}`);
    const icon = document.getElementById(`cphase-icon-${phaseNum}`);
    if (!card || !icon) return;

    if (state === 'active') {
        card.style.background = 'rgba(56,189,248,0.14)';
        card.style.borderColor = 'rgba(56,189,248,0.55)';
        icon.innerHTML = `<span style="color: #38bdf8;">🔄 FASE ${phaseNum} (Berjalan)</span>`;
    } else if (state === 'done') {
        card.style.background = 'rgba(16,185,129,0.14)';
        card.style.borderColor = 'rgba(16,185,129,0.45)';
        icon.innerHTML = `<span style="color: #34d399;">✅ FASE ${phaseNum} (Selesai)</span>`;
    } else if (state === 'error') {
        card.style.background = 'rgba(239,68,68,0.16)';
        card.style.borderColor = 'rgba(239,68,68,0.5)';
        icon.innerHTML = `<span style="color: #f87171;">❌ FASE ${phaseNum} (Gagal)</span>`;
    }
}

function stopClusterTimer() {
    if (clusterTimerInterval) {
        clearInterval(clusterTimerInterval);
        clusterTimerInterval = null;
    }
}

function promptSetupSshFromClusterUI() {
    const candidateIp = document.getElementById('cluster-add-worker-ip')?.value.trim() || prompt('Masukkan IP VM Linux Baru yang ingin didaftarkan SSH Key (nginxonly.pem):');
    if (!candidateIp) return;
    if (!isValidIpv4(candidateIp)) {
        alert(`Alamat IP "${candidateIp}" tidak valid.`);
        return;
    }
    const defaultUser = document.getElementById('cluster-vps-user')?.value.trim() || getSelectedPrimaryPreset()?.vpsUser || 'asep';
    const targetUser = prompt(`Masukkan Username SSH untuk VM ${candidateIp}:`, defaultUser);
    if (!targetUser) return;
    const sshPass = prompt(`Masukkan Password SSH untuk ${targetUser}@${candidateIp}:`, '1');
    if (sshPass === null) return;

    const termOutput = document.getElementById('cluster-terminal-output');
    const termBadge = document.getElementById('cluster-status-badge');
    termOutput.innerHTML = '';
    termBadge.textContent = `🔑 MENDAFTARKAN SSH KEY KE ${candidateIp}...`;
    termBadge.className = 'badge badge-info';
    setClusterProgressBar(25, `Mendaftarkan SSH Key ke ${targetUser}@${candidateIp}...`);

    if (clusterEventSource) clusterEventSource.close();
    const url = `/api/stream-setup-ssh?targetIp=${encodeURIComponent(candidateIp)}&targetUser=${encodeURIComponent(targetUser)}&password=${encodeURIComponent(sshPass)}`;
    clusterEventSource = new EventSource(url);

    clusterEventSource.onmessage = function (e) {
        const data = e.data;
        if (data.startsWith(': heartbeat')) return;
        const div = document.createElement('div');
        div.className = 'term-line';
        if (data.includes('[INSTALL_COMPLETE]')) {
            div.style.color = '#4ade80';
            div.textContent = `✅ SSH Key berhasil didaftarkan ke ${targetUser}@${candidateIp}!`;
            termOutput.appendChild(div);
            termBadge.textContent = '🟢 SSH KEY TERDAFTAR';
            termBadge.className = 'badge badge-success';
            setClusterProgressBar(100, `SSH Key terdaftar di ${candidateIp}`);
            clusterEventSource.close();
            return;
        }
        if (data.includes('[INSTALL_FAILED]')) {
            div.style.color = '#f87171';
            div.textContent = `❌ Pendaftaran SSH Key ke ${candidateIp} gagal.`;
            termOutput.appendChild(div);
            termBadge.textContent = '🔴 SSH SETUP GAGAL';
            termBadge.className = 'badge badge-danger';
            clusterEventSource.close();
            return;
        }
        div.textContent = data;
        termOutput.appendChild(div);
        termOutput.scrollTop = termOutput.scrollHeight;
    };
}

function runClusterDeployment(switchOnly = false) {
    const presetSelect = document.getElementById('cluster-preset-select');
    const presetId = presetSelect ? presetSelect.value : (window.activePresetId || '');
    const nodes = parseApiNodeList();
    const apiNodes = nodes.join(', ');
    const waNode = document.getElementById('cluster-wa-node').value.trim();
    const loadBalancerNode = document.getElementById('cluster-lb-node').value.trim();
    const dbNode = document.getElementById('cluster-db-node').value.trim();
    const targetUser = document.getElementById('cluster-vps-user').value.trim();
    const keyPath = getClusterKeyPath();
    const sudoPass = document.getElementById('cluster-sudo-pass').value.trim();

    if (nodes.length === 0) {
        alert('Harap masukkan minimal 1 IP untuk API Worker Nodes.');
        return;
    }
    const invalidIps = nodes.filter(ip => !isValidIpv4(ip));
    if (invalidIps.length > 0) {
        alert(`Terdapat format IP yang tidak valid: ${invalidIps.join(', ')}`);
        return;
    }

    const termOutput = document.getElementById('cluster-terminal-output');
    const termBadge = document.getElementById('cluster-status-badge');
    const deployBtn = document.getElementById('btn-run-cluster-deploy');
    const switchBtn = document.getElementById('btn-run-cluster-switch');

    termOutput.innerHTML = '';
    termBadge.textContent = switchOnly ? '⚡ MENGUPDATE SAKLAR LB...' : '🚀 MENJALANKAN DEPLOYMENT...';
    termBadge.className = 'badge badge-info';
    if (deployBtn) deployBtn.disabled = true;
    if (switchBtn) switchBtn.disabled = true;

    resetClusterPhaseTracker(switchOnly);
    let currentPhase = '1';
    let currentNodeIp = '';

    const PHASE_META = {
        '1':   { label: 'FASE 1',   color: '#38bdf8', bg: 'rgba(56, 189, 248, 0.14)', border: 'rgba(56, 189, 248, 0.45)', progress: 15, desc: 'Fase 1/5: Memeriksa SSH & Dynamic Probe Konfigurasi Primary Node...' },
        '2':   { label: 'FASE 2',   color: '#a78bfa', bg: 'rgba(167, 139, 250, 0.14)', border: 'rgba(167, 139, 250, 0.45)', progress: 30, desc: 'Fase 2/5: Membuka Akses Jaringan LAN PostgreSQL, Redis, MinIO & UFW...' },
        '2.5': { label: 'STAGING',  color: '#fbbf24', bg: 'rgba(251, 191, 36, 0.15)', border: 'rgba(251, 191, 36, 0.5)',  progress: 48, desc: 'Fase 2.5 (Staging Gate): Build & Verifikasi Kode Terisolasi Sebelum Produksi...' },
        '3':   { label: 'FASE 3',   color: '#2dd4bf', bg: 'rgba(45, 212, 191, 0.14)', border: 'rgba(45, 212, 191, 0.45)', progress: 68, desc: 'Fase 3/5: Auto-Bootstrap OS, Kernel Tuning, Sync .env & Rolling Deploy...' },
        '4':   { label: 'FASE 4',   color: '#f472b6', bg: 'rgba(244, 114, 182, 0.14)', border: 'rgba(244, 114, 182, 0.45)', progress: 85, desc: 'Fase 4/5: Merakit & Memvalidasi Dynamic Caddy Load Balancer...' },
        '5':   { label: 'FASE 5',   color: '#4ade80', bg: 'rgba(74, 222, 128, 0.14)', border: 'rgba(74, 222, 128, 0.45)', progress: 95, desc: 'Fase 5/5: Memverifikasi Endpoint /api/cluster/health Seluruh Node...' },
    };

    const NODE_PALETTE = [
        { color: '#22d3ee', bg: 'rgba(34, 211, 238, 0.14)', border: 'rgba(34, 211, 238, 0.4)' },
        { color: '#c084fc', bg: 'rgba(192, 132, 252, 0.14)', border: 'rgba(192, 132, 252, 0.4)' },
        { color: '#fb923c', bg: 'rgba(251, 146, 60, 0.14)',  border: 'rgba(251, 146, 60, 0.4)' },
        { color: '#34d399', bg: 'rgba(52, 211, 153, 0.14)',  border: 'rgba(52, 211, 153, 0.4)' },
        { color: '#f472b6', bg: 'rgba(244, 114, 182, 0.14)', border: 'rgba(244, 114, 182, 0.4)' },
        { color: '#facc15', bg: 'rgba(250, 204, 21, 0.14)',  border: 'rgba(250, 204, 21, 0.4)' },
    ];
    const nodeColorMap = new Map();
    const knownIps = Array.from(new Set([...nodes, dbNode, loadBalancerNode, waNode].filter(Boolean)));
    knownIps.forEach((ip, idx) => nodeColorMap.set(ip, NODE_PALETTE[idx % NODE_PALETTE.length]));

    function getNodeStyle(ip) {
        if (!ip) return null;
        if (!nodeColorMap.has(ip)) {
            nodeColorMap.set(ip, NODE_PALETTE[nodeColorMap.size % NODE_PALETTE.length]);
        }
        return nodeColorMap.get(ip);
    }

    function appendLog(line) {
        const div = document.createElement('div');
        div.className = 'term-line';
        div.style.display = 'flex';
        div.style.alignItems = 'flex-start';
        div.style.gap = '6px';
        div.style.padding = '2px 6px';
        div.style.marginBottom = '1px';
        div.style.borderRadius = '4px';

        let isPhaseHeader = false;
        if (line.includes('FASE 2.5:')) {
            markClusterPhaseState(1, 'done');
            markClusterPhaseState(2, 'done');
            currentPhase = '2.5';
            isPhaseHeader = true;
            setClusterProgressBar(PHASE_META['2.5'].progress, PHASE_META['2.5'].desc);
        } else if (line.includes('FASE 1:')) {
            currentPhase = '1';
            isPhaseHeader = true;
            markClusterPhaseState(1, 'active');
            setClusterProgressBar(PHASE_META['1'].progress, PHASE_META['1'].desc);
        } else if (line.includes('FASE 2:')) {
            markClusterPhaseState(1, 'done');
            currentPhase = '2';
            isPhaseHeader = true;
            markClusterPhaseState(2, 'active');
            setClusterProgressBar(PHASE_META['2'].progress, PHASE_META['2'].desc);
        } else if (line.includes('FASE 3:')) {
            markClusterPhaseState(1, 'done');
            markClusterPhaseState(2, 'done');
            currentPhase = '3';
            isPhaseHeader = true;
            markClusterPhaseState(3, 'active');
            setClusterProgressBar(PHASE_META['3'].progress, PHASE_META['3'].desc);
        } else if (line.includes('FASE 4:')) {
            markClusterPhaseState(1, 'done');
            if (!switchOnly) {
                markClusterPhaseState(2, 'done');
                markClusterPhaseState(3, 'done');
            }
            currentPhase = '4';
            isPhaseHeader = true;
            markClusterPhaseState(4, 'active');
            setClusterProgressBar(PHASE_META['4'].progress, PHASE_META['4'].desc);
        } else if (line.includes('FASE 5:')) {
            markClusterPhaseState(4, 'done');
            currentPhase = '5';
            isPhaseHeader = true;
            markClusterPhaseState(5, 'active');
            setClusterProgressBar(PHASE_META['5'].progress, PHASE_META['5'].desc);
        }

        // Deteksi IP node aktif dari baris log (mis. 10.10.10.116..119)
        const ipMatch = line.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b/);
        if (ipMatch) {
            const matchedIp = ipMatch[0];
            if (currentNodeIp && currentNodeIp !== matchedIp && (line.includes('PROVISIONING WORKER') || line.includes('FASE 3'))) {
                setClusterNodeBadge(currentNodeIp, 'done', '✅ Selesai');
            }
            currentNodeIp = matchedIp;
            if (line.includes('❌') || line.includes('GAGAL') || line.includes('TerminatingError')) {
                setClusterNodeBadge(matchedIp, 'error', '❌ Gagal');
            } else if (line.includes('✅') || line.includes('ONLINE') || line.includes('LULUS')) {
                setClusterNodeBadge(matchedIp, 'done', '✅ Aktif');
            } else {
                setClusterNodeBadge(matchedIp, 'active', `🔄 Fase ${currentPhase || '1'}`);
            }
        }

        const pMeta = PHASE_META[currentPhase] || PHASE_META['1'];
        div.style.borderLeft = `3px solid ${pMeta.color}`;
        if (isPhaseHeader) {
            div.style.background = pMeta.bg;
            div.style.marginTop = '6px';
            div.style.paddingTop = '4px';
            div.style.paddingBottom = '4px';
        }

        // Badge Fase
        const phaseBadge = document.createElement('span');
        phaseBadge.textContent = pMeta.label;
        phaseBadge.style.cssText = `flex-shrink:0;font-size:10px;font-weight:800;padding:1px 5px;border-radius:4px;background:${pMeta.bg};color:${pMeta.color};border:1px solid ${pMeta.border};letter-spacing:0.3px;margin-top:1px;`;
        div.appendChild(phaseBadge);

        // Badge Node IP jika terdeteksi
        const nodeStyle = getNodeStyle(currentNodeIp);
        if (nodeStyle) {
            const shortIp = currentNodeIp.split('.').slice(-2).join('.');
            const nodeBadge = document.createElement('span');
            nodeBadge.textContent = `NODE .${shortIp.split('.')[1]}`;
            nodeBadge.title = currentNodeIp;
            nodeBadge.style.cssText = `flex-shrink:0;font-size:10px;font-weight:700;padding:1px 5px;border-radius:4px;background:${nodeStyle.bg};color:${nodeStyle.color};border:1px solid ${nodeStyle.border};margin-top:1px;`;
            div.appendChild(nodeBadge);
        }

        // Teks Log
        const msgSpan = document.createElement('span');
        msgSpan.style.cssText = 'flex:1;min-width:0;word-break:break-word;white-space:pre-wrap;';
        if (isPhaseHeader) {
            msgSpan.style.color = pMeta.color;
            msgSpan.style.fontWeight = '700';
        } else if (line.includes('❌') || line.includes('[ERROR]') || line.includes('FAILED') || line.includes('gagal')) {
            msgSpan.style.color = '#f87171';
            msgSpan.style.fontWeight = '600';
        } else if (line.includes('⚠️') || line.includes('[WARN]')) {
            msgSpan.style.color = '#fbbf24';
        } else if (line.includes('✅') || line.includes('SUKSES')) {
            msgSpan.style.color = '#4ade80';
            msgSpan.style.fontWeight = '600';
        } else if (line.includes('===')) {
            msgSpan.style.color = '#facc15';
            msgSpan.style.fontWeight = '700';
        } else {
            msgSpan.style.color = '#e2e8f0';
        }
        msgSpan.textContent = line;
        div.appendChild(msgSpan);

        termOutput.appendChild(div);
        termOutput.scrollTop = termOutput.scrollHeight;
    }

    if (clusterEventSource) {
        clusterEventSource.close();
    }
    persistClusterNodesToPreset();

    const queryUrl = `/api/stream-cluster-install?presetId=${encodeURIComponent(presetId)}&apiNodes=${encodeURIComponent(apiNodes)}&waNode=${encodeURIComponent(waNode)}&loadBalancerNode=${encodeURIComponent(loadBalancerNode)}&dbNode=${encodeURIComponent(dbNode)}&targetUser=${encodeURIComponent(targetUser)}&keyPath=${encodeURIComponent(keyPath)}&sudoPass=${encodeURIComponent(sudoPass)}&switchOnly=${switchOnly ? 'true' : 'false'}`;

    clusterEventSource = new EventSource(queryUrl);

    clusterEventSource.onmessage = function (e) {
        const data = e.data;
        if (data.startsWith(': heartbeat')) return;

        if (data.includes('[INSTALL_COMPLETE]')) {
            stopClusterTimer();
            markClusterPhaseState(1, 'done');
            if (!switchOnly) {
                markClusterPhaseState(2, 'done');
                markClusterPhaseState(3, 'done');
            }
            markClusterPhaseState(4, 'done');
            markClusterPhaseState(5, 'done');
            parseApiNodeList().forEach((ip) => setClusterNodeBadge(ip, 'done', '✅ Aktif'));
            setClusterProgressBar(100, '✅ Selesai! Seluruh Node Cluster Aktif & Terverifikasi.');
            appendLog('✨ Orkestrasi Multi-Node Cluster Selesai Sukses!');
            termBadge.textContent = '🟢 CLUSTER READY';
            termBadge.className = 'badge badge-success';
            if (deployBtn) deployBtn.disabled = false;
            if (switchBtn) switchBtn.disabled = false;
            clusterEventSource.close();
            return;
        }

        if (data.includes('[INSTALL_FAILED]')) {
            stopClusterTimer();
            markClusterPhaseState(currentPhase, 'error');
            setClusterProgressBar(100, `❌ Orkestrasi terhenti pada Fase ${currentPhase}. Periksa log terminal di bawah.`);
            appendLog('❌ Orkestrasi Cluster Gagal. Silakan periksa log di atas.');
            termBadge.textContent = '🔴 GAGAL';
            termBadge.className = 'badge badge-danger';
            if (deployBtn) deployBtn.disabled = false;
            if (switchBtn) switchBtn.disabled = false;
            clusterEventSource.close();
            return;
        }

        appendLog(data);
    };

    clusterEventSource.onerror = function () {
        stopClusterTimer();
        appendLog('⚠️ Terputus dari server streamer log.');
        if (deployBtn) deployBtn.disabled = false;
        if (switchBtn) switchBtn.disabled = false;
        clusterEventSource.close();
    };
}

function runOtaMobileRelease() {
    const notes = 'Pembaruan stabilitas, CBT, Denah & Safe-Area Mobile';

    const termOutput = document.getElementById('cluster-terminal-output');
    const termBadge = document.getElementById('cluster-status-badge');
    const otaBtn = document.getElementById('btn-run-ota-release');
    const deployBtn = document.getElementById('btn-run-cluster-deploy');
    const switchBtn = document.getElementById('btn-run-cluster-switch');

    if (termOutput) termOutput.innerHTML = '';
    if (termBadge) {
        termBadge.textContent = '📱 MERILIS OTA MOBILE...';
        termBadge.className = 'badge badge-info';
    }
    if (otaBtn) otaBtn.disabled = true;
    if (deployBtn) deployBtn.disabled = true;
    if (switchBtn) switchBtn.disabled = true;

    setClusterProgressBar(20, 'OTA Mobile: Membangun bundle frontend & mengunggah ke ota.absenta.id...');

    if (clusterEventSource) clusterEventSource.close();
    const url = `/api/stream-ota-release?notes=${encodeURIComponent(notes.trim() || 'Pembaruan rutin fitur dan stabilitas Absenta')}`;
    clusterEventSource = new EventSource(url);

    function appendOtaLine(line, color = '#e2e8f0', bold = false) {
        if (!termOutput) return;
        const div = document.createElement('div');
        div.className = 'term-line';
        div.style.cssText = `padding:2px 6px;border-left:3px solid #a78bfa;color:${color};${bold ? 'font-weight:700;' : ''}`;
        div.textContent = line;
        termOutput.appendChild(div);
        termOutput.scrollTop = termOutput.scrollHeight;
    }

    clusterEventSource.onmessage = function (e) {
        const data = e.data;
        if (data.startsWith(': heartbeat')) return;

        if (data.includes('[OTA_COMPLETE]')) {
            setClusterProgressBar(100, '✅ Rilis OTA Mobile sukses dipublikasikan ke ota.absenta.id!');
            appendOtaLine(data, '#4ade80', true);
            if (termBadge) {
                termBadge.textContent = '🟢 OTA RILIS SUKSES';
                termBadge.className = 'badge badge-success';
            }
            if (otaBtn) otaBtn.disabled = false;
            if (deployBtn) deployBtn.disabled = false;
            if (switchBtn) switchBtn.disabled = false;
            clusterEventSource.close();
            return;
        }

        if (data.includes('[OTA_FAILED]')) {
            setClusterProgressBar(100, '❌ Rilis OTA Mobile gagal. Periksa log terminal di bawah.');
            appendOtaLine(data, '#f87171', true);
            if (termBadge) {
                termBadge.textContent = '🔴 OTA GAGAL';
                termBadge.className = 'badge badge-danger';
            }
            if (otaBtn) otaBtn.disabled = false;
            if (deployBtn) deployBtn.disabled = false;
            if (switchBtn) switchBtn.disabled = false;
            clusterEventSource.close();
            return;
        }

        if (data.includes('[ERROR]') || data.includes('❌')) {
            appendOtaLine(data, '#f87171');
        } else if (data.includes('✅') || data.includes('SUKSES')) {
            appendOtaLine(data, '#4ade80', true);
        } else if (data.includes('===')) {
            appendOtaLine(data, '#facc15', true);
        } else {
            appendOtaLine(data);
        }
    };

    clusterEventSource.onerror = function () {
        if (otaBtn) otaBtn.disabled = false;
        if (deployBtn) deployBtn.disabled = false;
        if (switchBtn) switchBtn.disabled = false;
        if (clusterEventSource) clusterEventSource.close();
    };
}

async function testClusterConnectivity() {
    const presetSelect = document.getElementById('cluster-preset-select');
    const presetId = presetSelect ? presetSelect.value : (window.activePresetId || '');
    const apiNodes = parseApiNodeList().join(', ');
    const waNode = document.getElementById('cluster-wa-node').value.trim();
    const loadBalancerNode = document.getElementById('cluster-lb-node').value.trim();
    const dbNode = document.getElementById('cluster-db-node').value.trim();
    const targetUser = document.getElementById('cluster-vps-user').value.trim();
    const keyPath = getClusterKeyPath();

    const testBtn = document.getElementById('btn-test-cluster-nodes');
    const termOutput = document.getElementById('cluster-terminal-output');

    if (testBtn) testBtn.disabled = true;
    termOutput.innerHTML = '';
    setClusterProgressBar(35, 'Memeriksa konektivitas SSH ke seluruh Node Cluster...');

    const divHeader = document.createElement('div');
    divHeader.className = 'term-line';
    divHeader.style.color = '#38bdf8';
    divHeader.style.fontWeight = 'bold';
    divHeader.textContent = '🔍 MEMERIKSA KONEKTIVITAS SELURUH NODE CLUSTER VIA SSH...';
    termOutput.appendChild(divHeader);

    try {
        const res = await fetch('/api/test-cluster-nodes', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ presetId, apiNodes, waNode, loadBalancerNode, dbNode, targetUser, keyPath })
        });
        const rawText = await res.text();
        let data;
        try {
            data = JSON.parse(rawText);
        } catch (_) {
            throw new Error(`Respon server bukan JSON: ${rawText.substring(0, 120)}`);
        }
        if (data.success && data.nodes) {
            let allOnline = true;
            data.nodes.forEach(node => {
                if (node.status !== 'online') allOnline = false;
                const div = document.createElement('div');
                div.className = 'term-line';
                div.style.color = node.status === 'online' ? '#4ade80' : '#f87171';
                div.textContent = `[${node.role}] (${node.ip}) ──► ${node.message}`;
                termOutput.appendChild(div);
            });
            setClusterProgressBar(100, allOnline ? '✅ Seluruh Node Terhubung via SSH!' : '⚠️ Ada Node yang belum terhubung via SSH (Klik tombol 🔑 Daftarkan SSH Key).');
        } else {
            const div = document.createElement('div');
            div.className = 'term-line';
            div.style.color = '#f87171';
            div.textContent = '❌ Gagal: ' + (data.message || 'Respons tidak valid dari server');
            termOutput.appendChild(div);
            setClusterProgressBar(0, 'Gagal memeriksa koneksi SSH');
        }
    } catch (err) {
        const div = document.createElement('div');
        div.className = 'term-line';
        div.style.color = '#f87171';
        div.textContent = '❌ Gagal melakukan tes koneksi: ' + err.message;
        termOutput.appendChild(div);
        setClusterProgressBar(0, 'Gagal melakukan tes koneksi');
    } finally {
        if (testBtn) testBtn.disabled = false;
        termOutput.scrollTop = termOutput.scrollHeight;
    }
}

let isLbTestRunning = false;
let lbTestAbortFlag = false;

async function testClusterLoadBalancer() {
    const lbBtn = document.getElementById('btn-test-cluster-lb');

    // Jika sedang berjalan, klik tombol yang sama berfungsi untuk STOP
    if (isLbTestRunning) {
        lbTestAbortFlag = true;
        return;
    }

    const presetSelect = document.getElementById('cluster-preset-select');
    const presetId = presetSelect ? presetSelect.value : (window.activePresetId || '');
    const loadBalancerNode = document.getElementById('cluster-lb-node')?.value.trim() || document.getElementById('cluster-db-node')?.value.trim() || '';
    const termOutput = document.getElementById('cluster-terminal-output');
    const termBadge = document.getElementById('cluster-status-badge');

    const countInput = prompt('Masukkan jumlah request uji Load Balancer (Contoh: 200 untuk simulasi live shutdown Secondary, atau 8 untuk tes cepat):', '200');
    if (countInput === null) return;
    const totalRequests = Math.min(2000, Math.max(1, parseInt(countInput, 10) || 200));
    const delayMs = totalRequests > 20 ? 450 : 120;

    isLbTestRunning = true;
    lbTestAbortFlag = false;
    if (lbBtn) {
        lbBtn.innerHTML = '⏹️ Hentikan Uji LB (Sedang Jalan...)';
        lbBtn.style.borderColor = 'rgba(248,113,113,0.7)';
        lbBtn.style.color = '#f87171';
    }

    termOutput.innerHTML = '';
    if (termBadge) {
        termBadge.textContent = `⚖️ LIVE LB TEST (0/${totalRequests})`;
        termBadge.className = 'badge badge-info';
    }

    const addLine = (text, color = '#e2e8f0', bold = false) => {
        const div = document.createElement('div');
        div.className = 'term-line';
        div.style.color = color;
        if (bold) div.style.fontWeight = 'bold';
        div.textContent = text;
        termOutput.appendChild(div);
        termOutput.scrollTop = termOutput.scrollHeight;
        return div;
    };

    addLine(`⚖️ SIMULASI LIVE CADDY LOAD BALANCER (${totalRequests} Request @ interval ${delayMs}ms -> http://${loadBalancerNode}/api/cluster/health)`, '#38bdf8', true);
    addLine('💡 Silakan matikan / nyalakan VM Secondary di tengah pengujian untuk melihat efek Auto-Failover secara realtime!', '#facc15');
    addLine('--------------------------------------------------------------------------', '#64748b');

    const distribution = {};
    const nodeClockMap = {};
    let successCount = 0;
    let completedCount = 0;

    try {
        while (completedCount < totalRequests) {
            if (lbTestAbortFlag) {
                addLine(`⏹️ Pengujian dihentikan manual oleh pengguna pada request ke-${completedCount}.`, '#fbbf24', true);
                break;
            }

            const res = await fetch('/api/test-load-balancer', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ presetId, loadBalancerNode, count: 1 })
            });
            const data = await res.json();
            if (!data.success) {
                throw new Error(data.message || 'Gagal menguji Load Balancer');
            }

            const batchResults = Array.isArray(data.results) && data.results.length > 0
                ? data.results
                : [{ ok: false, httpCode: 0, latencyMs: 0 }];

            for (const r of batchResults) {
                if (completedCount >= totalRequests || lbTestAbortFlag) break;
                completedCount++;
                if (r.ok) {
                    successCount++;
                    distribution[r.nodeId] = (distribution[r.nodeId] || 0) + 1;
                    if (!nodeClockMap[r.nodeId]) {
                        nodeClockMap[r.nodeId] = { offsets: [], tz: r.timezone || null };
                    }
                    if (typeof r.clockOffsetMs === 'number' && !Number.isNaN(r.clockOffsetMs)) {
                        nodeClockMap[r.nodeId].offsets.push(r.clockOffsetMs);
                    }
                    if (r.timezone) {
                        nodeClockMap[r.nodeId].tz = r.timezone;
                    }
                    const isPrimary = r.role === 'PRIMARY';
                    const col = isPrimary ? '#4ade80' : '#38bdf8';
                    const roleTag = isPrimary ? '👑 PRIMARY  ' : '⚡ SECONDARY';
                    const tzTag = r.timezone ? ` | TZ: ${r.timezone}` : '';
                    addLine(`Req #${String(completedCount).padStart(3, '0')}/${totalRequests} ──► [${roleTag}] ${r.workerNode} (nodeId: ${r.nodeId} | DB: ${r.db}${tzTag} | ${r.latencyMs} ms)`, col);
                } else {
                    addLine(`Req #${String(completedCount).padStart(3, '0')}/${totalRequests} ──► ❌ GAGAL (${r.error || 'HTTP ' + r.httpCode}) [${r.latencyMs} ms]`, '#f87171');
                }
            }

            const distEntries = Object.entries(distribution);
            const distSummary = distEntries.map(([node, cnt]) => {
                const pct = Math.round((cnt / completedCount) * 100);
                return `${node}: ${cnt}/${completedCount} (${pct}%)`;
            }).join(' | ');

            const pctProgress = Math.round((completedCount / totalRequests) * 100);
            setClusterProgressBar(pctProgress, `Live [${completedCount}/${totalRequests}] ── ${distSummary}`);
            if (termBadge) {
                termBadge.textContent = `⚖️ LIVE LB (${completedCount}/${totalRequests})`;
            }

            if (completedCount < totalRequests && !lbTestAbortFlag) {
                await new Promise(resolve => setTimeout(resolve, delayMs));
            }
        }

        addLine('--------------------------------------------------------------------------', '#64748b');
        const distEntries = Object.entries(distribution);
        const distSummary = distEntries.map(([node, cnt]) => {
            const pct = completedCount > 0 ? Math.round((cnt / completedCount) * 100) : 0;
            return `${node}: ${cnt}/${completedCount} req (${pct}%)`;
        }).join('  |  ');

        addLine(`📊 RINGKASAN AKHIR (${successCount}/${completedCount} Sukses): ${distSummary || 'Tidak ada node merespons'}`, '#facc15', true);

        const clockEntries = Object.entries(nodeClockMap);
        const avgOffsets = clockEntries
            .map(([, info]) => info.offsets.length > 0 ? Math.round(info.offsets.reduce((a, b) => a + b, 0) / info.offsets.length) : null)
            .filter(v => v !== null);
        const maxSkewMs = avgOffsets.length >= 2 ? Math.max(...avgOffsets) - Math.min(...avgOffsets) : 0;
        const tzList = Array.from(new Set(clockEntries.map(([, info]) => info.tz).filter(Boolean)));
        if (tzList.length > 1 || maxSkewMs > 1000) {
            addLine(`⚠️ CLOCK SKEW TERDETEKSI: Selisih jam antar-node ${maxSkewMs} ms | TZ terdeteksi: [${tzList.join(', ') || 'N/A'}]! Jalankan ulang Deploy Cluster / Tuning NTP.`, '#f87171', true);
        } else if (clockEntries.length > 0) {
            addLine(`🕒 Sinkronisasi Jam Cluster OK (Δ Max Skew antar-node: ${maxSkewMs} ms | TZ: ${tzList[0] || 'N/A'})`, '#4ade80', true);
        }

        setClusterProgressBar(100, `✅ Selesai (${successCount}/${completedCount} Sukses) ── ${distSummary}`);
        if (termBadge) {
            termBadge.textContent = distEntries.length > 1 ? `🟢 LB ${distEntries.length} NODE AKTIF` : '🟢 LB FAILOVER OK';
            termBadge.className = 'badge badge-success';
        }
    } catch (err) {
        addLine(`❌ Error Uji Load Balancer: ${err.message}`, '#f87171', true);
        setClusterProgressBar(0, 'Gagal menguji Load Balancer');
        if (termBadge) {
            termBadge.textContent = '🔴 LB TEST GAGAL';
            termBadge.className = 'badge badge-danger';
        }
    } finally {
        isLbTestRunning = false;
        lbTestAbortFlag = false;
        if (lbBtn) {
            lbBtn.innerHTML = '⚖️ 1B. Uji Distribusi Load Balancer';
            lbBtn.style.borderColor = 'rgba(56,189,248,0.5)';
            lbBtn.style.color = '#38bdf8';
        }
    }
}

// ── VIRTUAL CBT CLUSTER STRESS TEST & CAPACITY SIMULATOR ────────────────────
let activeCbtStressEs = null;

function applyCbtStressPreset(vus, scenario, thinkSec, durationSec) {
    const vusEl = document.getElementById('cbt-stress-vus');
    const scenEl = document.getElementById('cbt-stress-scenario');
    const thinkEl = document.getElementById('cbt-stress-think');
    const durEl = document.getElementById('cbt-stress-duration');
    if (vusEl) vusEl.value = vus;
    if (scenEl) scenEl.value = scenario;
    if (thinkEl) thinkEl.value = thinkSec;
    if (durEl) durEl.value = durationSec;

    const verdictEl = document.getElementById('stress-verdict-banner');
    if (verdictEl) {
        verdictEl.style.color = '#fbbf24';
        verdictEl.innerHTML = `🎯 Preset diterapkan: <strong>${vus} Siswa Serentak</strong> (${scenario} | jeda ${thinkSec}s | durasi ${durationSec}s). Klik <strong>"🔥 Mulai Simulasi Stress Test CBT"</strong>!`;
    }
}

function updateStressTelemetryCards(data) {
    const rpsEl = document.getElementById('stress-metric-rps');
    const totalEl = document.getElementById('stress-metric-total');
    const avgEl = document.getElementById('stress-metric-avg');
    const p50El = document.getElementById('stress-metric-p50');
    const p95El = document.getElementById('stress-metric-p95');
    const p99El = document.getElementById('stress-metric-p99');
    const succEl = document.getElementById('stress-metric-success');
    const errEl = document.getElementById('stress-metric-errors');
    const distBox = document.getElementById('stress-node-distribution-box');

    const rps = data.currentRps !== undefined ? data.currentRps : (data.avgRps || 0);
    const lat = data.overallLatency || { avg: 0, p50: 0, p95: 0, p99: 0, max: 0 };
    const totalReq = data.totalRequests || 0;
    const totalSucc = data.totalSuccess || 0;
    const totalErr = data.totalErrors || 0;
    const succPct = totalReq > 0 ? ((totalSucc / totalReq) * 100).toFixed(1) : '100.0';

    if (rpsEl) rpsEl.textContent = `${rps} req/s`;
    if (totalEl) totalEl.textContent = `Total: ${totalReq.toLocaleString('id-ID')} req (${data.elapsedSec || data.totalElapsedSec || 0}s)`;
    if (avgEl) avgEl.textContent = `${lat.avg} ms`;
    if (p50El) p50El.textContent = `p50 (Median): ${lat.p50} ms`;
    if (p95El) {
        p95El.textContent = `${lat.p95} ms`;
        p95El.style.color = lat.p95 <= 250 ? '#34d399' : (lat.p95 <= 750 ? '#fbbf24' : '#f87171');
    }
    if (p99El) p99El.textContent = `p99: ${lat.p99} ms | Max: ${lat.max} ms`;
    if (succEl) {
        succEl.textContent = `${succPct}%`;
        succEl.style.color = totalErr === 0 ? '#4ade80' : (parseFloat(succPct) >= 99 ? '#fbbf24' : '#f87171');
    }
    if (errEl) errEl.textContent = `Sukses: ${totalSucc.toLocaleString('id-ID')} | Gagal: ${totalErr}`;

    if (distBox && data.nodeHits) {
        const nodeEntries = Object.entries(data.nodeHits).sort((a, b) => b[1] - a[1]);
        const workerCount = data.workerHits ? Object.keys(data.workerHits).length : 0;
        if (nodeEntries.length > 0) {
            const badges = nodeEntries.map(([node, hits]) => {
                const pct = totalReq > 0 ? Math.round((hits / totalReq) * 100) : 0;
                const isPrimary = node.endsWith('-1') || node.endsWith('-116');
                const col = isPrimary ? '#34d399' : '#38bdf8';
                return `<span style="background: rgba(255,255,255,0.06); border: 1px solid ${col}; color: ${col}; padding: 3px 9px; border-radius: 6px; font-family: 'Fira Code', monospace; font-size: 11.5px; font-weight: 700;">${node}: ${hits.toLocaleString('id-ID')} req (${pct}%)</span>`;
            }).join(' ');
            distBox.innerHTML = `⚖️ <strong>Distribusi Beban (${nodeEntries.length} Node / ${workerCount} PM2 Worker Aktif):</strong> <div style="display: inline-flex; flex-wrap: wrap; gap: 6px; margin-left: 6px;">${badges}</div>`;
        }
    }
}

function stopCbtStressTestUI() {
    fetch('/api/stop-cbt-stress', { method: 'POST' }).catch(() => {});
    if (activeCbtStressEs) {
        activeCbtStressEs.close();
        activeCbtStressEs = null;
    }
    const startBtn = document.getElementById('btn-start-cbt-stress');
    const stopBtn = document.getElementById('btn-stop-cbt-stress');
    const badge = document.getElementById('cbt-stress-badge');
    if (startBtn) startBtn.disabled = false;
    if (stopBtn) stopBtn.style.display = 'none';
    if (badge) {
        badge.textContent = 'Dihentikan';
        badge.className = 'badge badge-warning';
    }
}

function startCbtStressTestUI() {
    if (activeCbtStressEs) {
        activeCbtStressEs.close();
        activeCbtStressEs = null;
    }

    const presetSelect = document.getElementById('cluster-preset-select');
    const presetId = presetSelect ? presetSelect.value : (window.activePresetId || '');
    const lbIp = document.getElementById('cluster-lb-node')?.value.trim() || document.getElementById('cluster-db-node')?.value.trim() || '';
    const vus = parseInt(document.getElementById('cbt-stress-vus')?.value || '1400', 10);
    const scenario = document.getElementById('cbt-stress-scenario')?.value || 'cbt_mixed';
    const thinkTimeSec = parseFloat(document.getElementById('cbt-stress-think')?.value || '8');
    const durationSec = parseInt(document.getElementById('cbt-stress-duration')?.value || '30', 10);

    const startBtn = document.getElementById('btn-start-cbt-stress');
    const stopBtn = document.getElementById('btn-stop-cbt-stress');
    const badge = document.getElementById('cbt-stress-badge');
    const verdictEl = document.getElementById('stress-verdict-banner');
    const termOutput = document.getElementById('cluster-terminal-output');

    if (startBtn) startBtn.disabled = true;
    if (stopBtn) stopBtn.style.display = 'inline-flex';
    if (badge) {
        badge.textContent = `🔥 RUNNING (${vus} SISWA)`;
        badge.className = 'badge badge-warning';
    }
    if (verdictEl) {
        verdictEl.style.color = '#38bdf8';
        verdictEl.innerHTML = `⏳ Sedang menguji <strong>${vus} Virtual Siswa Serentak</strong> ke Cluster Load Balancer <code>${lbIp}</code>...`;
    }
    if (termOutput) termOutput.innerHTML = '';

    const addTermLine = (msg, color = '#e2e8f0', bold = false) => {
        if (!termOutput) return;
        const div = document.createElement('div');
        div.className = 'term-line';
        div.style.color = color;
        if (bold) div.style.fontWeight = 'bold';
        div.textContent = msg;
        termOutput.appendChild(div);
        termOutput.scrollTop = termOutput.scrollHeight;
    };

    const qs = new URLSearchParams({
        presetId,
        lbIp,
        vus: String(vus),
        scenario,
        thinkTimeSec: String(thinkTimeSec),
        durationSec: String(durationSec)
    });

    const es = new EventSource(`/api/stream-cbt-stress?${qs.toString()}`);
    activeCbtStressEs = es;

    es.onmessage = (e) => {
        let payload = null;
        try {
            payload = JSON.parse(e.data);
        } catch (err) {
            return;
        }

        if (payload.type === 'log') {
            const col = payload.level === 'success' ? '#4ade80' : (payload.level === 'warn' ? '#fbbf24' : '#38bdf8');
            addTermLine(payload.message, col, payload.level === 'success');
        } else if (payload.type === 'tick') {
            updateStressTelemetryCards(payload);
            setClusterProgressBar(
                payload.progressPct,
                `🔥 Stress Test [${payload.elapsedSec}/${payload.durationSec}s] — ${payload.vus} Siswa | ${payload.currentRps} RPS | Avg: ${payload.overallLatency.avg}ms | p95: ${payload.overallLatency.p95}ms`
            );
            const nodeSummary = Object.entries(payload.nodeHits || {}).map(([n, c]) => `${n}:${c}`).join(' | ');
            addTermLine(
                `[${String(payload.elapsedSec).padStart(2, '0')}s/${payload.durationSec}s] VUs: ${payload.vus} | InFlight: ${payload.activeInFlight} | Speed: ${payload.currentRps} req/s | Avg: ${payload.tickLatency.avg}ms (p95: ${payload.tickLatency.p95}ms) | Total: ${payload.totalRequests} (${payload.errorRatePct}% err) [${nodeSummary}]`,
                payload.totalErrors > 0 ? '#fbbf24' : '#a7f3d0'
            );
        } else if (payload.type === 'done') {
            updateStressTelemetryCards(payload);
            setClusterProgressBar(100, `✅ Stress Test Selesai — ${payload.verdict}`);

            const vCol = payload.verdictLevel === 'success' ? '#4ade80' : (payload.verdictLevel === 'warn' ? '#fbbf24' : '#f87171');
            if (verdictEl) {
                verdictEl.style.color = vCol;
                verdictEl.innerHTML = `🏆 <strong>HASIL AKHIR (${payload.vus} Siswa): ${payload.verdict}</strong> — Avg RPS: ${payload.avgRps} req/s | Avg Latency: ${payload.overallLatency.avg}ms | p95: ${payload.overallLatency.p95}ms | Error: ${payload.errorRatePct}%`;
            }
            if (badge) {
                badge.textContent = payload.verdictLevel === 'success' ? '🟢 LULUS PRIMA' : '🟡 SELESAI';
                badge.className = payload.verdictLevel === 'success' ? 'badge badge-success' : 'badge badge-warning';
            }

            addTermLine('==========================================================================', '#64748b');
            addTermLine(`🏆 VERDICT (${payload.vus} SISWA): ${payload.verdict}`, vCol, true);
            addTermLine(`📊 Total Request: ${payload.totalRequests} (${payload.totalSuccess} Sukses / ${payload.totalErrors} Gagal) | Throughput Rata-Rata: ${payload.avgRps} req/detik`, '#facc15', true);
            addTermLine(`⚡ Latensi: Rata-Rata=${payload.overallLatency.avg}ms | Median(p50)=${payload.overallLatency.p50}ms | p95=${payload.overallLatency.p95}ms | p99=${payload.overallLatency.p99}ms | Max=${payload.overallLatency.max}ms`, '#38bdf8', true);

            const workerEntries = Object.entries(payload.workerHits || {}).sort((a, b) => a[0].localeCompare(b[0]));
            if (workerEntries.length > 0) {
                addTermLine(`⚖️ Distribusi ke ${workerEntries.length} PM2 Worker: ${workerEntries.map(([w, c]) => `${w}=${c}`).join(', ')}`, '#cbd5e1');
            }

            es.close();
            activeCbtStressEs = null;
            if (startBtn) startBtn.disabled = false;
            if (stopBtn) stopBtn.style.display = 'none';
        } else if (payload.type === 'error') {
            addTermLine(`❌ Error Stress Test: ${payload.message}`, '#f87171', true);
            if (verdictEl) {
                verdictEl.style.color = '#f87171';
                verdictEl.textContent = `❌ Gagal: ${payload.message}`;
            }
            es.close();
            activeCbtStressEs = null;
            if (startBtn) startBtn.disabled = false;
            if (stopBtn) stopBtn.style.display = 'none';
        }
    };

    es.onerror = () => {
        es.close();
        activeCbtStressEs = null;
        if (startBtn) startBtn.disabled = false;
        if (stopBtn) stopBtn.style.display = 'none';
    };
}

document.addEventListener('DOMContentLoaded', () => {
    initClusterPresetBindings();
});
