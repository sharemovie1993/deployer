let logEventSource = null;
let logLineCount = 0;
let currentLogFilterLevel = 'ALL';
const MAX_DOM_LOG_LINES = 1200;

function stripAnsiCodes(str) {
    if (!str) return '';
    // Strip standard ESC[...m and corrupted replacement char + [...m sequences
    return String(str)
        .replace(/\x1b\[[0-9;]*[a-zA-Z]/g, '')
        .replace(/\uFFFD\[[0-9;]*[a-zA-Z]/g, '')
        .replace(/[\u001b\u009b][[()#;?]*(?:[0-9]{1,4}(?:;[0-9]{0,4})*)?[0-9A-ORZcf-nqry=><]/g, '');
}

function escapeHtmlSafe(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
}

function getModuleBadgeStyle(moduleName) {
    const m = (moduleName || '').toLowerCase();
    if (m.includes('heartbeat')) return 'background: rgba(192,132,252,0.16); color: #d8b4fe; border: 1px solid rgba(192,132,252,0.35);';
    if (m.includes('cluster') || m.includes('leader')) return 'background: rgba(250,204,21,0.16); color: #fde047; border: 1px solid rgba(250,204,21,0.4);';
    if (m.includes('wa') || m.includes('chatbot') || m.includes('baileys')) return 'background: rgba(34,197,94,0.16); color: #4ade80; border: 1px solid rgba(34,197,94,0.35);';
    if (m.includes('redis') || m.includes('cache')) return 'background: rgba(251,146,60,0.16); color: #fdba74; border: 1px solid rgba(251,146,60,0.35);';
    if (m.includes('prisma') || m.includes('db')) return 'background: rgba(129,140,248,0.16); color: #a5b4fc; border: 1px solid rgba(129,140,248,0.35);';
    if (m.includes('auth') || m.includes('license')) return 'background: rgba(244,114,182,0.16); color: #f9a8d4; border: 1px solid rgba(244,114,182,0.35);';
    if (m.includes('service') || m.includes('controller')) return 'background: rgba(45,212,191,0.15); color: #5eead4; border: 1px solid rgba(45,212,191,0.35);';
    return 'background: rgba(148,163,184,0.15); color: #cbd5e1; border: 1px solid rgba(148,163,184,0.3);';
}

function highlightMessageSyntax(escapedMsg) {
    return escapedMsg
        // Highlight Cache HIT / Cache WRITE (inline spans to prevent line wrapping)
        .replace(/\b(Cache HIT)\b/g, '<span style="color:#34d399;font-weight:700;display:inline;">$1</span>')
        .replace(/\b(Cache WRITE)\b/g, '<span style="color:#38bdf8;font-weight:700;display:inline;">$1</span>')
        // Highlight key=value metrics (e.g. activeUsers=9, respAvg=11.5ms)
        .replace(/\b([a-zA-Z_][a-zA-Z0-9_]*)=([0-9]+(?:\.[0-9]+)?(?:ms|MB|GB|KB\/s|%|s)?)\b/g, '<span style="color:#94a3b8;display:inline;">$1=</span><span style="color:#fde047;font-weight:600;display:inline;">$2</span>')
        // Highlight HTTP status / methods
        .replace(/\b(GET|POST|PUT|PATCH|DELETE)\b/g, '<span style="color:#38bdf8;font-weight:700;display:inline;">$1</span>');
}

function parseAndFormatLogLine(rawLine) {
    const cleaned = stripAnsiCodes(rawLine).trim();
    if (!cleaned) return null;

    // Filter noisy multi-line AWS SDK Node 20 -> 22 Jan 2027 deprecation notice lines
    if (
        cleaned.includes('versions published after the first week of January 2027') ||
        cleaned.includes('will require node >=22. You are running node') ||
        cleaned.includes('To continue receiving updates to AWS services') ||
        cleaned.includes('and security updates please upgrade to node >=22') ||
        cleaned.includes('https://a.co/c895JFp') ||
        cleaned.includes('Use `node --trace-warnings')
    ) {
        return null;
    }

    let timestamp = '';
    let level = 'INFO';
    let moduleTag = '';
    let body = cleaned;

    // 1. Extract leading PM2 worker prefix if present (e.g. "1|absenta- | ")
    let workerPrefix = '';
    const pm2PrefixMatch = body.match(/^(\d+\|[a-zA-Z0-9_:-]+\s*\|\s*)(.*)$/);
    if (pm2PrefixMatch) {
        workerPrefix = pm2PrefixMatch[1].replace(/\s*\|\s*$/, '').trim();
        body = pm2PrefixMatch[2];
    }

    // 2. Extract leading timestamp (e.g. "01:54:00.003 " or "2026-11-27 01:54:00 ")
    const tsMatch = body.match(/^(\d{2}:\d{2}:\d{2}(?:\.\d{3})?|\[\d{4}-\d{2}-\d{2}\s+\d{2}:\d{2}:\d{2}\])\s+(.*)$/);
    if (tsMatch) {
        timestamp = tsMatch[1].replace(/^\[|\]$/g, '');
        body = tsMatch[2];
    }

    // Detect continuation line (e.g. pretty-printed JSON block or stack trace line without timestamp)
    const isContinuationLine = !timestamp && !/^(INFO|WARN|WARNING|ERROR|DEBUG)\b/i.test(body) && !body.startsWith('📜') && !body.startsWith('📌');
    if (isContinuationLine) {
        return {
            isContinuation: true,
            level: 'INFO',
            rawText: cleaned.toLowerCase(),
            continuationHtml: `<div style="margin-top:2px;padding-left:12px;border-left:2px solid rgba(148,163,184,0.25);color:#94a3b8;font-size:11.5px;white-space:pre-wrap;">${escapeHtmlSafe(body)}</div>`
        };
    }

    // 3. Extract log level (INFO, WARN, ERROR, DEBUG)
    const lvlMatch = body.match(/^(INFO|WARN|WARNING|ERROR|DEBUG)\s+(.*)$/i);
    if (lvlMatch) {
        level = lvlMatch[1].toUpperCase();
        if (level === 'WARNING') level = 'WARN';
        body = lvlMatch[2];
    } else if (/error|failed|exception|❌/i.test(body)) {
        level = 'ERROR';
    } else if (/warn|⚠️/i.test(body)) {
        level = 'WARN';
    } else if (body.startsWith('📜') || body.startsWith('📌') || body.includes('[LOG_STREAM')) {
        level = 'SYS';
    }

    // Downgrade harmless NodeVersionSupportWarning from ERROR to WARN
    if (body.includes('NodeVersionSupportWarning')) {
        level = 'WARN';
        moduleTag = 'AWS-SDK';
        body = 'AWS SDK v3 Notice: Running on Node.js v20 LTS (Supported until Jan 2027).';
    }

    // 4. Extract leading [ModuleName] tag
    const modMatch = body.match(/^\[([a-zA-Z0-9_.:-]+)\]\s*(.*)$/);
    if (modMatch && !moduleTag) {
        moduleTag = modMatch[1];
        body = modMatch[2];
    }

    // Level badge styling
    let levelBadgeHtml = '';
    let rowBg = 'transparent';
    let rowBorder = 'rgba(255,255,255,0.03)';
    let textColor = '#e2e8f0';

    if (level === 'ERROR') {
        levelBadgeHtml = '<span style="display:inline-block;min-width:50px;text-align:center;padding:1px 6px;border-radius:5px;font-size:10px;font-weight:800;background:rgba(239,68,68,0.22);color:#fca5a5;border:1px solid rgba(239,68,68,0.5);">ERROR</span>';
        rowBg = 'rgba(239,68,68,0.07)';
        rowBorder = 'rgba(239,68,68,0.25)';
        textColor = '#fecaca';
    } else if (level === 'WARN') {
        levelBadgeHtml = '<span style="display:inline-block;min-width:50px;text-align:center;padding:1px 6px;border-radius:5px;font-size:10px;font-weight:800;background:rgba(245,158,11,0.2);color:#fcd34d;border:1px solid rgba(245,158,11,0.45);">WARN</span>';
        rowBg = 'rgba(245,158,11,0.05)';
        rowBorder = 'rgba(245,158,11,0.18)';
        textColor = '#fde68a';
    } else if (level === 'SYS') {
        levelBadgeHtml = '<span style="display:inline-block;min-width:50px;text-align:center;padding:1px 6px;border-radius:5px;font-size:10px;font-weight:800;background:rgba(167,139,250,0.2);color:#c4b5fd;border:1px solid rgba(167,139,250,0.4);">SYSTEM</span>';
        rowBg = 'rgba(139,92,246,0.06)';
        textColor = '#ddd6fe';
    } else {
        levelBadgeHtml = '<span style="display:inline-block;min-width:50px;text-align:center;padding:1px 6px;border-radius:5px;font-size:10px;font-weight:800;background:rgba(56,189,248,0.14);color:#7dd3fc;border:1px solid rgba(56,189,248,0.3);">INFO</span>';
    }

    const tsHtml = timestamp
        ? `<span style="color:#64748b;font-size:11px;user-select:none;flex-shrink:0;">${escapeHtmlSafe(timestamp)}</span>`
        : `<span style="color:#475569;font-size:11px;user-select:none;flex-shrink:0;">--:--:--.---</span>`;

    const workerHtml = workerPrefix
        ? `<span style="padding:1px 6px;border-radius:4px;font-size:10px;background:rgba(255,255,255,0.05);color:#94a3b8;flex-shrink:0;">${escapeHtmlSafe(workerPrefix)}</span>`
        : '';

    const moduleHtml = moduleTag
        ? `<span style="padding:1px 7px;border-radius:5px;font-size:10.5px;font-weight:700;flex-shrink:0;${getModuleBadgeStyle(moduleTag)}">[${escapeHtmlSafe(moduleTag)}]</span>`
        : '';

    const formattedBody = highlightMessageSyntax(escapeHtmlSafe(body));

    return {
        level: level === 'SYS' ? 'INFO' : level,
        rawText: cleaned.toLowerCase(),
        rowBg,
        rowBorder,
        html: `
            <div style="display:flex;align-items:flex-start;gap:8px;width:100%;">
                ${tsHtml}
                ${levelBadgeHtml}
                ${workerHtml}
                ${moduleHtml}
                <div class="log-row-body" style="color:${textColor};word-break:break-word;flex:1;line-height:1.45;">${formattedBody}</div>
            </div>
        `
    };
}

function setLogFilterLevel(level) {
    currentLogFilterLevel = level || 'ALL';
    ['ALL', 'INFO', 'WARN', 'ERROR'].forEach(lvl => {
        const btn = document.getElementById(`log-filter-btn-${lvl}`);
        if (!btn) return;
        btn.style.background = (lvl === currentLogFilterLevel) ? 'rgba(139,92,246,0.35)' : 'transparent';
    });
    applyLogFilterUI();
}

function applyLogFilterUI() {
    const container = document.getElementById('log-terminal-output');
    if (!container) return;
    const keyword = (document.getElementById('log-search-keyword')?.value || '').trim().toLowerCase();
    const rows = container.querySelectorAll('.structured-log-row');
    let visibleCount = 0;

    rows.forEach(row => {
        const rowLevel = row.getAttribute('data-log-level') || 'INFO';
        const rowText = row.getAttribute('data-log-text') || '';
        const levelMatch = (currentLogFilterLevel === 'ALL') || (rowLevel === currentLogFilterLevel);
        const keywordMatch = !keyword || rowText.includes(keyword);

        if (levelMatch && keywordMatch) {
            row.style.display = 'flex';
            visibleCount++;
        } else {
            row.style.display = 'none';
        }
    });

    const counter = document.getElementById('log-lines-counter');
    if (counter) {
        counter.innerText = (currentLogFilterLevel === 'ALL' && !keyword)
            ? `${logLineCount} baris`
            : `${visibleCount} / ${logLineCount} baris`;
    }
}

function populateLogTargetApps(presetId, selectedApp, callback) {
    const appSelect = document.getElementById('log-target-app');
    if (!appSelect) return;

    const targetPreset = presetId || document.getElementById('log-target-preset')?.value || '';
    const currentVal = selectedApp || appSelect.value || 'all';

    appSelect.innerHTML = `
        <option value="all">🌐 SEMUA Aplikasi (Gabungan PM2)</option>
        <option value="" disabled>⌛ Mengambil daftar PM2 dari server...</option>
    `;

    fetch(`/api/pm2-list?id=${encodeURIComponent(targetPreset)}`)
        .then(res => res.json())
        .then(res => {
            let html = '<option value="all">🌐 SEMUA Aplikasi (Gabungan PM2)</option>';
            const rawList = res.data || res.apps || [];
            if (res.success && Array.isArray(rawList) && rawList.length > 0) {
                rawList.forEach(w => {
                    const name = typeof w === 'string' ? w : w.name;
                    const statusIcon = (typeof w === 'object' && w.status === 'online') ? '🟢' : (typeof w === 'object' && w.status === 'stopped' ? '🔴' : '⚙️');
                    const memInfo = (typeof w === 'object' && w.memory_mb) ? ` (${w.memory_mb} MB)` : '';
                    html += `<option value="${name}">${statusIcon} ${name}${memInfo}</option>`;
                });
            } else {
                html += '<option value="" disabled>⚠️ Tidak ada proses PM2 terdeteksi di server ini</option>';
            }

            html += `
                <option value="caddy">🛡️ Reverse Proxy Caddy</option>
                <option value="custom">✏️ Nama/ID Aplikasi Kustom...</option>
            `;

            appSelect.innerHTML = html;
            if (currentVal && Array.from(appSelect.options).some(o => o.value === currentVal)) {
                appSelect.value = currentVal;
            } else {
                appSelect.value = 'all';
            }
            toggleCustomLogAppInput();
            if (typeof callback === 'function') callback();
        })
        .catch(err => {
            console.error('Gagal mengambil daftar PM2 untuk target aplikasi:', err);
            let html = '<option value="all">🌐 SEMUA Aplikasi (Gabungan PM2)</option>';
            html += '<option value="" disabled>⚠️ Gagal membaca daftar PM2 dari server</option>';
            html += `
                <option value="caddy">🛡️ Reverse Proxy Caddy</option>
                <option value="custom">✏️ Nama/ID Aplikasi Kustom...</option>
            `;
            appSelect.innerHTML = html;
            if (currentVal) appSelect.value = currentVal;
            toggleCustomLogAppInput();
            if (typeof callback === 'function') callback();
        });
}

function onLogTargetPresetChange() {
    const selectPreset = document.getElementById('log-target-preset') || document.getElementById('logs-preset-select');
    const presetId = selectPreset ? selectPreset.value : '';
    window.activePresetId = presetId;
    populateLogTargetApps(presetId);
}

function populateLogTargetPresets(callback) {
    const select = document.getElementById('log-target-preset') || document.getElementById('logs-preset-select');
    if (!select) return;

    if (typeof window.populatePresetDropdown === 'function') {
        window.populatePresetDropdown(select, { includeLocal: false });
        if (window.activePresetId && select.querySelector(`option[value="${window.activePresetId}"]`)) {
            select.value = window.activePresetId;
        }
        if (select.value) {
            populateLogTargetApps(select.value, null, callback);
        }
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
                if (select.value) {
                    populateLogTargetApps(select.value, null, callback);
                }
            }
        });
    }
}

document.addEventListener('DOMContentLoaded', () => {
    const select = document.getElementById('log-target-preset') || document.getElementById('logs-preset-select');
    if (select) {
        select.addEventListener('change', () => {
            onLogTargetPresetChange();
        });
    }
    populateLogTargetPresets();
});

function toggleCustomLogAppInput() {
    const appSelect = document.getElementById('log-target-app');
    const customGroup = document.getElementById('log-custom-app-group');
    if (appSelect && customGroup) {
        customGroup.style.display = appSelect.value === 'custom' ? 'block' : 'none';
    }
}

function startPm2LogStreamUI(targetPresetId, targetApp) {
    stopPm2LogStreamUI();

    const presetId = targetPresetId || document.getElementById('log-target-preset')?.value || '';
    let appName = targetApp || document.getElementById('log-target-app')?.value || 'all';

    if (appName === 'custom') {
        const customInput = document.getElementById('log-custom-app-name')?.value?.trim();
        appName = customInput || 'all';
    }

    const startBtn = document.getElementById('btn-start-log-stream');
    const stopBtn = document.getElementById('btn-stop-log-stream');
    const termTitle = document.getElementById('log-terminal-title');
    const container = document.getElementById('log-terminal-output');

    if (startBtn) startBtn.style.display = 'none';
    if (stopBtn) stopBtn.style.display = 'inline-flex';
    if (container) {
        container.innerHTML = '';
        logLineCount = 0;
        updateLogLineCounter();
    }

    if (termTitle) {
        termTitle.innerHTML = `bash - streaming pm2 logs (Remote Linux VPS) [App: ${appName}]`;
    }

    const url = `/api/stream-pm2-logs?id=${encodeURIComponent(presetId)}&app=${encodeURIComponent(appName)}&lines=100`;
    logEventSource = new EventSource(url);

    logEventSource.onmessage = function(event) {
        const line = event.data;
        appendLogLineToTerminal(line);
    };

    logEventSource.onerror = function(err) {
        console.warn('Log SSE Connection closed or error:', err);
        appendLogLineToTerminal('📜 [LOG_STREAM_END] Aliran log selesai atau dihentikan.');
        stopPm2LogStreamUI();
    };
}

function stopPm2LogStreamUI() {
    if (logEventSource) {
        logEventSource.close();
        logEventSource = null;
    }

    const startBtn = document.getElementById('btn-start-log-stream');
    const stopBtn = document.getElementById('btn-stop-log-stream');
    if (startBtn) startBtn.style.display = 'inline-flex';
    if (stopBtn) stopBtn.style.display = 'none';
}

function appendLogLineToTerminal(line) {
    const container = document.getElementById('log-terminal-output');
    const autoscroll = document.getElementById('log-autoscroll-check')?.checked;
    if (!container) return;

    const parsed = parseAndFormatLogLine(line);
    if (!parsed) return;

    // Append continuation lines (pretty-printed JSON / multi-line object output) into the previous row
    if (parsed.isContinuation && container.lastElementChild && container.lastElementChild.classList.contains('structured-log-row')) {
        const lastRow = container.lastElementChild;
        const bodyEl = lastRow.querySelector('.log-row-body');
        if (bodyEl) {
            bodyEl.insertAdjacentHTML('beforeend', parsed.continuationHtml);
            const prevText = lastRow.getAttribute('data-log-text') || '';
            lastRow.setAttribute('data-log-text', prevText + ' ' + parsed.rawText);
            if (autoscroll) {
                container.scrollTop = container.scrollHeight;
            }
            return;
        }
    }

    logLineCount++;

    // Keep DOM lightweight even on long-running streams
    if (container.childElementCount >= MAX_DOM_LOG_LINES) {
        container.removeChild(container.firstElementChild);
    }

    const div = document.createElement('div');
    div.className = 'structured-log-row';
    div.setAttribute('data-log-level', parsed.level);
    div.setAttribute('data-log-text', parsed.rawText);
    div.style.fontFamily = "'Fira Code', monospace";
    div.style.padding = '3px 8px';
    div.style.marginBottom = '2px';
    div.style.borderRadius = '6px';
    div.style.background = parsed.rowBg || 'transparent';
    div.style.borderBottom = `1px solid ${parsed.rowBorder || 'rgba(255,255,255,0.03)'}`;

    const keyword = (document.getElementById('log-search-keyword')?.value || '').trim().toLowerCase();
    const levelMatch = (currentLogFilterLevel === 'ALL') || (parsed.level === currentLogFilterLevel);
    const keywordMatch = !keyword || parsed.rawText.includes(keyword);
    div.style.display = (levelMatch && keywordMatch) ? 'flex' : 'none';

    div.innerHTML = parsed.html || parsed.continuationHtml || '';
    container.appendChild(div);

    updateLogLineCounter();

    if (autoscroll) {
        container.scrollTop = container.scrollHeight;
    }
}

function clearLogTerminalUI() {
    const container = document.getElementById('log-terminal-output');
    if (container) {
        container.innerHTML = '<div style="color: var(--text-muted); padding: 10px;">Terminal dibersihkan.</div>';
    }
    logLineCount = 0;
    updateLogLineCounter();
}

function updateLogLineCounter() {
    const counter = document.getElementById('log-lines-counter');
    if (counter) {
        counter.innerText = `${logLineCount} baris`;
    }
}

function flushPm2LogsFromUI() {
    const presetId = document.getElementById('log-target-preset')?.value || '';
    if (!confirm('Apakah Anda yakin ingin membersihkan seluruh log PM2 (pm2 flush)?')) return;

    fetch(`/api/flush-pm2-logs?id=${encodeURIComponent(presetId)}`)
    .then(r => r.json())
    .then(res => {
        alert(res.message);
        clearLogTerminalUI();
    })
    .catch(err => alert('Gagal flush log: ' + err.message));
}

function openLogMonitorForPreset(presetId, appName) {
    if (typeof switchAppMode === 'function') {
        switchAppMode('logs');
    }
    populateLogTargetPresets(() => {
        const selectPreset = document.getElementById('log-target-preset');
        if (selectPreset) {
            selectPreset.value = presetId;
        }
        populateLogTargetApps(presetId, appName || 'all', () => {
            startPm2LogStreamUI(presetId, appName || 'all');
        });
    });
}
