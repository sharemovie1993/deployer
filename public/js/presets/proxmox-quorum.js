(function () {
    const STORAGE_KEY = 'absenta_deployer_proxmox_cfg';

    function loadSavedCfg() {
        try {
            const raw = localStorage.getItem(STORAGE_KEY);
            if (!raw) return;
            const cfg = JSON.parse(raw);
            if (cfg.ip) document.getElementById('pve-host-ip').value = cfg.ip;
            if (cfg.user) document.getElementById('pve-ssh-user').value = cfg.user;
            if (cfg.keyPath) document.getElementById('pve-ssh-key').value = cfg.keyPath;
            if (cfg.startVmIds !== undefined) document.getElementById('pve-start-vmids').value = cfg.startVmIds;
        } catch {}
    }

    function saveCfg() {
        try {
            localStorage.setItem(STORAGE_KEY, JSON.stringify({
                ip: document.getElementById('pve-host-ip').value.trim(),
                user: document.getElementById('pve-ssh-user').value.trim(),
                keyPath: document.getElementById('pve-ssh-key').value,
                startVmIds: document.getElementById('pve-start-vmids').value.trim(),
            }));
        } catch {}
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

    window.openProxmoxQuorumModal = function () {
        const modal = document.getElementById('proxmox-quorum-modal');
        if (!modal) return;
        loadSavedCfg();
        modal.style.display = 'flex';
    };

    window.closeProxmoxQuorumModal = function () {
        const modal = document.getElementById('proxmox-quorum-modal');
        if (modal) modal.style.display = 'none';
    };

    window.toggleProxmoxSshSetup = function (forceOpen) {
        const form = document.getElementById('pve-ssh-setup-form');
        if (!form) return;
        const shouldShow = forceOpen === true ? true : form.style.display === 'none';
        form.style.display = shouldShow ? 'flex' : 'none';
    };

    window.checkProxmoxQuorumStatus = async function () {
        saveCfg();
        const btn = document.getElementById('btn-pve-status');
        const out = document.getElementById('pve-terminal-output');
        btn.disabled = true;
        btn.textContent = '⏳ Memeriksa Proxmox...';
        out.textContent = 'Menghubungkan ke Proxmox via SSH...';

        try {
            const res = await fetch('/api/proxmox/status', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ip: document.getElementById('pve-host-ip').value.trim(),
                    user: document.getElementById('pve-ssh-user').value.trim(),
                    keyPath: document.getElementById('pve-ssh-key').value,
                }),
            });
            const data = await res.json();
            out.textContent = data.output || data.message || '-';
            if (!data.success) {
                setBanner('error', data.message || 'Gagal memeriksa status Proxmox.');
                if (data.needsSshKey) window.toggleProxmoxSshSetup(true);
            } else {
                const s = data.summary || {};
                if (s.quorate === true) {
                    setBanner('success', `✅ Cluster QUORATE (Online: ${s.nodesOnline ?? '?'} node | Votes: ${s.totalVotes ?? '?'}/${s.expectedVotes ?? '?'})`);
                } else {
                    setBanner('warn', `⚠️ Cluster TIDAK QUORATE (Votes: ${s.totalVotes ?? '?'}/${s.expectedVotes ?? '?'}) — Klik "Fix Quorum Sekarang" untuk langsung memulihkan!`);
                }
            }
        } catch (err) {
            setBanner('error', 'Error jaringan: ' + err.message);
        } finally {
            btn.disabled = false;
            btn.textContent = '🔍 Cek Status Quorum & VM';
        }
    };

    window.runProxmoxFixQuorum = async function () {
        saveCfg();
        const expectedVotes = document.getElementById('pve-expected-votes').value;
        const startVmIds = document.getElementById('pve-start-vmids').value.trim();
        const ip = document.getElementById('pve-host-ip').value.trim();

        if (!confirm(`Jalankan "pvecm expected ${expectedVotes}" pada Proxmox ${ip}${startVmIds ? ` dan start VM [${startVmIds}]` : ''}?`)) {
            return;
        }

        const btn = document.getElementById('btn-pve-fix');
        const out = document.getElementById('pve-terminal-output');
        btn.disabled = true;
        btn.textContent = '⚡ Memulihkan Quorum...';
        out.textContent = `Menjalankan pvecm expected ${expectedVotes} di ${ip}...`;

        try {
            const res = await fetch('/api/proxmox/fix-quorum', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ip,
                    user: document.getElementById('pve-ssh-user').value.trim(),
                    keyPath: document.getElementById('pve-ssh-key').value,
                    expectedVotes,
                    startVmIds,
                }),
            });
            const data = await res.json();
            out.textContent = data.output || data.message || '-';
            if (data.success) {
                setBanner('success', data.message || 'Quorum Proxmox berhasil dipulihkan!');
            } else {
                setBanner('error', data.message || 'Gagal memperbaiki quorum.');
                if (data.needsSshKey) window.toggleProxmoxSshSetup(true);
            }
        } catch (err) {
            setBanner('error', 'Error jaringan: ' + err.message);
        } finally {
            btn.disabled = false;
            btn.textContent = '⚡ Fix Quorum Sekarang (pvecm expected)';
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
        const out = document.getElementById('pve-terminal-output');
        btn.disabled = true;
        btn.textContent = '⏳ Memasang Key...';
        out.textContent = 'Mendaftarkan SSH Key ke Proxmox...';

        try {
            const res = await fetch('/api/proxmox/setup-ssh', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    ip: document.getElementById('pve-host-ip').value.trim(),
                    user: document.getElementById('pve-ssh-user').value.trim(),
                    keyPath: document.getElementById('pve-ssh-key').value,
                    password,
                }),
            });
            const data = await res.json();
            out.textContent = data.output || data.message || '-';
            if (data.success) {
                document.getElementById('pve-root-password').value = '';
                setBanner('success', data.message);
            } else {
                setBanner('error', data.message || 'Gagal memasang SSH Key.');
            }
        } catch (err) {
            setBanner('error', 'Error jaringan: ' + err.message);
        } finally {
            btn.disabled = false;
            btn.textContent = 'Pasang SSH Key ke Proxmox';
        }
    };
})();
