function populateHealthPresetDropdown(callback) {
    const select = document.getElementById('health-target-preset');
    if (!select) {
        if (typeof callback === 'function') callback();
        return;
    }

    if (typeof window.populatePresetDropdown === 'function') {
        window.populatePresetDropdown(select, { includeLocal: false });
        if (window.activePresetId && select.querySelector(`option[value="${window.activePresetId}"]`)) {
            select.value = window.activePresetId;
        }
        if (typeof callback === 'function') callback();
    } else {
        fetch('/api/presets')
        .then(res => res.json())
        .then(res => {
            if (res.success && Array.isArray(res.data)) {
                let html = '';
                res.data.forEach(p => {
                    const pName = p.name || ('Server ' + p.vpsIp);
                    const projLabel = p.project === 'licensing' ? '[Server Lisensi]' : (p.project === 'rfid-agent' ? '[RFID Agent]' : (p.project === 'undangan' ? '[Undangan Digital]' : (p.project === 'rekber' ? '[Rekber]' : '[Project Absenta]')));
                    html += `<option value="${p.id}">🌐 ${pName} (${p.vpsIp}) ${projLabel}</option>`;
                });
                select.innerHTML = html;
                if (window.activePresetId && select.querySelector(`option[value="${window.activePresetId}"]`)) {
                    select.value = window.activePresetId;
                }
            }
            if (typeof callback === 'function') callback();
        })
        .catch(() => {
            if (typeof callback === 'function') callback();
        });
    }
}

let healthAutoRefreshInterval = null;
let isHealthRefreshing = false;
let isHealthAutoRefreshEnabled = true;
let isHealthRecording = false;
let healthRecordedRows = [];
const MAX_HEALTH_RECORD_ROWS = 5000;

let lastHealthPresetId = '';
let selectedClusterNodeIp = '';
let cachedPrimaryLbUpstreams = '';
let cachedPrimaryIp = '';
let clusterNodeSummaries = {};
let clusterDetailMode = localStorage.getItem('health_cluster_detail_mode') !== '0';

function buildServerHealthUrl(presetId, nodeIp) {
    let url = '/api/server-health?id=' + encodeURIComponent(presetId);
    if (nodeIp) {
        url += '&nodeIp=' + encodeURIComponent(nodeIp);
    }
    return url;
}

function parseLbUpstreamNodes(lbStr, primaryIp) {
    if (!lbStr || typeof lbStr !== 'string') return [];
    const tokens = lbStr.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
    const seen = new Set();
    const nodes = [];
    tokens.forEach(tok => {
        const host = tok.replace(/:\d+$/, '');
        const isLocalTok = host === '127.0.0.1' || host === 'localhost' || host === primaryIp;
        const ip = isLocalTok ? (primaryIp || '127.0.0.1') : host;
        if (!ip || seen.has(ip)) return;
        seen.add(ip);
        nodes.push({
            ip,
            upstream: tok,
            role: isLocalTok ? 'primary' : 'secondary'
        });
    });
    return nodes;
}

function updateClusterSummaryFromResponse(res) {
    if (!res || !res.server_ip) return;
    const workers = res.pm2_workers || [];
    const onlineWorkers = workers.filter(w => w.status === 'online').length;
    const ram = res.ram || {};
    const cpu = res.cpu || {};
    const ramPct = ram.total_mb > 0 ? Math.round((ram.used_mb / ram.total_mb) * 100) : 0;
    const cpuPct = Math.min(100, Math.max(0, cpu.usage_pct || 0));
    const cluster = res.cluster || {};
    const bhc = String(res.backend_http_code || '000');
    const isOnline = res.success && (workers.length > 0 ? onlineWorkers > 0 : bhc !== '000');

    clusterNodeSummaries[res.server_ip] = {
        loading: false,
        ok: isOnline,
        role: cluster.role || 'primary',
        nodeId: cluster.node_id || res.server_ip,
        cpuPct,
        ramPct,
        ramUsed: ram.used_mb || 0,
        ramTotal: ram.total_mb || 0,
        workersOnline: onlineWorkers,
        workersTotal: workers.length,
        fullRes: res
    };
}

function renderClusterNodesStripInner(nodes, activeIp) {
    return nodes.map(node => {
        const isActive = node.ip === activeIp;
        const isPrimary = node.role === 'primary';
        const s = clusterNodeSummaries[node.ip] || { loading: true };
        const borderCol = isActive ? (isPrimary ? '#34d399' : '#38bdf8') : 'rgba(255,255,255,0.08)';
        const bgCol = isActive ? (isPrimary ? 'rgba(16,185,129,0.10)' : 'rgba(56,189,248,0.10)') : 'rgba(15,23,42,0.55)';
        const roleTag = isPrimary
            ? '<span style="font-size:9.5px; font-weight:700; color:#34d399; background:rgba(16,185,129,0.16); padding:2px 6px; border-radius:4px;">👑 PRIMARY LB</span>'
            : '<span style="font-size:9.5px; font-weight:700; color:#38bdf8; background:rgba(56,189,248,0.16); padding:2px 6px; border-radius:4px;">⚡ SECONDARY</span>';

        let statusHtml = '<span style="font-size:10px; color:#94a3b8;">⏳ Memindai...</span>';
        let metricsHtml = '<div style="font-size:10px; color:var(--text-muted); margin-top:6px;">Menunggu telemetri node...</div>';
        if (!s.loading) {
            statusHtml = s.ok
                ? '<span style="font-size:10px; font-weight:700; color:#34d399;">● ONLINE</span>'
                : '<span style="font-size:10px; font-weight:700; color:#f87171;">🔴 OFFLINE</span>';
            const cpuCol = s.cpuPct > 85 ? '#f87171' : s.cpuPct > 65 ? '#fbbf24' : '#34d399';
            const ramCol = s.ramPct > 85 ? '#f87171' : s.ramPct > 70 ? '#fbbf24' : '#60a5fa';
            metricsHtml = `
                <div style="display:flex; justify-content:space-between; gap:8px; margin-top:6px; font-size:10.5px; font-family:monospace;">
                    <span>CPU: <b style="color:${cpuCol};">${s.cpuPct}%</b></span>
                    <span>RAM: <b style="color:${ramCol};">${s.ramPct}%</b></span>
                    <span>PM2: <b style="color:#fff;">${s.workersOnline}/${s.workersTotal}</b></span>
                </div>
            `;
        }

        return `
            <div onclick="selectClusterNode('${node.ip}')"
                 style="cursor:pointer; padding:10px 12px; border-radius:10px; border:1.5px solid ${borderCol}; background:${bgCol}; transition:all 0.15s ease;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:6px; margin-bottom:4px;">
                    ${roleTag}
                    ${statusHtml}
                </div>
                <div style="font-size:12px; font-weight:700; color:#fff; font-family:monospace;">${node.ip}</div>
                <div style="font-size:10px; color:var(--text-muted);">${s.nodeId ? s.nodeId : node.upstream} • ${isActive ? '<span style="color:#fbbf24;font-weight:600;">Sedang Ditampilkan</span>' : 'Klik untuk inspeksi'}</div>
                ${metricsHtml}
            </div>
        `;
    }).join('');
}

function selectClusterNode(nodeIp) {
    selectedClusterNodeIp = (nodeIp === cachedPrimaryIp || !nodeIp) ? '' : nodeIp;
    refreshHealthMatrixUI(false);
}

function toggleClusterDetailMode() {
    clusterDetailMode = !clusterDetailMode;
    try { localStorage.setItem('health_cluster_detail_mode', clusterDetailMode ? '1' : '0'); } catch (_) {}
    startHealthAutoRefresh();
    updateHealthAutoRefreshBtn();
    refreshHealthMatrixUI(false);
}

let clusterDetailCardRefs = {};
let clusterDetailNodes = [];
let clusterNetPrev = {};
let clusterNetRates = {};
let clusterDetailRafPending = false;
let clusterDetailDirtyIps = new Set();
let clusterStripRafPending = false;
let clusterStripState = null;

// Live Telemetry History for VPS Gateway & License Server (CPU %, RAM %, Traffic Mbps)
const GW_HISTORY_MAX = 24;
let gwTelemetryHistory = {
    cpu: [],
    ram: [],
    rxMbps: [],
    txMbps: []
};
let gwNetPrev = null;
let gwLastRate = null;
let gwLastTelemetry = null;
let gwPollInFlight = false;
let smartLastData = null;
let smartPollInFlight = false;
let smartLastFetchTs = 0;

function renderSmartDiskHealthStrip() {
    const container = document.getElementById('cluster-smart-strip');
    if (!container) return;
    if (!smartLastData || !Array.isArray(smartLastData.hosts)) {
        container.innerHTML = `
            <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; font-size:11px; color:#94a3b8;">
                <span>💾 <strong>SMART Disk Health (Host Fisik Proxmox)</strong> • Memeriksa kesehatan SSD...</span>
            </div>
        `;
        return;
    }

    const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
    const checkedTxt = smartLastData.checked_at ? new Date(smartLastData.checked_at).toLocaleTimeString('id-ID') : '-';

    const cardsHtml = smartLastData.hosts.map((h) => {
        if (!h.ok) {
            return `
                <div style="padding:8px 11px; border-radius:10px; background:rgba(239,68,68,0.10); border:1px solid rgba(239,68,68,0.35); font-size:11px; color:#fca5a5;">
                    <strong>⚠️ ${esc(h.label)} (${esc(h.ip)})</strong> — ${esc(h.error || 'Tidak terjangkau')}
                </div>
            `;
        }
        const ioCount = Array.isArray(h.io_errors) ? h.io_errors.length : 0;
        const diskHtml = (h.disks || []).map((d) => {
            const isCrit = d.status === 'CRITICAL';
            const isWarn = d.status === 'WARNING';
            const borderCol = isCrit ? 'rgba(239,68,68,0.65)' : isWarn ? 'rgba(251,191,36,0.55)' : 'rgba(52,211,153,0.35)';
            const bgCol = isCrit ? 'rgba(127,29,29,0.28)' : isWarn ? 'rgba(120,53,15,0.20)' : 'rgba(16,185,129,0.07)';
            const badge = isCrit
                ? '<span style="padding:2px 7px; border-radius:99px; font-size:9.5px; font-weight:800; background:rgba(239,68,68,0.25); color:#fca5a5; border:1px solid rgba(239,68,68,0.55);">🔴 KRITIS — CEK/GANTI SSD!</span>'
                : isWarn
                    ? '<span style="padding:2px 7px; border-radius:99px; font-size:9.5px; font-weight:800; background:rgba(245,158,11,0.22); color:#fcd34d; border:1px solid rgba(251,191,36,0.45);">⚠️ PERINGATAN</span>'
                    : '<span style="padding:2px 7px; border-radius:99px; font-size:9.5px; font-weight:800; background:rgba(16,185,129,0.18); color:#34d399; border:1px solid rgba(52,211,153,0.35);">● SMART SEHAT</span>';

            const wearTxt = d.wear_left_pct !== null && d.wear_left_pct !== undefined ? `${d.wear_left_pct}%` : 'N/A';
            const wearCol = d.wear_left_pct !== null && d.wear_left_pct <= 20 ? '#f87171' : d.wear_left_pct !== null && d.wear_left_pct <= 50 ? '#fbbf24' : '#34d399';
            const tempTxt = d.temperature_c !== null && d.temperature_c !== undefined ? `${d.temperature_c}°C` : '-';
            const tempCol = d.temperature_c !== null && d.temperature_c >= 55 ? '#f87171' : d.temperature_c !== null && d.temperature_c >= 45 ? '#fbbf24' : '#38bdf8';
            const badSec = (d.reallocated_sectors || 0) + (d.pending_sectors || 0);
            const badCol = badSec > 0 ? '#f87171' : '#34d399';
            const hoursTxt = d.power_on_hours !== null && d.power_on_hours !== undefined ? `${Number(d.power_on_hours).toLocaleString('id-ID')} jam` : '-';

            return `
                <div style="display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding:8px 12px; border-radius:10px; background:${bgCol}; border:1px solid ${borderCol};">
                    <div style="display:flex; align-items:center; gap:9px; min-width:0; flex-wrap:wrap;">
                        <span style="font-size:11px; font-weight:800; color:#fbbf24; font-family:monospace; background:rgba(255,255,255,0.06); padding:2px 7px; border-radius:6px;">${esc(h.ip)}:${esc(d.device)}</span>
                        <span style="font-size:12px; font-weight:800; color:#f8fafc;">💾 ${esc(d.model)}</span>
                        <span style="font-size:10px; color:#94a3b8; font-family:monospace;">(${d.capacity_gb}GB • SN: ${esc(d.serial)})</span>
                        ${badge}
                    </div>
                    <div style="display:flex; align-items:center; gap:12px; font-size:11px; font-family:monospace; flex-wrap:wrap;">
                        <span>Umur SSD: <strong style="color:${wearCol};">${wearTxt}</strong></span>
                        <span>Suhu: <strong style="color:${tempCol};">${tempTxt}</strong></span>
                        <span>Bad Sector: <strong style="color:${badCol};">${badSec}</strong></span>
                        <span>Nyala: <strong style="color:#cbd5e1;">${hoursTxt}</strong></span>
                        <span>I/O Err: <strong style="color:${ioCount > 0 ? '#f87171' : '#34d399'};">${ioCount}</strong></span>
                    </div>
                </div>
            `;
        }).join('');

        return diskHtml || `<div style="font-size:11px; color:#94a3b8;">Tidak ada disk SMART terdeteksi pada ${esc(h.ip)}.</div>`;
    }).join('');

    container.innerHTML = `
        <div style="display:flex; align-items:center; justify-content:space-between; gap:8px; margin-bottom:7px;">
            <div style="display:flex; align-items:center; gap:7px; font-size:11px; font-weight:800; color:#cbd5e1; letter-spacing:0.3px;">
                <span>🛡️ KESEHATAN FISIK SSD (SMART MONITOR — ANTI SSD MATI MENDADAK)</span>
                <span style="font-size:10px; font-weight:500; color:#64748b; font-family:monospace;">• Update ${checkedTxt}</span>
            </div>
            <button type="button" onclick="refreshSmartDiskHealth(true)" style="background:rgba(255,255,255,0.06); border:1px solid rgba(148,163,184,0.22); color:#cbd5e1; font-size:10px; font-weight:700; padding:3px 9px; border-radius:6px; cursor:pointer;">🔄 Cek SMART</button>
        </div>
        <div style="display:flex; flex-direction:column; gap:6px;">${cardsHtml}</div>
    `;
}

function refreshSmartDiskHealth(force = false) {
    if (smartPollInFlight) return;
    if (!document.getElementById('cluster-smart-strip')) return;
    const now = Date.now();
    if (!force && smartLastData && (now - smartLastFetchTs) < 30000) {
        renderSmartDiskHealthStrip();
        return;
    }
    smartPollInFlight = true;
    fetch('/api/smart-health' + (force ? '?force=1' : ''))
        .then((r) => r.json())
        .then((res) => {
            smartPollInFlight = false;
            if (res && res.success) {
                smartLastData = res;
                smartLastFetchTs = Date.now();
                renderSmartDiskHealthStrip();
            }
        })
        .catch(() => {
            smartPollInFlight = false;
        });
}

function buildMiniSparklineSvg(seriesList, maxVal, height = 34) {
    const w = 180;
    const h = height;
    const padY = 3;
    const usableH = h - padY * 2;
    const safeMax = Math.max(maxVal || 1, 1);

    const gridLines = `
        <line x1="0" y1="${padY}" x2="${w}" y2="${padY}" stroke="rgba(148,163,184,0.12)" stroke-width="0.8" stroke-dasharray="2 3" />
        <line x1="0" y1="${(h / 2).toFixed(1)}" x2="${w}" y2="${(h / 2).toFixed(1)}" stroke="rgba(148,163,184,0.12)" stroke-width="0.8" stroke-dasharray="2 3" />
        <line x1="0" y1="${h - padY}" x2="${w}" y2="${h - padY}" stroke="rgba(148,163,184,0.16)" stroke-width="0.8" />
    `;

    const paths = seriesList.map(s => {
        const vals = s.values || [];
        if (vals.length === 0) return '';
        const pts = vals.map((v, i) => {
            const x = vals.length === 1 ? w : (i / (GW_HISTORY_MAX - 1)) * w;
            const xAligned = vals.length < GW_HISTORY_MAX
                ? w - ((vals.length - 1 - i) / (GW_HISTORY_MAX - 1)) * w
                : x;
            const clamped = Math.min(safeMax, Math.max(0, Number(v) || 0));
            const y = (h - padY) - (clamped / safeMax) * usableH;
            return `${xAligned.toFixed(1)},${y.toFixed(1)}`;
        });
        const polyPts = pts.join(' ');
        const firstX = pts[0].split(',')[0];
        const lastX = pts[pts.length - 1].split(',')[0];
        const areaPath = s.fill
            ? `<polygon points="${firstX},${h - padY} ${polyPts} ${lastX},${h - padY}" fill="${s.fill}" />`
            : '';
        const lastPt = pts[pts.length - 1].split(',');
        return `
            ${areaPath}
            <polyline fill="none" stroke="${s.color}" stroke-width="${s.width || 1.7}" stroke-linecap="round" stroke-linejoin="round" points="${polyPts}" />
            <circle cx="${lastPt[0]}" cy="${lastPt[1]}" r="2.2" fill="${s.color}" />
        `;
    }).join('');

    return `<svg viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" style="width:100%; height:${h}px; display:block;">${gridLines}${paths}</svg>`;
}

function patchGatewayTelemetryUI() {
    const data = gwLastTelemetry;
    if (!data || !data.success) return;

    const ipEl = document.getElementById('cluster-gw-ip');
    if (ipEl && data.ip) ipEl.textContent = data.ip;

    const cpuPct = Math.min(100, Math.max(0, (data.cpu && data.cpu.usage_pct) || 0));
    const ramPct = Math.min(100, Math.max(0, (data.ram && data.ram.usage_pct) || 0));
    const diskPct = Math.min(100, Math.max(0, (data.disk && data.disk.usage_pct) || 0));

    const cpuCol = cpuPct > 85 ? '#f87171' : cpuPct > 65 ? '#fbbf24' : '#f59e0b';
    const ramCol = ramPct > 85 ? '#f87171' : ramPct > 70 ? '#fbbf24' : '#60a5fa';
    const diskCol = diskPct < 75 ? '#a78bfa' : diskPct < 90 ? '#fbbf24' : '#f87171';

    patchDonutRef({
        ring: document.querySelector('#gw-donut-cpu .donut-ring'),
        pct: document.querySelector('#gw-donut-cpu .donut-pct')
    }, cpuPct, cpuCol);
    patchDonutRef({
        ring: document.querySelector('#gw-donut-ram .donut-ring'),
        pct: document.querySelector('#gw-donut-ram .donut-pct')
    }, ramPct, ramCol);
    patchDonutRef({
        ring: document.querySelector('#gw-donut-disk .donut-ring'),
        pct: document.querySelector('#gw-donut-disk .donut-pct')
    }, diskPct, diskCol);

    const loadEl = document.getElementById('gw-load-val');
    if (loadEl) {
        const m1 = (data.load_avg && data.load_avg.m1) || 0;
        const vcpus = data.vcpus || 2;
        const loadCol = m1 > vcpus * 1.5 ? '#f87171' : m1 > vcpus * 0.85 ? '#fbbf24' : '#34d399';
        const estab = (data.tcp && data.tcp.estab) || 0;
        loadEl.innerHTML = `<span style="color:${loadCol}; font-weight:800;">${m1.toFixed(2)}</span><span style="color:var(--text-muted);">/${vcpus}c</span> <span style="color:var(--text-muted);">•</span> <span style="color:#38bdf8; font-weight:800;">${estab.toLocaleString('id-ID')}</span> <span style="color:var(--text-muted);">TCP</span>`;
    }

    const svcEl = document.getElementById('gw-svc-val');
    if (svcEl) {
        const caddyOk = Boolean(data.caddy && data.caddy.active);
        const licMem = (data.licensing && data.licensing.memory_mb) || 0;
        const ovf = (data.tcp && data.tcp.listen_overflows) || 0;
        const ramUsed = (data.ram && data.ram.used_mb) || 0;
        const ramTot = (data.ram && data.ram.total_mb) || 0;
        const ovfCol = ovf > 0 ? '#f87171' : '#34d399';
        svcEl.innerHTML = `<span style="color:${caddyOk ? '#34d399' : '#f87171'}; font-weight:700;">Caddy ${caddyOk ? 'ON' : 'OFF'}</span> <span style="color:var(--text-muted);">•</span> <span style="color:#cbd5e1;">${ramUsed}/${ramTot}M</span> <span style="color:var(--text-muted);">•</span> <span style="color:${ovfCol}; font-weight:700;" title="TCP Listen Overflows (koneksi ditolak)">Drop ${ovf}</span>${licMem ? ` <span style="color:var(--text-muted);">• Lis ${licMem}M</span>` : ''}`;
    }

    const fmtMbps = (v) => v >= 10 ? v.toFixed(1) : v.toFixed(2);
    const trafValEl = document.getElementById('gw-traffic-val');
    if (trafValEl) {
        if (gwLastRate) {
            const wgTxt = gwLastRate.wgTotalMbps > 0.01
                ? ` <span style="color:#fbbf24; font-weight:700;">(VPN ${fmtMbps(gwLastRate.wgTotalMbps)}M)</span>`
                : '';
            trafValEl.innerHTML = `<span style="color:#34d399; font-weight:800;">↓${fmtMbps(gwLastRate.rxMbps)}</span> <span style="color:#38bdf8; font-weight:800;">↑${fmtMbps(gwLastRate.txMbps)} Mbps</span>${wgTxt}`;
        } else {
            trafValEl.innerHTML = '<span style="color:#94a3b8;">Mengukur laju Mbps...</span>';
        }
    }

    const bwBadge = document.getElementById('cable-gw-bw');
    if (bwBadge) {
        if (gwLastRate) {
            bwBadge.textContent = `VPN ↓${fmtMbps(gwLastRate.wgRxMbps)} ↑${fmtMbps(gwLastRate.wgTxMbps)}M`;
            bwBadge.style.opacity = '1';
        } else {
            bwBadge.textContent = '•';
            bwBadge.style.opacity = '0.45';
        }
    }

    const cpuRamChart = document.getElementById('gw-spark-cpuram');
    if (cpuRamChart) {
        cpuRamChart.innerHTML = buildMiniSparklineSvg([
            { values: gwTelemetryHistory.ram, color: '#60a5fa', fill: 'rgba(96,165,250,0.12)', width: 1.5 },
            { values: gwTelemetryHistory.cpu, color: cpuCol, fill: 'rgba(245,158,11,0.15)', width: 1.8 }
        ], 100, 34);
    }

    const cpuRamLegend = document.getElementById('gw-spark-cpuram-legend');
    if (cpuRamLegend) {
        const sysPct = (data.cpu && data.cpu.sys_pct) || 0;
        cpuRamLegend.innerHTML = `<span style="color:${cpuCol};">CPU ${cpuPct}%</span> <span style="color:#94a3b8;">(WG ${sysPct}%)</span> • <span style="color:#60a5fa;">RAM ${ramPct}%</span>`;
    }

    const trafChart = document.getElementById('gw-spark-traffic');
    if (trafChart) {
        const maxTraffic = Math.max(
            5,
            ...gwTelemetryHistory.rxMbps,
            ...gwTelemetryHistory.txMbps
        );
        trafChart.innerHTML = buildMiniSparklineSvg([
            { values: gwTelemetryHistory.txMbps, color: '#38bdf8', fill: 'rgba(56,189,248,0.12)', width: 1.5 },
            { values: gwTelemetryHistory.rxMbps, color: '#34d399', fill: 'rgba(52,211,153,0.15)', width: 1.8 }
        ], maxTraffic, 34);
    }
}

function refreshGatewayNodeHealth() {
    if (gwPollInFlight) return;
    if (!document.getElementById('cluster-gw-card')) return;
    gwPollInFlight = true;
    fetch('/api/gateway-health')
        .then(r => r.json())
        .then(data => {
            gwPollInFlight = false;
            if (!data || !data.success) return;
            gwLastTelemetry = data;

            const cpuPct = Math.min(100, Math.max(0, (data.cpu && data.cpu.usage_pct) || 0));
            const ramPct = Math.min(100, Math.max(0, (data.ram && data.ram.usage_pct) || 0));

            let rxMbps = 0;
            let txMbps = 0;
            let wgRxMbps = 0;
            let wgTxMbps = 0;
            const eth = (data.net && data.net.eth) || { rx_bytes: 0, tx_bytes: 0 };
            const wg = (data.net && data.net.wg) || { rx_bytes: 0, tx_bytes: 0 };

            if (gwNetPrev && data.ts_ms > gwNetPrev.ts_ms) {
                const dt = (data.ts_ms - gwNetPrev.ts_ms) / 1000;
                if (dt >= 0.5 && dt <= 60) {
                    if (eth.rx_bytes >= gwNetPrev.ethRx && eth.tx_bytes >= gwNetPrev.ethTx) {
                        rxMbps = ((eth.rx_bytes - gwNetPrev.ethRx) * 8) / dt / 1e6;
                        txMbps = ((eth.tx_bytes - gwNetPrev.ethTx) * 8) / dt / 1e6;
                    }
                    if (wg.rx_bytes >= gwNetPrev.wgRx && wg.tx_bytes >= gwNetPrev.wgTx) {
                        wgRxMbps = ((wg.rx_bytes - gwNetPrev.wgRx) * 8) / dt / 1e6;
                        wgTxMbps = ((wg.tx_bytes - gwNetPrev.wgTx) * 8) / dt / 1e6;
                    }
                    gwLastRate = {
                        rxMbps,
                        txMbps,
                        wgRxMbps,
                        wgTxMbps,
                        wgTotalMbps: wgRxMbps + wgTxMbps
                    };
                }
            }
            gwNetPrev = {
                ts_ms: data.ts_ms,
                ethRx: eth.rx_bytes,
                ethTx: eth.tx_bytes,
                wgRx: wg.rx_bytes,
                wgTx: wg.tx_bytes
            };

            const pushCap = (arr, val) => {
                arr.push(val);
                if (arr.length > GW_HISTORY_MAX) arr.shift();
            };
            pushCap(gwTelemetryHistory.cpu, cpuPct);
            pushCap(gwTelemetryHistory.ram, ramPct);
            if (gwLastRate) {
                pushCap(gwTelemetryHistory.rxMbps, Number(gwLastRate.rxMbps.toFixed(2)));
                pushCap(gwTelemetryHistory.txMbps, Number(gwLastRate.txMbps.toFixed(2)));
            }

            patchGatewayTelemetryUI();
        })
        .catch(() => {
            gwPollInFlight = false;
        });
}

function scheduleClusterStripUpdate(nodes, activeIp) {
    clusterStripState = { nodes, activeIp };
    if (clusterStripRafPending) return;
    clusterStripRafPending = true;
    requestAnimationFrame(() => {
        clusterStripRafPending = false;
        if (!clusterStripState) return;
        const { nodes: ns, activeIp: ai } = clusterStripState;
        clusterStripState = null;
        const strip = document.getElementById('cluster-nodes-grid');
        if (strip) strip.innerHTML = renderClusterNodesStripInner(ns, ai);
    });
}

function clearClusterDetailCache() {
    clusterDetailCardRefs = {};
    clusterDetailNodes = [];
    clusterDetailDirtyIps.clear();
    clusterDetailRafPending = false;
}

function patchDonutRef(refs, percent, color) {
    if (!refs || !refs.ring) return;
    const r = parseFloat(refs.ring.getAttribute('r'));
    const circumference = 2 * Math.PI * r;
    const p = Math.min(100, Math.max(0, percent));
    const offset = circumference - (p / 100) * circumference;
    refs.ring.style.strokeDashoffset = offset;
    refs.ring.setAttribute('stroke', color);
    if (refs.pct) refs.pct.textContent = p + '%';
}

function ensureClusterTopologyStyles() {
    if (document.getElementById('cluster-topo-styles')) return;
    const style = document.createElement('style');
    style.id = 'cluster-topo-styles';
    style.textContent = `
        @keyframes clusterCableFlow {
            from { stroke-dashoffset: 32; }
            to { stroke-dashoffset: 0; }
        }
        .cluster-cable-pulse {
            animation: clusterCableFlow 1.15s linear infinite;
        }
        .cluster-primary-hub {
            background: linear-gradient(135deg, rgba(16,185,129,0.12) 0%, rgba(15,23,42,0.92) 70%);
            border: 1.5px solid rgba(52,211,153,0.7) !important;
            box-shadow: 0 0 24px rgba(16,185,129,0.16);
        }
        .cluster-gateway-hub {
            background: linear-gradient(135deg, rgba(245,158,11,0.12) 0%, rgba(15,23,42,0.94) 75%);
            border: 1.5px solid rgba(251,191,36,0.55) !important;
            box-shadow: 0 0 20px rgba(245,158,11,0.12);
        }
        .cluster-gateway-offline {
            background: linear-gradient(135deg, rgba(127,29,29,0.48) 0%, rgba(15,23,42,0.94) 75%) !important;
            border: 1.5px solid rgba(239,68,68,0.8) !important;
            box-shadow: 0 0 24px rgba(239,68,68,0.22) !important;
        }
        .cluster-worker-node {
            background: linear-gradient(180deg, rgba(30,41,59,0.72) 0%, rgba(15,23,42,0.9) 100%);
            border: 1px solid rgba(56,189,248,0.42) !important;
        }
        .cluster-worker-offline {
            background: linear-gradient(180deg, rgba(69,10,10,0.45) 0%, rgba(15,23,42,0.92) 100%) !important;
            border: 1px solid rgba(239,68,68,0.65) !important;
        }
    `;
    document.head.appendChild(style);
}

function buildClusterDetailCard(node, isCompact = false) {
    const ipKey = node.ip;
    const isPrimary = node.role === 'primary';
    const roleTag = isPrimary
        ? '<span style="font-size:9.5px; font-weight:800; color:#34d399; background:rgba(16,185,129,0.18); border:1px solid rgba(52,211,153,0.35); padding:2px 8px; border-radius:99px;">👑 PRIMARY HUB • DB + LB + REDIS</span>'
        : `<span style="font-size:${isCompact ? '8.5px' : '9px'}; font-weight:700; color:#38bdf8; background:rgba(56,189,248,0.14); border:1px solid rgba(56,189,248,0.28); padding:2px 7px; border-radius:99px;">⚡ WORKER</span>`;

    const safeIp = ipKey.replace(/\./g, '_');
    const card = document.createElement('div');
    card.className = `health-card ${isPrimary ? 'cluster-primary-hub' : 'cluster-worker-node'}`;
    card.style.cssText = isPrimary ? 'padding:12px 16px;' : (isCompact ? 'padding:8px 9px;' : 'padding:10px 12px;');

    if (isPrimary) {
        card.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:8px; gap:8px; flex-wrap:wrap;">
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    ${roleTag}
                    <span style="font-size:13px; font-weight:800; color:#fff; font-family:monospace;">${ipKey}</span>
                    <span class="cd-nodeid" style="font-size:10px; color:var(--text-muted);">Menunggu telemetri...</span>
                </div>
                <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                    <span class="cd-gw" style="font-size:10px; font-weight:700; color:#94a3b8; background:rgba(255,255,255,0.05); padding:2px 8px; border-radius:99px;">🌐 Gateway/Lisensi: ...</span>
                    <span class="cd-status" style="font-size:10.5px; color:#94a3b8;">⏳ Memindai...</span>
                </div>
            </div>
            <div style="display:grid; grid-template-columns:auto 1fr; gap:14px; align-items:center;">
                <div style="display:flex; gap:8px; align-items:center;">
                    ${renderSvgDonut(0, '#f59e0b', 54, 6, 'CPU', '', `cd-cpu-${safeIp}`)}
                    ${renderSvgDonut(0, '#60a5fa', 54, 6, 'RAM', '', `cd-ram-${safeIp}`)}
                    ${renderSvgDonut(0, '#a78bfa', 54, 6, 'Disk', '', `cd-disk-${safeIp}`)}
                </div>
                <div style="display:grid; grid-template-columns:repeat(2,1fr); gap:6px; font-size:10.5px; font-family:monospace;">
                    <div style="background:rgba(255,255,255,0.04); padding:5px 8px; border-radius:6px;">
                        <div style="color:var(--text-muted); font-size:8.5px;">BEBAN &amp; WORKER</div>
                        <div><span class="cd-load" style="color:#34d399; font-weight:800;">-</span> <span style="color:var(--text-muted);">•</span> <span class="cd-pm2" style="color:#34d399; font-weight:700;">-</span></div>
                    </div>
                    <div style="background:rgba(255,255,255,0.04); padding:5px 8px; border-radius:6px;">
                        <div class="cd-pg-label" style="color:var(--text-muted); font-size:8.5px;">DATABASE</div>
                        <div class="cd-pg" style="color:#fff; font-weight:800;">-</div>
                    </div>
                    <div style="background:rgba(255,255,255,0.04); padding:5px 8px; border-radius:6px;">
                        <div style="color:var(--text-muted); font-size:8.5px;">PERANGKAT &amp; TRAFIK</div>
                        <div class="cd-tcp" style="color:#fff; font-weight:800;">-</div>
                    </div>
                    <div style="background:rgba(255,255,255,0.04); padding:5px 8px; border-radius:6px;">
                        <div style="color:var(--text-muted); font-size:8.5px;">CACHE REDIS • VERSI</div>
                        <div style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;"><span class="cd-redis" style="color:#34d399; font-weight:800;">-</span> <span style="color:var(--text-muted);">•</span> <span class="cd-git" style="color:#a78bfa; font-weight:700;">-</span></div>
                    </div>
                </div>
            </div>
            <div class="cd-pm2-bars" style="display:grid; grid-template-columns:repeat(4,minmax(0,1fr)); gap:6px; margin-top:8px; padding-top:8px; border-top:1px solid rgba(52,211,153,0.16); font-family:monospace; font-size:10px;">
                <div style="color:var(--text-muted); font-size:9.5px; grid-column:1/-1;">⏳ Memuat bar layanan PM2 (Redis, WA Service, Web, API)...</div>
            </div>
        `;
    } else {
        const donutSz = isCompact ? 40 : 50;
        const donutStroke = isCompact ? 4 : 5;
        card.innerHTML = `
            <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:4px;">
                ${roleTag}
                <span class="cd-status" style="font-size:${isCompact ? '9.5px' : '10px'}; color:#94a3b8;">⏳ Memindai...</span>
            </div>
            <div style="display:flex; align-items:baseline; justify-content:space-between; gap:6px; margin-bottom:6px;">
                <span style="font-size:${isCompact ? '11px' : '12px'}; font-weight:800; color:#fff; font-family:monospace;">${ipKey}</span>
                <span class="cd-nodeid" style="font-size:9px; color:var(--text-muted); overflow:hidden; text-overflow:ellipsis; white-space:nowrap;">Menunggu...</span>
            </div>
            <div style="display:grid; grid-template-columns:repeat(3,1fr); gap:${isCompact ? '2px' : '4px'}; margin-bottom:${isCompact ? '6px' : '8px'};">
                ${renderSvgDonut(0, '#f59e0b', donutSz, donutStroke, 'CPU', '', `cd-cpu-${safeIp}`)}
                ${renderSvgDonut(0, '#60a5fa', donutSz, donutStroke, 'RAM', '', `cd-ram-${safeIp}`)}
                ${renderSvgDonut(0, '#a78bfa', donutSz, donutStroke, 'Disk', '', `cd-disk-${safeIp}`)}
            </div>
            ${isCompact ? `
            <div style="display:flex; flex-direction:column; gap:3px; font-size:9px; font-family:monospace;">
                <div style="display:flex; justify-content:space-between; background:rgba(255,255,255,0.035); padding:3px 5px; border-radius:4px;">
                    <span style="color:var(--text-muted);">Beban/PM2</span>
                    <span><span class="cd-load" style="color:#34d399; font-weight:800;">-</span> • <span class="cd-pm2" style="color:#34d399; font-weight:700;">-</span></span>
                </div>
                <div style="display:flex; justify-content:space-between; background:rgba(255,255,255,0.035); padding:3px 5px; border-radius:4px;">
                    <span style="color:var(--text-muted);">API Aktif</span>
                    <span class="cd-tcp" style="color:#fff; font-weight:700;">-</span>
                </div>
                <div style="display:flex; justify-content:space-between; gap:4px; background:rgba(255,255,255,0.035); padding:3px 5px; border-radius:4px;">
                    <span class="cd-pg" style="color:#60a5fa; font-weight:700;">-</span>
                    <span class="cd-git" style="color:#a78bfa; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">-</span>
                </div>
            </div>
            ` : `
            <div style="display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:5px; font-size:10px; font-family:monospace;">
                <div style="background:rgba(255,255,255,0.04); padding:4px 7px; border-radius:5px;">
                    <div style="color:var(--text-muted); font-size:8px; letter-spacing:0.3px;">BEBAN &amp; PM2</div>
                    <div style="white-space:nowrap; overflow:hidden; text-overflow:ellipsis;"><span class="cd-load" style="color:#34d399; font-weight:800;">-</span> <span style="color:var(--text-muted);">•</span> <span class="cd-pm2" style="color:#34d399; font-weight:700;">-</span></div>
                </div>
                <div style="background:rgba(255,255,255,0.04); padding:4px 7px; border-radius:5px;">
                    <div style="color:var(--text-muted); font-size:8px; letter-spacing:0.3px;">KONEKSI API</div>
                    <div class="cd-tcp" style="color:#fff; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">-</div>
                </div>
                <div style="background:rgba(255,255,255,0.04); padding:4px 7px; border-radius:5px;">
                    <div style="color:var(--text-muted); font-size:8px; letter-spacing:0.3px;">JALUR DATABASE</div>
                    <div class="cd-pg" style="color:#60a5fa; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">-</div>
                </div>
                <div style="background:rgba(255,255,255,0.04); padding:4px 7px; border-radius:5px;">
                    <div style="color:var(--text-muted); font-size:8px; letter-spacing:0.3px;">VERSI KODE</div>
                    <div class="cd-git" style="color:#a78bfa; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">-</div>
                </div>
            </div>
            `}
            <button type="button" class="cd-expand-disk" onclick="expandNodeDiskUI('${ipKey}')" style="display:none; width:100%; margin-top:6px; padding:4px 8px; border-radius:6px; background:rgba(251,191,36,0.16); border:1px solid rgba(251,191,36,0.45); color:#fbbf24; font-size:10px; font-weight:700; cursor:pointer;" title="Perluas partisi LVM ke sisa ruang kosong disk (online tanpa reboot)">💾 Perluas Disk LVM</button>
        `;
    }

    const q = (sel) => card.querySelector(sel);
    return {
        root: card,
        status: q('.cd-status'),
        gw: q('.cd-gw'),
        nodeId: q('.cd-nodeid'),
        cpu: { ring: q(`#cd-cpu-${safeIp} .donut-ring`), pct: q(`#cd-cpu-${safeIp} .donut-pct`) },
        ram: { ring: q(`#cd-ram-${safeIp} .donut-ring`), pct: q(`#cd-ram-${safeIp} .donut-pct`) },
        disk: { ring: q(`#cd-disk-${safeIp} .donut-ring`), pct: q(`#cd-disk-${safeIp} .donut-pct`) },
        load: q('.cd-load'),
        pm2: q('.cd-pm2'),
        pm2Bars: q('.cd-pm2-bars'),
        pgLabel: q('.cd-pg-label'),
        pg: q('.cd-pg'),
        redis: q('.cd-redis'),
        tcp: q('.cd-tcp'),
        git: q('.cd-git'),
        expandDiskBtn: q('.cd-expand-disk')
    };
}

function patchClusterDetailCard(node) {
    const refs = clusterDetailCardRefs[node.ip];
    if (!refs) return;
    const isPrimaryCard = node.role === 'primary' || node.isPrimary;
    const s = clusterNodeSummaries[node.ip];
    if (!s || s.loading) {
        if (refs.status) { refs.status.textContent = '⏳ Memindai...'; refs.status.style.color = '#94a3b8'; refs.status.style.fontWeight = ''; }
        return;
    }

    const isOnline = Boolean(s.ok);
    const res = s.fullRes;
    if (!isPrimaryCard && refs.root) {
        refs.root.classList.toggle('cluster-worker-offline', !isOnline);
        refs.root.classList.toggle('cluster-worker-node', isOnline);
    }

    // Update SVG cable state for this worker node (glowing pulse when online, broken red when offline)
    const safeIp = node.ip.replace(/\./g, '_');
    const cBase = document.getElementById(`cable-base-${safeIp}`);
    const cPulse = document.getElementById(`cable-pulse-${safeIp}`);
    const cDot = document.getElementById(`cable-dot-${safeIp}`);
    if (cBase && cPulse && cDot) {
        if (isOnline) {
            cBase.setAttribute('stroke', 'rgba(56,189,248,0.22)');
            cBase.removeAttribute('stroke-dasharray');
            cPulse.style.display = '';
            cDot.setAttribute('fill', '#38bdf8');
        } else {
            cBase.setAttribute('stroke', 'rgba(239,68,68,0.75)');
            cBase.setAttribute('stroke-dasharray', '5 5');
            cPulse.style.display = 'none';
            cDot.setAttribute('fill', '#ef4444');
        }
    }

    if (refs.status) {
        refs.status.textContent = s.ok ? '● ONLINE' : '🔴 OFFLINE';
        refs.status.style.color = s.ok ? '#34d399' : '#f87171';
        refs.status.style.fontWeight = '700';
    }
    if (refs.gw) {
        const gwObj = res ? (res.license_gateway || null) : null;
        if (gwObj && gwObj.checked) {
            if (gwObj.ok) {
                refs.gw.textContent = `🌐 Gateway/Lisensi: OK (${gwObj.ms}ms)`;
                refs.gw.style.color = '#34d399';
                refs.gw.style.background = 'rgba(16,185,129,0.14)';
                refs.gw.style.border = '1px solid rgba(52,211,153,0.35)';
            } else {
                refs.gw.textContent = '🔴 Gateway/Lisensi: PUTUS!';
                refs.gw.style.color = '#fca5a5';
                refs.gw.style.background = 'rgba(239,68,68,0.22)';
                refs.gw.style.border = '1px solid rgba(239,68,68,0.6)';
            }
        }
    }
    if (isPrimaryCard) {
        const gwObj = res ? (res.license_gateway || null) : null;
        const gwCard = document.getElementById('cluster-gw-card');
        const gwState = document.getElementById('cluster-gw-state');
        const gwMeta = document.getElementById('cluster-gw-meta');
        const gwBase = document.getElementById('cable-gw-base');
        const gwPulse = document.getElementById('cable-gw-pulse');
        const gwDotTop = document.getElementById('cable-gw-dot-top');
        const gwDotBot = document.getElementById('cable-gw-dot-bot');
        if (gwObj && gwObj.checked && gwCard && gwState && gwMeta) {
            const hostTxt = (gwObj.url || 'https://api.absenta.id').replace(/^https?:\/\//, '');
            if (gwObj.ok) {
                gwCard.classList.remove('cluster-gateway-offline');
                gwCard.classList.add('cluster-gateway-hub');
                gwState.textContent = `● ONLINE (${gwObj.ms}ms)`;
                gwState.style.color = '#34d399';
                gwMeta.innerHTML = `<span style="color:#fbbf24;">${hostTxt}</span> <span style="color:var(--text-muted);">• HTTP ${gwObj.code} • Tunnel &amp; Lisensi Terhubung</span>`;
                if (gwBase && gwPulse && gwDotTop && gwDotBot) {
                    gwBase.setAttribute('stroke', 'rgba(251,191,36,0.28)');
                    gwBase.removeAttribute('stroke-dasharray');
                    gwPulse.style.display = '';
                    gwDotTop.setAttribute('fill', '#fbbf24');
                    gwDotBot.setAttribute('fill', '#34d399');
                }
            } else {
                gwCard.classList.add('cluster-gateway-offline');
                gwCard.classList.remove('cluster-gateway-hub');
                gwState.textContent = '🔴 PUTUS / OOM';
                gwState.style.color = '#f87171';
                gwMeta.innerHTML = `<span style="color:#fca5a5;">${hostTxt}</span> <span style="color:#f87171;">• Tidak merespons dari Primary (cek Caddy / WG)!</span>`;
                if (gwBase && gwPulse && gwDotTop && gwDotBot) {
                    gwBase.setAttribute('stroke', 'rgba(239,68,68,0.8)');
                    gwBase.setAttribute('stroke-dasharray', '5 5');
                    gwPulse.style.display = 'none';
                    gwDotTop.setAttribute('fill', '#ef4444');
                    gwDotBot.setAttribute('fill', '#ef4444');
                }
            }
        }
    }
    if (refs.nodeId) refs.nodeId.textContent = s.nodeId || node.upstream;

    const cpuCol = s.cpuPct > 85 ? '#f87171' : s.cpuPct > 65 ? '#fbbf24' : '#f59e0b';
    const ramCol = s.ramPct > 85 ? '#f87171' : s.ramPct > 70 ? '#fbbf24' : '#60a5fa';
    const diskPct = res ? parseInt((res.disk || {}).usage_pct || '0', 10) : 0;
    const diskCol = diskPct < 75 ? '#a78bfa' : diskPct < 90 ? '#fbbf24' : '#f87171';

    patchDonutRef(refs.cpu, s.cpuPct, cpuCol);
    patchDonutRef(refs.ram, s.ramPct, ramCol);
    patchDonutRef(refs.disk, diskPct, diskCol);
    if (refs.expandDiskBtn) {
        refs.expandDiskBtn.style.display = (isOnline && diskPct >= 75) ? 'block' : 'none';
    }

    const loadM1 = res ? (res.load_avg || {}).m1 || 0 : 0;
    const loadCol = loadM1 > 8 ? '#f87171' : loadM1 > 4 ? '#fbbf24' : '#34d399';
    const loadStatus = loadM1 > 8 ? 'Berat' : loadM1 > 4 ? 'Padat' : 'Ringan';
    if (refs.load) { refs.load.textContent = `${loadM1} (${loadStatus})`; refs.load.style.color = loadCol; }

    if (refs.pm2) {
        const workerHealthPct = s.workersTotal > 0 ? Math.round((s.workersOnline / s.workersTotal) * 100) : 0;
        const workerCol = workerHealthPct === 100 ? '#34d399' : workerHealthPct > 70 ? '#fbbf24' : '#f87171';
        refs.pm2.textContent = `${s.workersOnline}/${s.workersTotal}`;
        refs.pm2.style.color = workerCol;
    }

    if (isPrimaryCard && refs.pm2Bars) {
        const pm2List = res ? (res.pm2_workers || []) : [];
        const serviceSlots = [
            { key: 'absenta-redis', label: 'Redis', match: (n) => n.includes('redis') },
            { key: 'absenta-wa-service', label: 'WA Service', match: (n) => n.includes('wa-service') || n.includes('whatsapp') || n === 'wa' },
            { key: 'absenta-web', label: 'Web', match: (n) => n.includes('web') },
            { key: 'absenta-api', label: 'API', match: (n) => n.includes('api') }
        ];
        const maxScaleMb = Math.max(1000, ...pm2List.map(w => w.memory_mb || 0));
        refs.pm2Bars.innerHTML = serviceSlots.map(slot => {
            const matched = pm2List.filter(w => slot.match((w.name || '').toLowerCase()));
            if (matched.length === 0) {
                return `
                    <div style="background:rgba(255,255,255,0.03); padding:4px 7px; border-radius:6px; border:1px solid rgba(148,163,184,0.12);">
                        <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:3px;">
                            <span style="color:#94a3b8; font-weight:700;">⚪ ${slot.label}</span>
                            <span style="color:#64748b; font-size:9px;">N/A</span>
                        </div>
                        <div style="background:rgba(255,255,255,0.06); height:4px; border-radius:4px; overflow:hidden;"></div>
                    </div>`;
            }
            const onlineCount = matched.filter(w => w.status === 'online').length;
            const totalMemMb = matched.reduce((acc, w) => acc + (w.memory_mb || 0), 0);
            const totalCpuPct = Math.round(matched.reduce((acc, w) => acc + (w.cpu_percent || 0), 0) * 10) / 10;
            const allOnline = onlineCount === matched.length;
            const anyOnline = onlineCount > 0;
            const barWidthPct = allOnline ? Math.max(4, Math.min(100, Math.round((totalMemMb / maxScaleMb) * 100))) : 100;
            const barCol = !anyOnline ? '#ef4444' : !allOnline ? '#fbbf24' : totalMemMb > 1000 ? '#f87171' : totalMemMb > 500 ? '#fbbf24' : '#34d399';
            const dot = !anyOnline ? '🔴' : !allOnline ? '🟡' : totalMemMb > 1000 ? '🔴' : totalMemMb > 500 ? '🟡' : '🟢';
            const metaTxt = anyOnline ? `${totalMemMb}M • ${totalCpuPct}%` : 'STOPPED';
            const metaCol = anyOnline ? '#cbd5e1' : '#f87171';
            const instTxt = matched.length > 1 ? ` <span style="color:#64748b; font-size:8.5px;">(${onlineCount}/${matched.length})</span>` : '';
            return `
                <div style="background:rgba(255,255,255,0.04); padding:4px 7px; border-radius:6px; border:1px solid ${anyOnline ? 'rgba(52,211,153,0.16)' : 'rgba(239,68,68,0.45)'};" title="${matched.map(w => `${w.name}#${w.pm_id}: ${w.status} | ${w.memory_mb}MB | CPU ${w.cpu_percent}%`).join('\n')}">
                    <div style="display:flex; justify-content:space-between; align-items:center; gap:4px; margin-bottom:3px; white-space:nowrap;">
                        <span style="color:#f1f5f9; font-weight:700; overflow:hidden; text-overflow:ellipsis;">${dot} ${slot.label}${instTxt}</span>
                        <span style="color:${metaCol}; font-size:9px; font-weight:600;">${metaTxt}</span>
                    </div>
                    <div style="background:rgba(255,255,255,0.07); height:4px; border-radius:4px; overflow:hidden;">
                        <div style="width:${barWidthPct}%; background:${barCol}; height:100%; border-radius:4px; transition:width 0.5s ease;"></div>
                    </div>
                </div>`;
        }).join('');
    }

    const pgObj = res ? (res.postgres || {}) : {};
    const pgbObj = res ? (res.pgbouncer || {}) : {};
    const pgActive = pgObj.active || 0;
    const pgPool = pgObj.idle_pool || 0;
    const pgTotalUsed = pgObj.total_used !== undefined ? pgObj.total_used : (pgActive + pgPool + (pgObj.idle_tx || 0));
    const pgMaxConn = pgObj.max_conn || 450;
    const pgLocalConns = pgObj.local_conns || 0;
    if (refs.pgLabel) {
        refs.pgLabel.textContent = pgbObj.active ? 'DATABASE (PGBOUNCER)' : 'DATABASE (LANGSUNG)';
    }
    if (refs.pg) {
        if (isPrimaryCard) {
            const pgPct = pgMaxConn > 0 ? (pgTotalUsed / pgMaxConn) * 100 : 0;
            const pgCol = pgPct >= 85 ? '#f87171' : pgPct >= 65 ? '#fbbf24' : '#34d399';
            const pgbBadge = pgbObj.active ? ` <span style="color:#34d399; font-size:9px; font-weight:700;">• ${pgbObj.clients || 0} jalur</span>` : '';
            refs.pg.innerHTML = `<span style="color:${pgCol};">${pgTotalUsed}</span><span style="color:var(--text-muted);">/${pgMaxConn}</span>${pgbBadge}`;
        } else {
            const portBadge = pgbObj.db_port === '6432'
                ? `<span style="color:#34d399;" title="Terhubung via PgBouncer :6432">PgB :6432</span>`
                : `<span style="color:#94a3b8;" title="Koneksi Direct PostgreSQL :${pgbObj.db_port || '5432'}">Direct :${pgbObj.db_port || '5432'}</span>`;
            refs.pg.innerHTML = `<span style="color:#e2e8f0;">${pgLocalConns} kon</span> <span style="color:var(--text-muted);">•</span> ${portBadge}`;
        }
    }

    const redisHit = res ? ((res.redis || {}).hit_pct ?? 100) : 100;
    const redisClients = res ? (res.redis || {}).clients || 0 : 0;
    const redisCol = redisHit >= 80 ? '#34d399' : redisHit >= 45 ? '#fbbf24' : '#f87171';
    if (refs.redis) {
        refs.redis.innerHTML = `${redisHit}%${redisClients ? ` <span style="color:#94a3b8; font-size:9px; font-weight:500;">(${redisClients})</span>` : ''}`;
        refs.redis.style.color = redisCol;
    }

    const netObj = res ? (res.net || null) : null;
    if (netObj && netObj.ts_ms) {
        const prev = clusterNetPrev[node.ip];
        if (prev && netObj.ts_ms > prev.ts_ms && netObj.rx_bytes >= prev.rx_bytes && netObj.tx_bytes >= prev.tx_bytes) {
            const dt = (netObj.ts_ms - prev.ts_ms) / 1000;
            if (dt >= 0.5 && dt <= 60) {
                clusterNetRates[node.ip] = {
                    rxMbps: ((netObj.rx_bytes - prev.rx_bytes) * 8) / dt / 1e6,
                    txMbps: ((netObj.tx_bytes - prev.tx_bytes) * 8) / dt / 1e6
                };
            }
        }
        clusterNetPrev[node.ip] = { rx_bytes: netObj.rx_bytes, tx_bytes: netObj.tx_bytes, ts_ms: netObj.ts_ms };
    }
    const netRate = clusterNetRates[node.ip];
    const fmtMbps = (v) => v >= 10 ? v.toFixed(0) : v.toFixed(1);
    const bwEl = document.getElementById(isPrimaryCard ? 'cable-primary-bw' : `cable-bw-${safeIp}`);
    if (bwEl) {
        if (netRate) {
            bwEl.textContent = `↓${fmtMbps(netRate.rxMbps)} ↑${fmtMbps(netRate.txMbps)}M`;
            bwEl.style.opacity = '1';
        } else {
            bwEl.textContent = '•';
            bwEl.style.opacity = '0.4';
        }
    }

    const tcpWeb = res ? (res.tcp || {}).web_estab || 0 : 0;
    const tcpApi = res ? (res.tcp || {}).api_estab || 0 : 0;
    if (refs.tcp) {
        if (isPrimaryCard) {
            refs.tcp.innerHTML = `<span style="color:#38bdf8;">${tcpWeb}</span> <span style="color:var(--text-muted); font-weight:500;">web</span> • <span style="color:#34d399;">${tcpApi}</span> <span style="color:var(--text-muted); font-weight:500;">API</span>`;
        } else {
            refs.tcp.innerHTML = `<span style="color:#34d399;">${tcpApi}</span> <span style="color:var(--text-muted); font-weight:500;">aktif</span>`;
        }
    }

    const gitObj = res ? (res.git || {}) : {};
    if (refs.git) {
        if (gitObj.hash) {
            const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
            refs.git.innerHTML = `<span style="color:#a78bfa;">${esc(gitObj.hash)}</span>`;
            refs.git.title = `${gitObj.hash} (${gitObj.rel_time}) ${gitObj.subject || ''}`.trim();
        } else {
            refs.git.textContent = '-';
            refs.git.title = '';
        }
    }
}

function scheduleClusterDetailPatch(node) {
    clusterDetailDirtyIps.add(node.ip);
    if (clusterDetailRafPending) return;
    clusterDetailRafPending = true;
    requestAnimationFrame(() => {
        clusterDetailRafPending = false;
        const ips = Array.from(clusterDetailDirtyIps);
        clusterDetailDirtyIps.clear();
        ips.forEach(ip => {
            const n = clusterDetailNodes.find(x => x.ip === ip);
            if (n) patchClusterDetailCard(n);
        });
    });
}

function ensureClusterDetailGrid(nodes) {
    ensureClusterTopologyStyles();
    clusterDetailNodes = nodes.slice();
    const grid = document.getElementById('cluster-detail-grid');
    if (!grid) return;
    const topoKey = nodes.map(n => `${n.ip}:${n.role}`).join(',');
    const needRebuild = grid.dataset.topoKey !== topoKey;
    if (needRebuild) {
        grid.dataset.topoKey = topoKey;
        grid.style.cssText = 'display:flex; flex-direction:column; align-items:stretch; gap:0; margin-bottom:14px;';
        grid.innerHTML = '';
        clusterDetailCardRefs = {};

        const primaryNode = nodes.find(n => n.role === 'primary') || nodes[0];
        const secondaryNodes = nodes.filter(n => n.ip !== primaryNode.ip);

        // 0. Tier-1 Top Center: VPS Gateway & License Server Node (with live CPU, RAM, Disk & Traffic Graphs)
        const gwWrap = document.createElement('div');
        gwWrap.style.cssText = 'width:100%; max-width:680px; margin:0 auto;';
        gwWrap.innerHTML = `
            <div id="cluster-gw-card" class="health-card cluster-gateway-hub" style="padding:11px 16px;">
                <div style="display:flex; justify-content:space-between; align-items:center; gap:8px; flex-wrap:wrap; margin-bottom:8px;">
                    <div style="display:flex; align-items:center; gap:8px; flex-wrap:wrap;">
                        <span style="font-size:9.5px; font-weight:800; color:#fbbf24; background:rgba(245,158,11,0.18); border:1px solid rgba(251,191,36,0.35); padding:2px 8px; border-radius:99px;">🛡️ VPS GATEWAY &amp; LISENSI</span>
                        <span id="cluster-gw-ip" style="font-size:12.5px; font-weight:800; color:#fff; font-family:monospace;">103.196.155.87</span>
                        <span id="cluster-gw-meta" style="font-size:10px; font-family:monospace; color:var(--text-muted);">Menguji jalur HTTPS/Caddy &amp; Tunnel...</span>
                    </div>
                    <span id="cluster-gw-state" style="font-size:10.5px; font-weight:700; color:#94a3b8;">⏳ Memeriksa...</span>
                </div>
                <div style="display:grid; grid-template-columns:auto 1fr; gap:14px; align-items:center;">
                    <div style="display:flex; gap:8px; align-items:center;">
                        ${renderSvgDonut(0, '#f59e0b', 50, 5.5, 'CPU', '', 'gw-donut-cpu')}
                        ${renderSvgDonut(0, '#60a5fa', 50, 5.5, 'RAM', '', 'gw-donut-ram')}
                        ${renderSvgDonut(0, '#a78bfa', 50, 5.5, 'Disk', '', 'gw-donut-disk')}
                    </div>
                    <div style="display:grid; grid-template-columns:repeat(2,minmax(0,1fr)); gap:6px; font-size:10px; font-family:monospace;">
                        <div style="background:rgba(255,255,255,0.04); padding:5px 8px; border-radius:6px; border:1px solid rgba(251,191,36,0.14);">
                            <div style="display:flex; justify-content:space-between; align-items:center; gap:4px; margin-bottom:2px;">
                                <span style="color:var(--text-muted); font-size:8px; letter-spacing:0.3px;">GRAFIK CPU &amp; MEMORI</span>
                                <span id="gw-spark-cpuram-legend" style="font-size:8.5px; font-weight:700; color:#94a3b8;">⏳ ...</span>
                            </div>
                            <div id="gw-spark-cpuram" style="height:34px; width:100%;"></div>
                        </div>
                        <div style="background:rgba(255,255,255,0.04); padding:5px 8px; border-radius:6px; border:1px solid rgba(52,211,153,0.14);">
                            <div style="display:flex; justify-content:space-between; align-items:center; gap:4px; margin-bottom:2px;">
                                <span style="color:var(--text-muted); font-size:8px; letter-spacing:0.3px;">GRAFIK TRAFIK (Mbps)</span>
                                <span id="gw-traffic-val" style="font-size:8.5px; font-weight:700; color:#94a3b8;">⏳ ...</span>
                            </div>
                            <div id="gw-spark-traffic" style="height:34px; width:100%;"></div>
                        </div>
                        <div style="background:rgba(255,255,255,0.035); padding:4px 8px; border-radius:6px;">
                            <div style="color:var(--text-muted); font-size:8px;">BEBAN &amp; KONEKSI VPN/WEB</div>
                            <div id="gw-load-val" style="color:#fff; font-weight:700;">-</div>
                        </div>
                        <div style="background:rgba(255,255,255,0.035); padding:4px 8px; border-radius:6px;">
                            <div style="color:var(--text-muted); font-size:8px;">LAYANAN &amp; DROP KONEKSI</div>
                            <div id="gw-svc-val" style="color:#fff; font-weight:700; white-space:nowrap; overflow:hidden; text-overflow:ellipsis;">-</div>
                        </div>
                    </div>
                </div>
            </div>
        `;
        grid.appendChild(gwWrap);

        // Trunk SVG Cable from Gateway -> Primary Hub with live VPN Bandwidth Badge
        const gwSvgWrap = document.createElement('div');
        gwSvgWrap.style.cssText = 'position:relative; width:100%; height:36px; overflow:visible; pointer-events:none;';
        gwSvgWrap.innerHTML = `
            <svg viewBox="0 0 1000 36" preserveAspectRatio="none" style="width:100%; height:36px; display:block;">
                <defs>
                    <linearGradient id="gwCableGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                        <stop offset="0%" stop-color="#fbbf24" />
                        <stop offset="100%" stop-color="#34d399" />
                    </linearGradient>
                </defs>
                <path id="cable-gw-base" d="M 500 0 L 500 36" fill="none" stroke="rgba(251,191,36,0.28)" stroke-width="3" />
                <path id="cable-gw-pulse" d="M 500 0 L 500 36" fill="none" stroke="url(#gwCableGrad)" stroke-width="2.4" stroke-dasharray="8 16" class="cluster-cable-pulse" />
                <circle id="cable-gw-dot-top" cx="500" cy="3" r="3.5" fill="#fbbf24" />
                <circle id="cable-gw-dot-bot" cx="500" cy="33" r="3.5" fill="#34d399" />
            </svg>
            <div id="cable-gw-bw" style="position:absolute; left:50%; top:50%; transform:translate(-50%,-50%); background:#0f172a; border:1px solid rgba(251,191,36,0.45); color:#fbbf24; font-size:9px; font-weight:800; font-family:monospace; padding:1px 7px; border-radius:99px; white-space:nowrap; box-shadow:0 2px 8px rgba(0,0,0,0.55); opacity:0.5;">•</div>
        `;
        grid.appendChild(gwSvgWrap);

        // 1. Tier-2 Center: Primary Hub
        const primaryWrap = document.createElement('div');
        primaryWrap.style.cssText = 'width:100%; max-width:680px; margin:0 auto;';
        const pRefs = buildClusterDetailCard(primaryNode);
        clusterDetailCardRefs[primaryNode.ip] = pRefs;
        primaryWrap.appendChild(pRefs.root);
        grid.appendChild(primaryWrap);

        // 2. Glowing Fiber-Optic Cable Veins (SVG) with Mbps Junction Badges
        if (secondaryNodes.length > 0) {
            const svgWrap = document.createElement('div');
            svgWrap.style.cssText = 'position:relative; width:100%; height:64px; overflow:visible; pointer-events:none;';
            const nSec = secondaryNodes.length;
            const colsPerRow = nSec <= 5 ? nSec : Math.min(5, Math.ceil(nSec / 2));
            let pathsHtml = '';
            let badgesHtml = `<div id="cable-primary-bw" style="position:absolute; left:50%; top:2px; transform:translateX(-50%); background:#0f172a; border:1px solid rgba(52,211,153,0.45); color:#34d399; font-size:9.5px; font-weight:800; font-family:monospace; padding:1px 6px; border-radius:99px; white-space:nowrap; box-shadow:0 2px 8px rgba(0,0,0,0.5);">•</div>`;
            secondaryNodes.slice(0, colsPerRow).forEach((secNode, idx) => {
                const secSafeIp = secNode.ip.replace(/\./g, '_');
                const pctX = ((idx + 0.5) / colsPerRow) * 100;
                const targetX = Math.round(pctX * 10);
                const d = `M 500 0 C 500 32, ${targetX} 28, ${targetX} 64`;
                pathsHtml += `
                    <path id="cable-base-${secSafeIp}" d="${d}" fill="none" stroke="rgba(56,189,248,0.22)" stroke-width="3" />
                    <path id="cable-pulse-${secSafeIp}" d="${d}" fill="none" stroke="url(#cableGrad)" stroke-width="2.2" stroke-dasharray="10 22" class="cluster-cable-pulse" filter="url(#cableGlow)" />
                    <circle id="cable-dot-${secSafeIp}" cx="${targetX}" cy="61" r="3.5" fill="#38bdf8" filter="url(#cableGlow)" />
                `;
                badgesHtml += `<div id="cable-bw-${secSafeIp}" style="position:absolute; left:${pctX.toFixed(2)}%; bottom:6px; transform:translateX(-50%); background:#0f172a; border:1px solid rgba(56,189,248,0.45); color:#fbbf24; font-size:9px; font-weight:800; font-family:monospace; padding:1px 6px; border-radius:99px; white-space:nowrap; box-shadow:0 2px 8px rgba(0,0,0,0.55);">•</div>`;
            });
            svgWrap.innerHTML = `
                <svg viewBox="0 0 1000 64" preserveAspectRatio="none" style="width:100%; height:64px; display:block;">
                    <defs>
                        <linearGradient id="cableGrad" x1="0%" y1="0%" x2="0%" y2="100%">
                            <stop offset="0%" stop-color="#34d399" />
                            <stop offset="100%" stop-color="#38bdf8" />
                        </linearGradient>
                        <filter id="cableGlow" x="-20%" y="-20%" width="140%" height="140%">
                            <feGaussianBlur stdDeviation="2.5" result="blur" />
                            <feMerge><feMergeNode in="blur" /><feMergeNode in="SourceGraphic" /></feMerge>
                        </filter>
                    </defs>
                    <circle cx="500" cy="3" r="4" fill="#34d399" filter="url(#cableGlow)" />
                    ${pathsHtml}
                </svg>
                ${badgesHtml}
            `;
            grid.appendChild(svgWrap);

            // 3. Bottom Row: Adaptive Secondary Worker Nodes Grid (Compact variant automatically when >= 4 cols)
            const isCompactCards = colsPerRow >= 4;
            const secGrid = document.createElement('div');
            secGrid.style.cssText = `display:grid; grid-template-columns:repeat(${colsPerRow}, minmax(0, 1fr)); gap:${isCompactCards ? '8px' : '10px'};`;
            secondaryNodes.forEach(node => {
                const refs = buildClusterDetailCard(node, isCompactCards);
                clusterDetailCardRefs[node.ip] = refs;
                secGrid.appendChild(refs.root);
            });
            grid.appendChild(secGrid);
        }

        // 4. Physical Host SMART Disk Health Monitor Strip (Tier-2 Early Warning)
        const smartWrap = document.createElement('div');
        smartWrap.id = 'cluster-smart-strip';
        smartWrap.className = 'health-card';
        smartWrap.style.cssText = 'margin-top:12px; padding:10px 14px; background:rgba(15,23,42,0.86); border:1px solid rgba(148,163,184,0.22);';
        grid.appendChild(smartWrap);
    }
    nodes.forEach(node => patchClusterDetailCard(node));
    patchGatewayTelemetryUI();
    renderSmartDiskHealthStrip();
}

function refreshOtherClusterNodes(presetId, nodes, activeIp) {
    refreshGatewayNodeHealth();
    refreshSmartDiskHealth(false);
    if (!nodes || nodes.length <= 1) return;
    nodes.forEach(node => {
        if (node.ip === activeIp) return;
        const targetNodeIp = node.role === 'primary' ? '' : node.ip;
        fetch(buildServerHealthUrl(presetId, targetNodeIp))
            .then(r => r.json())
            .then(nodeRes => {
                if (nodeRes && nodeRes.success) {
                    updateClusterSummaryFromResponse(nodeRes);
                } else {
                    clusterNodeSummaries[node.ip] = {
                        loading: false,
                        ok: false,
                        role: node.role,
                        nodeId: node.ip,
                        cpuPct: 0,
                        ramPct: 0,
                        workersOnline: 0,
                        workersTotal: 0,
                        fullRes: null
                    };
                }
                scheduleClusterStripUpdate(nodes, activeIp);
                scheduleClusterDetailPatch(node);
            })
            .catch(() => {
                clusterNodeSummaries[node.ip] = {
                    loading: false,
                    ok: false,
                    role: node.role,
                    nodeId: node.ip,
                    cpuPct: 0,
                    ramPct: 0,
                    workersOnline: 0,
                    workersTotal: 0,
                    fullRes: null
                };
                scheduleClusterStripUpdate(nodes, activeIp);
                scheduleClusterDetailPatch(node);
            });
    });
}

function updateHealthRecordBtn() {
    const btn = document.getElementById('health-record-btn');
    if (!btn) return;
    if (isHealthRecording) {
        btn.innerHTML = `⏹️ Stop Rekam (${healthRecordedRows.length})`;
        btn.style.borderColor = 'rgba(239,68,68,0.75)';
        btn.style.background = 'rgba(239,68,68,0.18)';
        btn.style.color = '#fecaca';
    } else {
        btn.innerHTML = `⏺️ Rekam Log (${healthRecordedRows.length})`;
        btn.style.borderColor = 'rgba(248,113,113,0.4)';
        btn.style.background = '';
        btn.style.color = '#fca5a5';
    }
}

function toggleHealthRecording() {
    isHealthRecording = !isHealthRecording;
    if (isHealthRecording && healthRecordedRows.length === 0) {
        refreshHealthMatrixUI(true);
    }
    updateHealthRecordBtn();
}

function recordHealthSnapshot(res) {
    if (!isHealthRecording || !res || !res.success) return;
    const workers = res.pm2_workers || [];
    const apis = workers.filter(w => (w.name || '').includes('absenta-api'));
    const apiOnline = apis.filter(w => w.status === 'online').length;
    const apiRestarts = apis.reduce((s, w) => s + (w.restarts || 0), 0);
    const apiCpu = apis.reduce((s, w) => s + (w.cpu_percent || 0), 0);
    const apiMemMb = apis.reduce((s, w) => s + (w.memory_mb || 0), 0);
    const ram = res.ram || {};
    const load = res.load_avg || {};
    const redis = res.redis || {};
    const pg = res.postgres || {};
    const tcp = res.tcp || {};

    if (healthRecordedRows.length >= MAX_HEALTH_RECORD_ROWS) {
        healthRecordedRows.shift();
    }

    healthRecordedRows.push({
        timestamp: new Date().toISOString(),
        server_ip: res.server_ip || '',
        http_code: res.backend_http_code || '000',
        load_1m: load.m1 || 0,
        load_5m: load.m5 || 0,
        ram_used_mb: ram.used_mb || 0,
        ram_total_mb: ram.total_mb || 0,
        api_online: apiOnline,
        api_restarts: apiRestarts,
        api_cpu_pct: apiCpu,
        api_mem_mb: apiMemMb,
        redis_clients: redis.clients || 0,
        redis_mem_mb: redis.mem_mb || 0,
        redis_hit_pct: redis.hit_pct ?? 100,
        pg_active: pg.active || 0,
        pg_idle_tx: pg.idle_tx || 0,
        pg_waiting: pg.waiting || 0,
        tcp_web_estab: tcp.web_estab || 0,
        tcp_api_estab: tcp.api_estab || 0
    });
    updateHealthRecordBtn();
}

function exportHealthCsv() {
    if (healthRecordedRows.length === 0) {
        alert('Belum ada data terekam. Klik "⏺️ Rekam Log" terlebih dahulu selama simulasi berlangsung.');
        return;
    }
    const headers = Object.keys(healthRecordedRows[0]);
    const lines = [
        headers.join(','),
        ...healthRecordedRows.map(row => headers.map(h => JSON.stringify(row[h] ?? '')).join(','))
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const ts = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.href = url;
    a.download = `absenta-health-simulasi-${ts}.csv`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
}

function startHealthAutoRefresh() {
    stopHealthAutoRefresh();
    updateHealthAutoRefreshBtn();
    if (isHealthAutoRefreshEnabled) {
        const intervalMs = clusterDetailMode ? 3000 : 15000;
        healthAutoRefreshInterval = setInterval(() => {
            if (document.hidden || isHealthRefreshing) return;
            const healthContainer = document.getElementById('health-view-container');
            if (healthContainer && healthContainer.style.display !== 'none') {
                refreshHealthMatrixUI(true); // true = silent refresh without flashing loader
            } else {
                stopHealthAutoRefresh();
            }
        }, intervalMs);
    }
}

function stopHealthAutoRefresh() {
    if (healthAutoRefreshInterval) {
        clearInterval(healthAutoRefreshInterval);
        healthAutoRefreshInterval = null;
    }
}

function updateHealthAutoRefreshBtn() {
    const btn = document.getElementById('health-auto-refresh-toggle-btn');
    if (!btn) return;
    if (!isHealthAutoRefreshEnabled) {
        btn.innerHTML = '⏸️ Auto-Refresh (Paused)';
        btn.style.borderColor = 'rgba(239,68,68,0.4)';
        btn.style.color = '#f87171';
    } else {
        const sec = clusterDetailMode ? 3 : 15;
        btn.innerHTML = `🟢 Auto-Refresh (Live ${sec}s)`;
        btn.style.borderColor = 'rgba(52,211,153,0.4)';
        btn.style.color = '#34d399';
    }
}

function toggleHealthAutoRefresh() {
    isHealthAutoRefreshEnabled = !isHealthAutoRefreshEnabled;
    updateHealthAutoRefreshBtn();
    if (isHealthAutoRefreshEnabled) {
        startHealthAutoRefresh();
        refreshHealthMatrixUI();
    } else {
        stopHealthAutoRefresh();
    }
}

function getInfraThresholdDisplay(pg, tcp, redis) {
    const active = pg.active || 0;
    const pooled = pg.idle_pool || 0;
    const maxConn = pg.max_conn || 300;
    const totalUsed = active + pooled;
    const poolPct = maxConn > 0 ? Math.round((totalUsed / maxConn) * 100) : 0;

    const pgActiveColor = active >= 30 ? '#f87171' : active >= 15 ? '#fbbf24' : '#34d399';
    const pgPoolColor = poolPct >= 85 ? '#f87171' : poolPct >= 60 ? '#fbbf24' : '#34d399';
    const pgSubColor = (pg.waiting > 0 || pg.idle_tx > 5) ? '#f87171' : (pg.idle_tx > 0 || poolPct >= 60) ? '#fbbf24' : '#34d399';

    const webColor = tcp.web_estab >= 1500 ? '#f87171' : tcp.web_estab >= 500 ? '#fbbf24' : '#34d399';
    const apiColor = tcp.api_estab >= 1500 ? '#f87171' : tcp.api_estab >= 500 ? '#fbbf24' : '#34d399';

    return {
        redisHitColor: redis.hit_pct >= 80 ? '#34d399' : redis.hit_pct >= 45 ? '#fbbf24' : '#f87171',
        pgValHtml: `<span style="color:${pgActiveColor};">${active}</span> <span style="font-size: 11px; font-weight: 500; color: var(--text-muted);">active</span> <span style="font-size: 12px; color: ${pgPoolColor};">/ ${pooled} pooled</span>`,
        pgSubColor,
        pgSubText: `Max: ${maxConn} (${poolPct}%) • Idle Tx: ${pg.idle_tx || 0} • Wait: ${pg.waiting || 0}`,
        tcpValHtml: `<span style="color:${webColor};">${tcp.web_estab || 0}</span> <span style="font-size: 11px; font-weight: 500; color: var(--text-muted);">Web</span> / <span style="color:${apiColor};">${tcp.api_estab || 0}</span> <span style="font-size: 11px; font-weight: 500; color: var(--text-muted);">API</span>`
    };
}

function updateHealthFullscreenBtn(isFullscreen) {
    const btn = document.getElementById('health-fullscreen-btn');
    if (btn) {
        btn.innerHTML = isFullscreen ? '❎ Keluar Fullscreen' : '🖥️ Fokus Fullscreen';
        btn.style.borderColor = isFullscreen ? 'rgba(248,113,113,0.5)' : 'rgba(139,92,246,0.45)';
        btn.style.color = isFullscreen ? '#fca5a5' : '#c4b5fd';
    }
}

function toggleHealthFullscreen() {
    const isCurrentlyFocus = document.body.classList.contains('health-fullscreen-focus');
    if (!isCurrentlyFocus) {
        document.body.classList.add('health-fullscreen-focus');
        updateHealthFullscreenBtn(true);
        if (document.documentElement.requestFullscreen && !document.fullscreenElement) {
            document.documentElement.requestFullscreen().catch(() => {});
        }
    } else {
        document.body.classList.remove('health-fullscreen-focus');
        updateHealthFullscreenBtn(false);
        if (document.fullscreenElement && document.exitFullscreen) {
            document.exitFullscreen().catch(() => {});
        }
    }
}

document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement && document.body.classList.contains('health-fullscreen-focus')) {
        document.body.classList.remove('health-fullscreen-focus');
        updateHealthFullscreenBtn(false);
    }
});

function renderSvgDonut(percent, color, size = 95, strokeWidth = 9, label = '', sublabel = '', domId = '') {
    const radius = (size - strokeWidth) / 2;
    const circumference = 2 * Math.PI * radius;
    const offset = circumference - (Math.min(100, Math.max(0, percent)) / 100) * circumference;
    const wrapId = domId ? `id="${domId}"` : '';
    const subId = domId ? `id="${domId}-sub"` : '';

    return `
        <div ${wrapId} style="position: relative; width: ${size}px; height: ${size}px; margin: 0 auto;">
            <svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}" style="transform: rotate(-90deg);">
                <circle cx="${size/2}" cy="${size/2}" r="${radius}" stroke="rgba(255,255,255,0.06)" stroke-width="${strokeWidth}" fill="transparent" />
                <circle class="donut-ring" cx="${size/2}" cy="${size/2}" r="${radius}" stroke="${color}" stroke-width="${strokeWidth}" fill="transparent"
                    stroke-dasharray="${circumference}" stroke-dashoffset="${offset}" stroke-linecap="round" style="transition: stroke-dashoffset 0.8s ease;" />
            </svg>
            <div style="position: absolute; top: 0; left: 0; width: 100%; height: 100%; display: flex; flex-direction: column; justify-content: center; align-items: center; text-align: center;">
                <div class="donut-pct" style="font-size: 15px; font-weight: 800; color: #fff; line-height: 1.1;">${percent}%</div>
                ${label ? `<div ${subId} style="font-size: 9px; font-weight: 600; color: var(--text-muted); margin-top: 2px;">${label}</div>` : ''}
                ${sublabel ? `<div style="font-size: 8px; color: rgba(255,255,255,0.5);">${sublabel}</div>` : ''}
            </div>
        </div>
    `;
}

function refreshHealthMatrixUI(isSilent = false) {
    const select = document.getElementById('health-target-preset');
    const display = document.getElementById('health-matrix-display');
    if (!select || !display) return;

    const presetId = select.value;
    if (presetId !== lastHealthPresetId) {
        lastHealthPresetId = presetId;
        selectedClusterNodeIp = '';
        cachedPrimaryLbUpstreams = '';
        cachedPrimaryIp = '';
        clusterNodeSummaries = {};
        clearClusterDetailCache();
        display.removeAttribute('data-health-rendered');
    }

    // If already rendered and this is a silent auto-refresh, use seamless DOM patch
    if (isSilent && display.getAttribute('data-health-rendered') === '1') {
        fetch(buildServerHealthUrl(presetId, selectedClusterNodeIp))
        .then(r => r.json())
        .then(res => {
            if (res.success) {
                updateClusterSummaryFromResponse(res);
                applySeamlessHealthUpdate(res);
                const nodes = parseLbUpstreamNodes(cachedPrimaryLbUpstreams, cachedPrimaryIp || res.server_ip);
                if (nodes.length > 1) {
                    scheduleClusterStripUpdate(nodes, res.server_ip);
                    if (clusterDetailMode) {
                        ensureClusterDetailGrid(nodes);
                    }
                    refreshOtherClusterNodes(presetId, nodes, res.server_ip);
                }
            }
        })
        .catch(() => {});
        return;
    }

    if (!isSilent) {
        display.innerHTML = '<div style="color: #6ee7b7; font-family: monospace; text-align: center; padding: 30px;">⏳ Memindai kesehatan Caddy, PM2 workers, dan sistem...</div>';
    }

    fetch(buildServerHealthUrl(presetId, selectedClusterNodeIp))
    .then(r => r.json())
    .then(res => {
        if (!res.success) {
            if (!isSilent) {
                display.innerHTML = `<div style="color: #f87171; text-align: center; padding: 30px;">❌ Gagal memuat diagnosa health: ${res.message}</div>`;
            }
            return;
        }

        const caddy = res.caddy || {};
        const cluster = res.cluster || { role: 'primary', node_id: 'absenta-node-1' };
        const isSecondaryNode = cluster.role === 'secondary' || cluster.role === 'api-only';
        if (!selectedClusterNodeIp && !isSecondaryNode) {
            cachedPrimaryIp = res.server_ip || '';
            cachedPrimaryLbUpstreams = cluster.lb_upstreams || '';
        }
        updateClusterSummaryFromResponse(res);
        const clusterNodes = parseLbUpstreamNodes(cachedPrimaryLbUpstreams, cachedPrimaryIp || res.server_ip);
        const workers = res.pm2_workers || [];
        const ram = res.ram || {};
        const disk = res.disk || {};
        const cpu = res.cpu || {};

        let html = '';

        // SECTION 0: CLUSTER TOPOLOGY & NODE ROLE BANNER
        const roleBadgeHtml = isSecondaryNode
            ? '<span style="background: rgba(56,189,248,0.18); border: 1px solid rgba(56,189,248,0.45); color: #38bdf8; padding: 3px 8px; border-radius: 6px; font-weight: 700; font-size: 10.5px;">⚡ SECONDARY API WORKER (SCALE-OUT NODE)</span>'
            : '<span style="background: rgba(16,185,129,0.18); border: 1px solid rgba(16,185,129,0.45); color: #34d399; padding: 3px 8px; border-radius: 6px; font-weight: 700; font-size: 10.5px;">👑 PRIMARY EDGE &amp; STATE NODE</span>';

        const apiLeaderText = cluster.current_api_leader || 'Menunggu...';
        const waLeaderText = cluster.current_wa_leader || (isSecondaryNode ? 'Dikelola Primary Node' : 'Standby');
        const lbUpstreamsText = isSecondaryNode
            ? 'Diteruskan dari Primary Edge Caddy'
            : (cluster.lb_upstreams || '127.0.0.1:3003');
        const zombies = res.zombies || { count: 0, ram_mb: 0, samples: [] };
        const zombiePillHtml = zombies.count > 0
            ? `<button type="button" onclick="restartServiceUI('reap_zombies')" title="Klik untuk mematikan proses Node zombie & membersihkan skrip /tmp" style="background:rgba(239,68,68,0.18);border:1px solid rgba(239,68,68,0.5);color:#fca5a5;padding:3px 9px;border-radius:6px;font-size:10.5px;font-weight:700;cursor:pointer;">🧹 Bersihkan ${zombies.count} Zombie (${zombies.ram_mb} MB)</button>`
            : `<button type="button" onclick="restartServiceUI('reap_zombies')" title="Klik untuk menjalankan pembersihan manual proses Node zombie & skrip /tmp" style="background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.35);color:#34d399;padding:3px 9px;border-radius:6px;font-size:10.5px;font-weight:700;cursor:pointer;">🧹 Zombie: 0 (Bersihkan)</button>`;

        html += `
            <div class="health-card" style="padding: 10px 14px; margin-bottom: 10px; display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 10px; border-left: 3px solid ${isSecondaryNode ? '#38bdf8' : '#34d399'};">
                <div style="display: flex; align-items: center; gap: 10px; flex-wrap: wrap;">
                    ${roleBadgeHtml}
                    <span style="font-size: 11.5px; color: #fff; font-weight: 600;">Node ID: <code id="cluster-node-id" style="color: #a78bfa;">${cluster.node_id || 'absenta-node-1'}</code> <span style="color: var(--text-muted);">(${res.server_ip || '127.0.0.1'})</span></span>
                </div>
                <div style="display: flex; gap: 14px; flex-wrap: wrap; align-items: center; font-size: 10.5px; color: var(--text-muted);">
                    <div>👑 API Leader: <code id="cluster-api-leader" style="color: #34d399;">${apiLeaderText}</code></div>
                    <div>📱 WA Leader: <code id="cluster-wa-leader" style="color: #38bdf8;">${waLeaderText}</code></div>
                    <div>⚖️ LB Upstreams: <code id="cluster-lb-upstreams" style="color: #fbbf24;">${lbUpstreamsText}</code></div>
                    <div id="cluster-zombie-wrap">${zombiePillHtml}</div>
                    <button type="button" onclick="restartServiceUI('expand_disk')" title="Perluas partisi LVM root ke sisa ruang disk kosong secara online (tanpa reboot)" style="background:rgba(251,191,36,0.14);border:1px solid rgba(251,191,36,0.45);color:#fbbf24;padding:3px 9px;border-radius:6px;font-size:10.5px;font-weight:700;cursor:pointer;">💾 Perluas Disk LVM</button>
                </div>
            </div>
        `;

        if (clusterNodes.length > 1) {
            const toggleBtnStyle = clusterDetailMode
                ? 'background:rgba(167,139,250,0.22);border:1px solid rgba(167,139,250,0.6);color:#ddd6fe;'
                : 'background:rgba(255,255,255,0.05);border:1px solid rgba(255,255,255,0.15);color:#cbd5e1;';
            const stripDisplay = clusterDetailMode ? 'none' : 'grid';
            const stripSubtitle = clusterDetailMode
                ? `<div style="font-size:10px; color:var(--text-muted);">Mode detail semua node aktif — klik <b style="color:#ddd6fe;">🔍 Fokus 1 Node</b> untuk kembali ke ringkasan</div>`
                : `<div style="font-size:10px; color:var(--text-muted);">Klik kartu node untuk inspeksi &amp; kontrol PM2 langsung dalam 1 layar</div>`;
            html += `
                <div class="health-card" style="padding: 10px 14px; margin-bottom: 12px; border-left: 3px solid #fbbf24;">
                    <div style="display:flex; justify-content:space-between; align-items:center; margin-bottom:${clusterDetailMode ? '0' : '8px'}; flex-wrap:wrap; gap:6px;">
                        <div style="display:flex; align-items:center; gap:10px; flex-wrap:wrap;">
                            <div style="font-size:11.5px; font-weight:700; color:#fff;">🌐 Multi-Node Cluster Overview (${clusterNodes.length} Server Load-Balanced)</div>
                            <button type="button" onclick="toggleClusterDetailMode()" title="Tampilkan/sembunyikan metrik detail semua node sekaligus" style="${toggleBtnStyle} padding:3px 10px; border-radius:6px; font-size:10.5px; font-weight:700; cursor:pointer;">
                                ${clusterDetailMode ? '🔍 Fokus 1 Node' : '📊 Semua Node Detail'}
                            </button>
                        </div>
                        ${stripSubtitle}
                    </div>
                    <div id="cluster-nodes-grid" style="display:${stripDisplay}; grid-template-columns:repeat(auto-fit, minmax(220px, 1fr)); gap:10px;">
                        ${renderClusterNodesStripInner(clusterNodes, res.server_ip)}
                    </div>
                </div>
            `;
        }

        if (!clusterDetailMode || clusterNodes.length <= 1) {
        // Calculate Worker Online Rate %
        const onlineWorkersCount = workers.filter(w => w.status === 'online').length;
        const workerHealthPct = workers.length > 0 ? Math.round((onlineWorkersCount / workers.length) * 100) : 100;

        // RAM, Disk, & CPU %
        const ramPct = ram.total_mb > 0 ? Math.round((ram.used_mb / ram.total_mb) * 100) : 0;
        const diskPct = parseInt(disk.usage_pct || '0', 10);
        const cpuPct = Math.min(100, Math.max(0, cpu.usage_pct || 0));

        // SECTION 1: VISUAL DONUT & PIE CHARTS MINI GRID (1 ROW 5 COLUMNS ON DESKTOP)
        html += '<div class="health-kpi-grid">';

        // 1. Worker Health Donut Chart
        const workerColor = workerHealthPct === 100 ? '#34d399' : workerHealthPct > 70 ? '#fbbf24' : '#f87171';
        html += `
            <div class="health-card" style="text-align: center; display: flex; flex-direction: column; justify-content: space-between; padding: 10px;">
                <div style="font-weight: 700; font-size: 12px; color: #fff; margin-bottom: 6px;">⚙️ Worker Services</div>
                ${renderSvgDonut(workerHealthPct, workerColor, 76, 8, `${onlineWorkersCount}/${workers.length} Online`, '', 'donut-worker')}
                <div style="font-size: 10px; color: var(--text-muted); margin-top: 6px;">
                    Worker PM2 Daemon
                </div>
            </div>
        `;

        // 2. Total CPU Usage Donut Chart
        const cpuColor = cpuPct < 60 ? '#f59e0b' : cpuPct < 85 ? '#fbbf24' : '#f87171';
        html += `
            <div class="health-card" style="text-align: center; display: flex; flex-direction: column; justify-content: space-between; padding: 10px;">
                <div style="font-weight: 700; font-size: 12px; color: #fff; margin-bottom: 6px;">⚡ Total CPU Load</div>
                ${renderSvgDonut(cpuPct, cpuColor, 76, 8, `${cpuPct}% CPU`, 'Processor', 'donut-cpu')}
                <div style="font-size: 10px; color: var(--text-muted); margin-top: 6px;">
                    Beban System
                </div>
            </div>
        `;

        // 3. RAM Memory Donut Chart
        const ramColor = ramPct < 70 ? '#60a5fa' : ramPct < 90 ? '#fbbf24' : '#f87171';
        html += `
            <div class="health-card" style="text-align: center; display: flex; flex-direction: column; justify-content: space-between; padding: 10px;">
                <div style="font-weight: 700; font-size: 12px; color: #fff; margin-bottom: 6px;">💾 RAM Memory</div>
                ${renderSvgDonut(ramPct, ramColor, 76, 8, `${ram.used_mb || 0} MB`, `Bebas: ${ram.free_mb || 0} MB`, 'donut-ram')}
                <div style="font-size: 10px; color: var(--text-muted); margin-top: 6px;">
                    Total: ${ram.total_mb || 0} MB
                </div>
            </div>
        `;

        // 4. Disk Storage Donut Chart
        const diskColor = diskPct < 75 ? '#a78bfa' : diskPct < 90 ? '#fbbf24' : '#f87171';
        html += `
            <div class="health-card" style="text-align: center; display: flex; flex-direction: column; justify-content: space-between; padding: 10px;">
                <div style="font-weight: 700; font-size: 12px; color: #fff; margin-bottom: 6px;">💽 Disk Root</div>
                ${renderSvgDonut(diskPct, diskColor, 76, 8, `${diskPct}% Terpakai`, 'Partisi Root', 'donut-disk')}
                <div style="font-size: 10px; color: var(--text-muted); margin-top: 6px;">
                    Status: <span style="color:#34d399; font-weight: 600;">Healthy</span>
                </div>
            </div>
        `;

        // 5. Reverse Proxy Caddy Control Card (Cluster-Role Aware)
        const caddyBadge = isSecondaryNode
            ? '<span class="badge badge-info" style="font-size:9.5px; padding: 2px 6px; background: rgba(56,189,248,0.2); color: #38bdf8;">🔗 PRIMARY LB</span>'
            : (caddy.active ? '<span class="badge badge-success" style="font-size:9.5px; padding: 2px 6px;">● RUNNING</span>' : '<span class="badge badge-error" style="font-size:9.5px; padding: 2px 6px;">🔴 DOWN</span>');
        // Backend HTTP code: 2xx/3xx/401/403 = Online, 000 = Offline, 5xx = Error
        const _bhc = res.backend_http_code || '000';
        const _bhcNum = parseInt(_bhc, 10);
        let backendStatusHtml;
        if (_bhc === '200') backendStatusHtml = '<span style="color:#34d399;font-weight:600;">✅ HTTP 200 OK</span>';
        else if (_bhcNum === 401 || _bhcNum === 403) backendStatusHtml = '<span style="color:#34d399;">✅ HTTP ' + _bhc + ' (Online)</span>';
        else if (_bhcNum >= 200 && _bhcNum < 400) backendStatusHtml = '<span style="color:#34d399;">✅ HTTP ' + _bhc + '</span>';
        else if (_bhc === '000') backendStatusHtml = '<span style="color:#f87171;">❌ Tidak Terjangkau</span>';
        else if (_bhcNum >= 500) backendStatusHtml = '<span style="color:#f87171;">🔴 HTTP ' + _bhc + ' (Error)</span>';
        else backendStatusHtml = '<span style="color:#fbbf24;">⚠️ HTTP ' + _bhc + '</span>';
        html += `
            <div class="health-card" style="padding: 10px 12px; display: flex; flex-direction: column; justify-content: space-between;">
                <div>
                    <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px;">
                        <div style="font-weight: 700; font-size: 12px; color: #fff;">🛡️ ${isSecondaryNode ? 'Ingress Edge' : 'Proxy Caddy'}</div>
                        ${caddyBadge}
                    </div>
                    <div style="font-size: 10.5px; color: var(--text-muted); line-height: 1.5; margin-bottom: 6px;">
                        <div>Listener: ${isSecondaryNode ? '<span style="color:#38bdf8;">🔗 Via Primary Node</span>' : (caddy.ports_bound ? '<span style="color:#34d399;">✅ 80 & 443</span>' : '<span style="color:#fbbf24;">⚠️ Active</span>')}</div>
                        <div>Backend: ${backendStatusHtml}</div>
                    </div>
                </div>
                ${isSecondaryNode
                    ? '<div style="font-size: 9.5px; color: #38bdf8; text-align: center; padding: 4px; background: rgba(56,189,248,0.08); border-radius: 6px;">Trafik di-load balance dari Primary Edge</div>'
                    : '<button class="btn btn-secondary" style="width: 100%; justify-content: center; padding: 5px 8px; font-size: 10.5px; border-color: rgba(52,211,153,0.4); color: #34d399;" onclick="restartServiceUI(\'caddy\')">🔄 Restart Caddy</button>'}
            </div>
        `;

        html += '</div>'; // end top grid

        // SECTION 1B: PLATFORM INFRASTRUCTURE METRICS (LOAD AVG, REDIS, POSTGRESQL, TCP)
        const load = res.load_avg || { m1: 0, m5: 0, m15: 0 };
        const redis = res.redis || { online: false, clients: 0, mem_mb: 0, hit_pct: 100 };
        const pg = res.postgres || { active: 0, idle_pool: 0, idle_tx: 0, waiting: 0, max_conn: 300 };
        const tcp = res.tcp || { api_estab: 0, web_estab: 0 };
        const infraStyle = getInfraThresholdDisplay(pg, tcp, redis);

        html += `
            <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 10px; margin-bottom: 12px;">
                <div class="health-card" style="padding: 10px 14px;">
                    <div style="font-size: 11px; font-weight: 700; color: #fff; margin-bottom: 4px;">⚡ Linux Load Average</div>
                    <div id="infra-load-val" style="font-family: monospace; font-size: 15px; font-weight: 800; color: ${load.m1 > 8 ? '#f87171' : load.m1 > 4 ? '#fbbf24' : '#34d399'};">${load.m1} <span style="font-size: 11px; font-weight: 500; color: var(--text-muted);">/ ${load.m5} / ${load.m15}</span></div>
                    <div style="font-size: 10px; color: var(--text-muted); margin-top: 2px;">1m / 5m / 15m</div>
                </div>
                <div class="health-card" style="padding: 10px 14px;">
                    <div style="font-size: 11px; font-weight: 700; color: #fff; margin-bottom: 4px;">🧠 Redis Cache CBT</div>
                    <div id="infra-redis-val" style="font-family: monospace; font-size: 15px; font-weight: 800; color: ${infraStyle.redisHitColor};">${redis.hit_pct}% <span style="font-size: 11px; font-weight: 500; color: var(--text-muted);">Hit</span></div>
                    <div id="infra-redis-sub" style="font-size: 10px; color: var(--text-muted); margin-top: 2px;">${redis.clients} klien • ${redis.mem_mb} MB RAM</div>
                </div>
                <div class="health-card" style="padding: 10px 14px;">
                    <div style="font-size: 11px; font-weight: 700; color: #fff; margin-bottom: 4px;">🐘 PostgreSQL Pool</div>
                    <div id="infra-pg-val" style="font-family: monospace; font-size: 15px; font-weight: 800;">${infraStyle.pgValHtml}</div>
                    <div id="infra-pg-sub" style="font-size: 10px; color: ${infraStyle.pgSubColor}; margin-top: 2px;">${infraStyle.pgSubText}</div>
                </div>
                <div class="health-card" style="padding: 10px 14px;">
                    <div style="font-size: 11px; font-weight: 700; color: #fff; margin-bottom: 4px;">🌐 Koneksi TCP Aktif</div>
                    <div id="infra-tcp-val" style="font-family: monospace; font-size: 15px; font-weight: 800;">${infraStyle.tcpValHtml}</div>
                    <div style="font-size: 10px; color: var(--text-muted); margin-top: 2px;">ESTABLISHED (:80/443 &amp; :3003)</div>
                </div>
            </div>
        `;

        // SECTION 2: 2-COLUMN ADAPTIVE SPLIT GRID (LEFT: RAM WORKER BARS | RIGHT: PM2 MATRIX TABLE)
        html += '<div class="health-split-grid">';

        // LEFT COLUMN: WORKER MEMORY ALLOCATION BAR GRAPH CHART
        if (workers.length > 0) {
            const totalRamMb = ram.total_mb > 0 ? ram.total_mb : 11921;
            const maxScaleMb = Math.max(1500, Math.max(...workers.map(w => w.memory_mb || 0)));

            html += `
                <div class="health-card" style="padding: 14px 16px; display: flex; flex-direction: column; justify-content: space-between;">
                    <div>
                        <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; flex-wrap: wrap; gap: 6px;">
                            <div>
                                <h3 style="font-size: 14px; font-weight: 700; color: #fff; margin: 0;">📊 Alokasi RAM Worker</h3>
                                <p style="font-size: 10.5px; color: var(--text-muted); margin: 2px 0 0 0;">Batas: ${maxScaleMb} MB | Total: ${totalRamMb} MB ${isSecondaryNode ? '• <span style="color:#38bdf8;">API-Only Worker Node</span>' : ''}</p>
                            </div>
                            <div style="font-size: 10px; display: flex; gap: 8px; flex-wrap: wrap;">
                                <span style="color: #34d399;">🟢 &lt;500MB</span>
                                <span style="color: #fbbf24;">🟡 &gt;500MB</span>
                                <span style="color: #f87171;">🔴 &gt;1GB</span>
                            </div>
                        </div>
                        <div style="display: flex; flex-direction: column; gap: 8px;">
            `;

            workers.forEach(w => {
                const memMb = w.memory_mb || 0;
                const barWidthPct = Math.min(100, Math.round((memMb / maxScaleMb) * 100));
                const sysRamPct = (Math.round((memMb / totalRamMb) * 1000) / 10).toFixed(1);

                let statusDot = '🟢';
                let barColor = '#34d399';
                if (memMb > 1000) {
                    statusDot = '🔴';
                    barColor = '#f87171';
                } else if (memMb > 500) {
                    statusDot = '🟡';
                    barColor = '#fbbf24';
                } else {
                    barColor = '#34d399';
                }

                html += `
                    <div>
                        <div style="display: flex; justify-content: space-between; font-size: 11.5px; margin-bottom: 3px;">
                            <span style="color: #fff; font-weight: 600;">${w.name} <span style="color: var(--text-muted); font-size: 10.5px;">(#${w.pm_id})</span></span>
                            <span id="bar-lbl-${w.pm_id}" style="font-family: monospace; font-weight: 600;">
                                <span style="color: #fff;">${memMb} MB</span> 
                                <span style="color: var(--text-muted); font-weight: 400; font-size: 10.5px;">(${sysRamPct}%)</span>
                                &nbsp;${statusDot}
                            </span>
                        </div>
                        <div style="background: rgba(255,255,255,0.06); height: 6px; border-radius: 4px; overflow: hidden;">
                            <div id="bar-${w.pm_id}" style="width: ${barWidthPct}%; background: ${barColor}; height: 100%; border-radius: 4px; transition: width 0.6s ease;"></div>
                        </div>
                    </div>
                `;
            });

            html += `
                        </div>
                        ${isSecondaryNode ? `<div style="margin-top: 10px; padding: 6px 10px; border-radius: 6px; background: rgba(56,189,248,0.08); border: 1px dashed rgba(56,189,248,0.3); font-size: 10px; color: #93c5fd;">ℹ️ Pada <b>Secondary API Worker Node</b>, hanya <code>absenta-api:3003</code> yang dijalankan agar 100% RAM &amp; CPU didedikasikan untuk melayani HTTP/WebSocket. Layanan <code>absenta-redis</code>, <code>absenta-wa-service</code>, dan <code>absenta-web:5175</code> terpusat di Primary Node.</div>` : ''}
                    </div>
                </div>
            `;
        }

        // RIGHT COLUMN: PM2 PROCESSES HEALTH MATRIX TABLE
        html += `
            <div class="health-card" style="padding: 14px 16px;">
                <div style="display: flex; justify-content: space-between; align-items: center; margin-bottom: 10px; flex-wrap: wrap; gap: 8px;">
                    <div>
                        <h3 style="font-size: 14px; font-weight: 700; color: #fff; margin: 0;">⚙️ Matrix PM2 Worker (${workers.length} Layanan)</h3>
                        <p style="font-size: 10.5px; color: var(--text-muted); margin: 2px 0 0 0;">Status kesehatan real-time worker backend/frontend</p>
                    </div>
                    <div style="display: flex; gap: 6px; flex-wrap: wrap;">
                        <button class="btn btn-secondary" style="padding: 5px 9px; font-size: 10.5px; border-color: rgba(167,139,250,0.4); color: #a78bfa;" onclick="restartServiceUI('all')">⚡ Restart Semua</button>
                        <button class="btn btn-secondary" style="padding: 5px 9px; font-size: 10.5px; border-color: rgba(251,191,36,0.4); color: #fbbf24;" onclick="restartServiceUI('stop_all')">⏹️ Stop</button>
                        <button class="btn btn-secondary" style="padding: 5px 9px; font-size: 10.5px; border-color: rgba(248,113,113,0.4); color: #f87171;" onclick="restartServiceUI('delete_all')">🗑️ Delete</button>
                        <button class="btn btn-secondary" style="padding: 5px 9px; font-size: 10.5px; border-color: rgba(52,211,153,0.4); color: #34d399;" onclick="restartServiceUI('reset_all')">🧹 Reset</button>
                    </div>
                </div>
        `;

        if (workers.length === 0) {
            html += '<div style="color: var(--text-muted); text-align: center; padding: 20px;">Tidak ada proses PM2 yang berjalan di server ini.</div>';
        } else {
            html += `
                <div style="overflow-x: auto;">
                    <table class="health-pm2-table">
                        <thead>
                            <tr>
                                <th>Worker</th>
                                <th>ID</th>
                                <th>Status</th>
                                <th>CPU</th>
                                <th>RAM</th>
                                <th>Rst (Crash)</th>
                                <th>Uptime</th>
                                <th style="text-align: right;">Aksi</th>
                            </tr>
                        </thead>
                        <tbody>
            `;

            workers.forEach(w => {
                const isOnline = w.status === 'online';
                const statusBadge = isOnline ? '<span style="background: rgba(16,185,129,0.2); color: #34d399; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 10px;">🟢 ONLINE</span>' :
                                    w.status === 'stopped' ? '<span style="background: rgba(239,68,68,0.2); color: #f87171; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 10px;">🔴 STOPPED</span>' :
                                    '<span style="background: rgba(251,191,36,0.2); color: #fbbf24; padding: 2px 6px; border-radius: 4px; font-weight: bold; font-size: 10px;">🟡 ' + (w.status || 'ERROR').toUpperCase() + '</span>';

                let uptimeStr = '-';
                if (w.uptime_sec > 0) {
                    const sec = w.uptime_sec;
                    if (sec < 60) {
                        uptimeStr = `${sec} dtk`;
                    } else if (sec < 3600) {
                        const mins = Math.floor(sec / 60);
                        const secs = sec % 60;
                        uptimeStr = `${mins}m ${secs}d`;
                    } else if (sec < 86400) {
                        const hrs = Math.floor(sec / 3600);
                        const mins = Math.floor((sec % 3600) / 60);
                        uptimeStr = `${hrs}j ${mins}m`;
                    } else {
                        const days = Math.floor(sec / 86400);
                        const hrs = Math.floor((sec % 86400) / 3600);
                        uptimeStr = `${days}h ${hrs}j`;
                    }
                }

                const unstable = w.unstable_restarts || 0;
                const rstBadge = unstable > 0
                    ? `<span style="color:#f87171; font-weight:700;">${w.restarts}x (${unstable} crash)</span>`
                    : `<span style="color:var(--text-muted);" title="Total reload/restart: ${w.restarts}x | Unstable crash: 0">${w.restarts}x <span style="color:#34d399; font-size:10px;">(0⚠️)</span></span>`;

                html += `
                    <tr>
                        <td style="font-weight: 600; color: #fff;">${w.name}</td>
                        <td style="color: var(--text-muted); font-family: monospace;">#${w.pm_id}</td>
                        <td>${statusBadge}</td>
                        <td id="td-cpu-${w.pm_id}" style="font-family: monospace;">${w.cpu_percent}%</td>
                        <td id="td-mem-${w.pm_id}" style="font-family: monospace; color: #a78bfa;">${w.memory_mb} MB</td>
                        <td style="font-family: monospace; white-space: nowrap;">${rstBadge}</td>
                        <td id="td-uptime-${w.pm_id}" style="color: var(--text-muted); white-space: nowrap;">${uptimeStr}</td>
                        <td style="text-align: right; white-space: nowrap;">
                            <button class="btn btn-secondary" style="padding: 3px 7px; font-size: 10.5px; margin-right: 3px; border-color: rgba(167,139,250,0.4); color: #a78bfa;" onclick="openPM2LogFromHealthUI('${w.name}', '${w.pm_id}')">📜 Log</button>
                            <button class="btn btn-secondary" style="padding: 3px 7px; font-size: 10.5px; margin-right: 3px;" onclick="restartServiceUI('${w.name}')">🔄</button>
                            <button class="btn btn-secondary" style="padding: 3px 7px; font-size: 10.5px; border-color: rgba(248,113,113,0.4); color: #f87171;" onclick="restartServiceUI('delete:${w.name}')">🗑️</button>
                        </td>
                    </tr>
                `;
            });

            html += `
                        </tbody>
                    </table>
                </div>
            `;
        }

        html += '</div></div>'; // end right card + health-split-grid
        } else {
            html += `
                <div id="cluster-detail-grid" style="display:grid; grid-template-columns:repeat(auto-fit, minmax(260px, 1fr)); gap:10px; margin-bottom:12px;"></div>
            `;
        }

        display.innerHTML = html;
        display.setAttribute('data-health-rendered', '1');
        if (clusterDetailMode && clusterNodes.length > 1) {
            ensureClusterDetailGrid(clusterNodes);
        }
        recordHealthSnapshot(res);
        if (clusterNodes.length > 1) {
            refreshOtherClusterNodes(presetId, clusterNodes, res.server_ip);
        }
    })
    .catch(err => {
        if (!isSilent) {
            display.innerHTML = `<div style="color: #f87171; text-align: center; padding: 30px;">❌ Error koneksi: ${err.message}</div>`;
        }
    });
}

function openPM2LogFromHealthUI(workerName, pmId) {
    const healthSelect = document.getElementById('health-target-preset');
    const presetId = healthSelect ? healthSelect.value : (window.activePresetId || 'local');

    // 1. Pindah tampilan ke Tab Monitor Log PM2 (View 4)
    if (typeof switchAppMode === 'function') {
        switchAppMode('logs');
    }

    // 2. Isi dropdown target server di Monitor Log
    if (typeof populateLogTargetPresets === 'function') {
        populateLogTargetPresets(() => {
            const logPresetSelect = document.getElementById('log-target-preset');
            if (logPresetSelect) {
                logPresetSelect.value = presetId;
            }

            // 3. Set dropdown target aplikasi untuk worker ini
            const logAppSelect = document.getElementById('log-target-app');
            if (logAppSelect) {
                let optionFound = false;
                for (let i = 0; i < logAppSelect.options.length; i++) {
                    if (logAppSelect.options[i].value === workerName) {
                        optionFound = true;
                        break;
                    }
                }

                if (!optionFound) {
                    const opt = document.createElement('option');
                    opt.value = workerName;
                    opt.textContent = `📦 ${workerName} (#${pmId})`;
                    logAppSelect.appendChild(opt);
                }

                logAppSelect.value = workerName;
                if (typeof toggleCustomLogAppInput === 'function') {
                    toggleCustomLogAppInput();
                }
            }

            // 4. Langsung jalankan stream log real-time untuk worker tersebut!
            if (typeof startPm2LogStreamUI === 'function') {
                startPm2LogStreamUI(presetId, workerName);
            }
        });
    }
}

// Seamless in-place DOM patch for silent auto-refresh (no DOM replace = no flicker)
function applySeamlessHealthUpdate(res) {
    const caddy = res.caddy || {};
    const workers = res.pm2_workers || [];
    const ram = res.ram || {};
    const disk = res.disk || {};
    const cpu = res.cpu || {};

    const onlineWorkersCount = workers.filter(w => w.status === 'online').length;
    const workerHealthPct = workers.length > 0 ? Math.round((onlineWorkersCount / workers.length) * 100) : 100;
    const ramPct = ram.total_mb > 0 ? Math.round((ram.used_mb / ram.total_mb) * 100) : 0;
    const diskPct = parseInt(disk.usage_pct || '0', 10);
    const cpuPct = Math.min(100, Math.max(0, cpu.usage_pct || 0));

    function patchDonut(id, percent) {
        const el = document.getElementById(id);
        if (!el) return;
        const circle = el.querySelector('circle.donut-ring');
        const label = el.querySelector('.donut-pct');
        if (circle) {
            const r = parseFloat(circle.getAttribute('r'));
            const circumference = 2 * Math.PI * r;
            const offset = circumference - (Math.min(100, Math.max(0, percent)) / 100) * circumference;
            circle.style.strokeDashoffset = offset;
        }
        if (label) label.textContent = percent + '%';
    }

    patchDonut('donut-worker', workerHealthPct);
    patchDonut('donut-cpu', cpuPct);
    patchDonut('donut-ram', ramPct);
    patchDonut('donut-disk', diskPct);

    const cpuSub = document.getElementById('donut-cpu-sub');
    if (cpuSub) cpuSub.textContent = cpuPct + '% CPU';
    const ramSub = document.getElementById('donut-ram-sub');
    if (ramSub) ramSub.textContent = (ram.used_mb || 0) + ' MB';

    const load = res.load_avg || { m1: 0, m5: 0, m15: 0 };
    const redis = res.redis || { clients: 0, mem_mb: 0, hit_pct: 100 };
    const pg = res.postgres || { active: 0, idle_pool: 0, idle_tx: 0, waiting: 0, max_conn: 300 };
    const tcp = res.tcp || { api_estab: 0, web_estab: 0 };
    const infraStyle = getInfraThresholdDisplay(pg, tcp, redis);

    const loadEl = document.getElementById('infra-load-val');
    if (loadEl) {
        loadEl.style.color = load.m1 > 8 ? '#f87171' : load.m1 > 4 ? '#fbbf24' : '#34d399';
        loadEl.innerHTML = `${load.m1} <span style="font-size: 11px; font-weight: 500; color: var(--text-muted);">/ ${load.m5} / ${load.m15}</span>`;
    }
    const redisEl = document.getElementById('infra-redis-val');
    if (redisEl) {
        redisEl.style.color = infraStyle.redisHitColor;
        redisEl.innerHTML = `${redis.hit_pct}% <span style="font-size: 11px; font-weight: 500; color: var(--text-muted);">Hit</span>`;
    }
    const redisSubEl = document.getElementById('infra-redis-sub');
    if (redisSubEl) redisSubEl.textContent = `${redis.clients} klien • ${redis.mem_mb} MB RAM`;
    const pgEl = document.getElementById('infra-pg-val');
    if (pgEl) pgEl.innerHTML = infraStyle.pgValHtml;
    const pgSubEl = document.getElementById('infra-pg-sub');
    if (pgSubEl) {
        pgSubEl.style.color = infraStyle.pgSubColor;
        pgSubEl.textContent = infraStyle.pgSubText;
    }
    const tcpEl = document.getElementById('infra-tcp-val');
    if (tcpEl) tcpEl.innerHTML = infraStyle.tcpValHtml;

    if (res.cluster) {
        const apiL = document.getElementById('cluster-api-leader');
        if (apiL && res.cluster.current_api_leader) apiL.textContent = res.cluster.current_api_leader;
        const waL = document.getElementById('cluster-wa-leader');
        if (waL && res.cluster.current_wa_leader) waL.textContent = res.cluster.current_wa_leader;
        const lbU = document.getElementById('cluster-lb-upstreams');
        if (lbU && res.cluster.lb_upstreams) lbU.textContent = res.cluster.lb_upstreams;
    }
    const zWrap = document.getElementById('cluster-zombie-wrap');
    if (zWrap && res.zombies) {
        zWrap.innerHTML = res.zombies.count > 0
            ? `<button type="button" onclick="restartServiceUI('reap_zombies')" title="Klik untuk mematikan proses Node zombie & membersihkan skrip /tmp" style="background:rgba(239,68,68,0.18);border:1px solid rgba(239,68,68,0.5);color:#fca5a5;padding:3px 9px;border-radius:6px;font-size:10.5px;font-weight:700;cursor:pointer;">🧹 Bersihkan ${res.zombies.count} Zombie (${res.zombies.ram_mb} MB)</button>`
            : `<button type="button" onclick="restartServiceUI('reap_zombies')" title="Klik untuk menjalankan pembersihan manual proses Node zombie & skrip /tmp" style="background:rgba(16,185,129,0.12);border:1px solid rgba(16,185,129,0.35);color:#34d399;padding:3px 9px;border-radius:6px;font-size:10.5px;font-weight:700;cursor:pointer;">🧹 Zombie: 0 (Bersihkan)</button>`;
    }

    recordHealthSnapshot(res);

    workers.forEach(w => {
        const barEl = document.getElementById(`bar-${w.pm_id}`);
        const labelEl = document.getElementById(`bar-lbl-${w.pm_id}`);
        const totalRamMb = ram.total_mb > 0 ? ram.total_mb : 11921;
        const maxScaleMb = 1500;
        const memMb = w.memory_mb || 0;
        const barWidthPct = Math.min(100, Math.round((memMb / maxScaleMb) * 100));
        const sysRamPct = (Math.round((memMb / totalRamMb) * 1000) / 10).toFixed(1);
        if (barEl) barEl.style.width = barWidthPct + '%';
        if (labelEl) labelEl.innerHTML = `<span style="color:#fff;">${memMb} MB</span> <span style="color:var(--text-muted);font-weight:400;font-size:11px;">(${sysRamPct}%)</span>`;

        const cpuEl = document.getElementById(`td-cpu-${w.pm_id}`);
        if (cpuEl) cpuEl.textContent = (w.cpu_percent || 0) + '%';
        const memEl = document.getElementById(`td-mem-${w.pm_id}`);
        if (memEl) memEl.textContent = (w.memory_mb || 0) + ' MB';
        const uptimeEl = document.getElementById(`td-uptime-${w.pm_id}`);
        if (uptimeEl) {
            const sec = w.uptime_sec || 0;
            let uptimeStr = '-';
            if (sec < 60) uptimeStr = `${sec} detik`;
            else if (sec < 3600) uptimeStr = `${Math.floor(sec/60)} mnt ${sec%60} dtk`;
            else if (sec < 86400) uptimeStr = `${Math.floor(sec/3600)} jam ${Math.floor((sec%3600)/60)} mnt`;
            else uptimeStr = `${Math.floor(sec/86400)} hari ${Math.floor((sec%86400)/3600)} jam`;
            uptimeEl.textContent = uptimeStr;
        }
    });
}

function expandNodeDiskUI(nodeIp) {
    const select = document.getElementById('health-target-preset');
    if (!select) return;
    const presetId = select.value;
    if (!confirm(`Perluas partisi disk LVM (lvextend + resize2fs) pada node ${nodeIp} secara online tanpa reboot?`)) return;

    const btn = document.querySelector(`#cd-disk-${nodeIp.replace(/\./g, '_')}`)?.closest('.health-card')?.querySelector('.cd-expand-disk');
    if (btn) {
        btn.disabled = true;
        btn.textContent = '⏳ Memperluas Disk...';
    }

    const url = `/api/restart-service?id=${encodeURIComponent(presetId)}&service=expand_disk&nodeIp=${encodeURIComponent(nodeIp)}`;
    fetch(url)
        .then(r => r.json())
        .then(res => {
            if (res.success) {
                alert(`✅ ${res.message || 'Perluasan disk selesai!'}`);
            } else {
                alert(`❌ Gagal: ${res.message || 'Perluasan disk gagal'}`);
            }
            refreshHealthMatrixUI();
        })
        .catch(err => {
            alert(`❌ Error: ${err.message}`);
            if (btn) {
                btn.disabled = false;
                btn.textContent = '💾 Perluas Disk LVM';
            }
        });
}

function restartServiceUI(serviceName) {
    const select = document.getElementById('health-target-preset');
    if (!select) return;
    const presetId = select.value;

    let actionLabel = `melakukan restart layanan '${serviceName}'`;
    if (serviceName === 'stop_all') actionLabel = 'MENGHENTIKAN (STOP) seluruh worker PM2';
    else if (serviceName === 'delete_all') actionLabel = 'MENGHAPUS (DELETE) seluruh worker PM2 untuk pembersihan ID menggantung';
    else if (serviceName === 'reset_all') actionLabel = 'RESET TOTAL seluruh daemon PM2';
    else if (serviceName === 'reap_zombies') actionLabel = 'membersihkan seluruh proses Node.js zombie non-PM2 yang menggantung';
    else if (serviceName === 'expand_disk') actionLabel = 'memperluas partisi disk LVM (lvextend + resize2fs) secara online tanpa reboot';

    const nodeTargetLabel = selectedClusterNodeIp ? `node ${selectedClusterNodeIp}` : 'server ini';
    if (!confirm(`Apakah Anda yakin ingin ${actionLabel} pada ${nodeTargetLabel}?`)) return;

    const display = document.getElementById('health-matrix-display');
    if (display) display.innerHTML = `<div style="color: #fbbf24; font-family: monospace; text-align: center; padding: 30px;">⏳ Melakukan eksekusi '${serviceName}' pada ${nodeTargetLabel}...</div>`;

    let restartUrl = '/api/restart-service?id=' + encodeURIComponent(presetId) + '&service=' + encodeURIComponent(serviceName);
    if (selectedClusterNodeIp) {
        restartUrl += '&nodeIp=' + encodeURIComponent(selectedClusterNodeIp);
    }

    fetch(restartUrl)
    .then(r => r.json())
    .then(res => {
        if (res.success) {
            alert(`✅ ${res.message || 'Aksi PM2 berhasil dijalankan!'}`);
            refreshHealthMatrixUI();
        } else {
            alert(`❌ Gagal: ${res.message}`);
            refreshHealthMatrixUI();
        }
    })
    .catch(err => {
        alert('❌ Error koneksi: ' + err.message);
        refreshHealthMatrixUI();
    });
}
