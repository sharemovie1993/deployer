(function () {
    const STORAGE_KEY = 'absenta_deployer_proxmox_cfg';

    function getConnCfg() {
        return {
            ip: (document.getElementById('pve-host-ip')?.value || '10.10.10.10').trim(),
            user: (document.getElementById('pve-ssh-user')?.value || 'root').trim(),
            keyPath: document.getElementById('pve-ssh-key')?.value || 'nginxonly.pem',
        };
    }

    function updateConnSummary() {
        const cfg = getConnCfg();
        const sum = document.getElementById('pve-conn-summary');
        if (sum) sum.textContent = `${cfg.user}@${cfg.ip}`;
        const link = document.getElementById('pve-webui-link');
        if (link) link.href = `https://${cfg.ip}:8006`;
    }

    function loadSavedCfg() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (raw) {
                const cfg = JSON.parse(raw);
                if (cfg.ip) document.getElementById('pve-host-ip').value = cfg.ip;
                if (cfg.user) document.getElementById('pve-ssh-user').value = cfg.user;
                if (cfg.keyPath) document.getElementById('pve-ssh-key').value = cfg.keyPath;
            }
        } catch {}
        updateConnSummary();
    }

    function saveCfg() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify(getConnCfg()));
        } catch {}
        updateConnSummary();
    }

    function setBanner(type, text) {
        const el = document.getElementById('pve-status-banner');
        if (!el) return;
        el.style.display = 'block';
        if (type === 'success') {
            el.style.background = 'rgba(16,185,129,0.14)';
            el.style.border = '1px solid rgba(16,185,129,0.4)';
            el.style.color = '#6ee7b7';
        } else if (type === 'error') {
            el.style.background = 'rgba(239,68,68,0.14)';
            el.style.border = '1px solid rgba(239,68,68,0.4)';
            el.style.color = '#fca5a5';
        } else {
            el.style.background = 'rgba(245,158,11,0.14)';
            el.style.border = '1px solid rgba(245,158,11,0.4)';
            el.style.color = '#fcd34d';
        }
        el.textContent = text;
    }

    window.selectPveActiveCount = function (count) {
        const hidden = document.getElementById('pve-expected-votes');
        if (hidden) hidden.value = String(count);
        document.querySelectorAll('.pve-vote-btn').forEach((btn) => {
            const isSel = Number(btn.getAttribute('data-votes')) === Number(count);
            btn.style.background = isSel ? 'rgba(245,158,11,0.22)' : '#020617';
            btn.style.borderColor = isSel ? '#f59e0b' : 'rgba(148,163,184,0.25)';
            btn.style.color = isSel ? '#fef3c7' : '#cbd5e1';
        });
    };

    window.toggleProxmoxConnSettings = function (forceOpen) {
        const body = document.getElementById('pve-conn-settings-body');
        const chev = document.getElementById('pve-conn-chevron');
        if (!body) return;
        const open = forceOpen === true ? true : body.style.display === 'none';
        body.style.display = open ? 'flex' : 'none';
        if (chev) chev.textContent = open ? '▴' : '▾';
    };

    function renderOnlineNodes(summary) {
        const pill = document.getElementById('pve-quorum-pill');
        const listEl = document.getElementById('pve-online-nodes-list');
        if (pill) {
            if (summary.quorate === true) {
                pill.textContent = `✅ QUORATE (${summary.totalVotes ?? '?'}/${summary.expectedVotes ?? '?'})`;
                pill.style.background = 'rgba(16,185,129,0.16)';
                pill.style.color = '#6ee7b7';
            } else {
                pill.textContent = `⚠️ TIDAK QUORATE (${summary.totalVotes ?? '?'}/${summary.expectedVotes ?? '?'})`;
                pill.style.background = 'rgba(239,68,68,0.16)';
                pill.style.color = '#fca5a5';
            }
        }
        if (listEl) {
            const nodes = Array.isArray(summary.onlineNodes) ? summary.onlineNodes : [];
            if (nodes.length === 0) {
                listEl.innerHTML = '<span style="color:#64748b;">Tidak ada data node</span>';
            } else {
                listEl.innerHTML = nodes.map((n) => {
                    const activeBorder = n.isLocal ? 'rgba(16,185,129,0.5)' : 'rgba(56,189,248,0.4)';
                    const activeBg = n.isLocal ? 'rgba(16,185,129,0.14)' : 'rgba(56,189,248,0.12)';
                    const activeColor = n.isLocal ? '#6ee7b7' : '#7dd3fc';
                    return `<button type="button" onclick="switchActivePveHost('${n.ip}')" title="Klik untuk kelola PVE ${n.ip}" style="padding:3px 9px;border-radius:999px;background:${activeBg};border:1px solid ${activeBorder};color:${activeColor};font-family:'Fira Code',monospace;font-size:11px;font-weight:700;cursor:pointer;">● ${n.ip}${n.isLocal ? ' (Aktif)' : ''}</button>`;
                }).join('');
            }
        }
        if (summary.nodesOnline && summary.nodesOnline >= 1 && summary.nodesOnline <= 3) {
            window.selectPveActiveCount(summary.nodesOnline);
        }
    }

    function renderGuests(guests) {
        const tbody = document.getElementById('pve-guests-tbody');
        if (!tbody) return;
        if (!Array.isArray(guests) || guests.length === 0) {
            tbody.innerHTML = '<tr><td colspan="4" style="padding:16px;text-align:center;color:#64748b;">Tidak ada VM/CT ditemukan pada node ini.</td></tr>';
            return;
        }
        tbody.innerHTML = guests.map((g) => {
            const isRun = g.status === 'running';
            const badge = isRun
                ? '<span style="padding:2px 8px;border-radius:999px;background:rgba(16,185,129,0.15);color:#6ee7b7;font-size:10.5px;font-weight:700;">● running</span>'
                : '<span style="padding:2px 8px;border-radius:999px;background:rgba(239,68,68,0.15);color:#fca5a5;font-size:10.5px;font-weight:700;">● stopped</span>';
            const typeTag = g.type === 'ct'
                ? '<span style="padding:1px 5px;border-radius:4px;background:rgba(168,85,247,0.16);color:#d8b4fe;font-size:10px;font-weight:700;margin-right:5px;">CT</span>'
                : '<span style="padding:1px 5px;border-radius:4px;background:rgba(56,189,248,0.14);color:#7dd3fc;font-size:10px;font-weight:700;margin-right:5px;">VM</span>';
            const actions = isRun
                ? `<button type="button" onclick="runPveVmAction('${g.vmid}','${g.type}','reboot')" style="padding:4px 8px;border-radius:6px;background:rgba(245,158,11,0.14);border:1px solid rgba(245,158,11,0.35);color:#fcd34d;font-size:11px;font-weight:700;cursor:pointer;margin-right:4px;">🔄 Reboot</button>` +
                  `<button type="button" onclick="runPveVmAction('${g.vmid}','${g.type}','stop')" style="padding:4px 8px;border-radius:6px;background:rgba(239,68,68,0.14);border:1px solid rgba(239,68,68,0.35);color:#fca5a5;font-size:11px;font-weight:700;cursor:pointer;">⏹ Stop</button>`
                : `<button type="button" onclick="runPveVmAction('${g.vmid}','${g.type}','start')" style="padding:4px 10px;border-radius:6px;background:rgba(16,185,129,0.18);border:1px solid rgba(16,185,129,0.45);color:#6ee7b7;font-size:11px;font-weight:700;cursor:pointer;margin-right:4px;">▶ Start</button>` +
                  `<button type="button" onclick="runPveVmAction('${g.vmid}','${g.type}','unlock')" title="Lepas lock VM jika macet" style="padding:4px 8px;border-radius:6px;background:rgba(148,163,184,0.12);border:1px solid rgba(148,163,184,0.28);color:#cbd5e1;font-size:11px;font-weight:600;cursor:pointer;">🔓 Unlock</button>`;
            const ipBadge = g.ip
                ? `<div style="margin-top:3px;font-family:'Fira Code',monospace;font-size:10.5px;color:#38bdf8;">IP: ${g.ip}</div>`
                : '';
            return `<tr style="border-top:1px solid rgba(148,163,184,0.1);">
                <td style="padding:9px 12px;font-family:'Fira Code',monospace;font-weight:700;color:#f8fafc;">${g.vmid}</td>
                <td style="padding:9px 12px;"><div>${typeTag}<span style="font-weight:600;">${g.name}</span></div>${ipBadge}</td>
                <td style="padding:9px 12px;">${badge}</td>
                <td style="padding:9px 12px;text-align:right;white-space:nowrap;">${actions}</td>
            </tr>`;
        }).join('');
    }

    window.switchActivePveHost = function (ip) {
        const input = document.getElementById('pve-host-ip');
        if (input) input.value = ip;
        saveCfg();
        window.checkProxmoxQuorumStatus();
    };

    window.openProxmoxQuorumModal = function () {
        const modal = document.getElementById('proxmox-quorum-modal');
        if (!modal) return;
        loadSavedCfg();
        window.selectPveActiveCount(2);
        modal.style.display = 'flex';
        window.checkProxmoxQuorumStatus();
    };

    window.closeProxmoxQuorumModal = function () {
        const modal = document.getElementById('proxmox-quorum-modal');
        if (modal) modal.style.display = 'none';
    };

    window.checkProxmoxQuorumStatus = async function () {
        saveCfg();
        const btn = document.getElementById('btn-pve-status');
        const out = document.getElementById('pve-terminal-output');
        if (btn) { btn.disabled = true; btn.textContent = '⏳ Memuat...'; }

        try {
            const res = await fetch('/api/proxmox/status', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(getConnCfg()),
            });
            const data = await res.json();
            if (out) out.textContent = data.output || data.message || '-';
            if (!data.success) {
                setBanner('error', data.message || 'Gagal memeriksa status Proxmox.');
                if (data.needsSshKey) window.toggleProxmoxConnSettings(true);
            } else {
                const sub = document.getElementById('pve-header-subtitle');
                const ipsText = Array.isArray(data.hostIps) && data.hostIps.length > 0 ? data.hostIps.join(', ') : getConnCfg().ip;
                if (sub) sub.innerHTML = `Host: <strong style="color:#e2e8f0;">${data.hostName}</strong> ${data.uptime ? '&bull; ' + data.uptime : ''}<br><span style="font-family:'Fira Code',monospace;color:#38bdf8;font-size:11px;">IP Host PVE: ${ipsText}</span>`;
                renderOnlineNodes(data.summary || {});
                renderGuests(data.guests || []);
                if (data.summary?.quorate === true) {
                    setBanner('success', `✅ Cluster ${data.summary.clusterName || ''} QUORATE — ${data.summary.nodesOnline} PVE online siap digunakan.`);
                } else {
                    setBanner('warn', `⚠️ Quorum terkunci (${data.summary?.totalVotes}/${data.summary?.expectedVotes}). Klik "⚡ Terapkan Quorum" untuk langsung membuka kunci!`);
                }
            }
        } catch (err) {
            setBanner('error', 'Error jaringan: ' + err.message);
        } finally {
            if (btn) { btn.disabled = false; btn.textContent = '🔄 Refresh'; }
        }
    };

    window.runProxmoxFixQuorum = async function () {
        saveCfg();
        const expectedVotes = document.getElementById('pve-expected-votes').value;
        const btn = document.getElementById('btn-pve-fix');
        const out = document.getElementById('pve-terminal-output');
        btn.disabled = true;
        btn.textContent = `⏳ Menyetel ${expectedVotes} PVE...`;

        try {
            const res = await fetch('/api/proxmox/fix-quorum', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...getConnCfg(), expectedVotes }),
            });
            const data = await res.json();
            if (out) out.textContent = data.output || data.message || '-';
            if (data.success) {
                setBanner('success', data.message);
                await window.checkProxmoxQuorumStatus();
            } else {
                setBanner('error', data.message || 'Gagal menyetel quorum.');
                if (data.needsSshKey) window.toggleProxmoxConnSettings(true);
            }
        } catch (err) {
            setBanner('error', 'Error jaringan: ' + err.message);
        } finally {
            btn.disabled = false;
            btn.textContent = '⚡ Terapkan Quorum';
        }
    };

    window.runPveVmAction = async function (vmid, type, action) {
        if ((action === 'stop' || action === 'reboot') && !confirm(`Yakin ingin ${action.toUpperCase()} ${type.toUpperCase()} ${vmid}?`)) {
            return;
        }
        setBanner('warn', `⏳ Menjalankan ${action.toUpperCase()} pada ${type.toUpperCase()} ${vmid}...`);
        try {
            const res = await fetch('/api/proxmox/vm-action', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...getConnCfg(), vmid, type, action }),
            });
            const data = await res.json();
            const out = document.getElementById('pve-terminal-output');
            if (out) out.textContent = data.output || data.message || '-';
            if (data.success) {
                setBanner('success', `✅ ${data.message}`);
                setTimeout(() => window.checkProxmoxQuorumStatus(), 1500);
            } else {
                setBanner('error', data.message || 'Aksi gagal.');
            }
        } catch (err) {
            setBanner('error', 'Error jaringan: ' + err.message);
        }
    };

    window.installProxmoxSshKey = async function () {
        saveCfg();
        const password = document.getElementById('pve-root-password').value;
        if (!password) {
            setBanner('error', 'Masukkan password root Proxmox terlebih dahulu.');
            return;
        }
        const btn = document.getElementById('btn-pve-setup-ssh');
        btn.disabled = true;
        btn.textContent = '⏳ Memasang...';

        try {
            const res = await fetch('/api/proxmox/setup-ssh', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ ...getConnCfg(), password }),
            });
            const data = await res.json();
            const out = document.getElementById('pve-terminal-output');
            if (out) out.textContent = data.output || data.message || '-';
            if (data.success) {
                document.getElementById('pve-root-password').value = '';
                setBanner('success', data.message);
                window.checkProxmoxQuorumStatus();
            } else {
                setBanner('error', data.message || 'Gagal memasang SSH Key.');
            }
        } catch (err) {
            setBanner('error', 'Error jaringan: ' + err.message);
        } finally {
            btn.disabled = false;
            btn.textContent = '🔑 Pasang SSH Key';
        }
    };
})();
