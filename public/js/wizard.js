let currentStep = 1;
let installConfig = {
    targetOS: 'linux',
    targetProject: 'absenta',
    vpsIp: '10.10.10.99',
    vpsUser: 'asepsuryadi',
    vpsKeyChoice: 'nginxonly.pem',
    vpsKeyPath: '',
    vpsSudoPass: '1',
    deployScenario: 'saas-local',
    targetDomain: 'absenta.id',
    brandDomains: 'eduhosta.id',
    backendPort: '3003',
    frontendPort: '5175',
    defaultTimezone: 'Asia/Jakarta',
    sslScenario: 'sync',
    cfToken: '',
    postgresMode: 'Y',
    dbUrl: 'postgresql://postgres:123123123@localhost:5432/absensi',
    redisMode: 'Y',
    redisUrl: 'redis://localhost:6379',
    licenseKey: '',
    schoolName: '',
    adminEmail: '',
    rfidServerUrl: 'https://simulasi.absenta.id',
    rfidDeviceId: 'GATE-UHF-01',
    rfidDeviceName: 'Gerbang Utama 1',
    rfidReaderMode: 'TCP_CLIENT',
    rfidTcpHost: '192.168.1.201',
    rfidTcpPort: '6000',
    rfidSerialPath: '/dev/ttyUSB0'
};

const INSTALL_PROJECT_CATALOG = [
    {
        id: 'absenta',
        icon: '🏫',
        title: 'Platform Absenta',
        badge: 'Full Stack',
        desc: 'Backend, Frontend, PostgreSQL, Redis, dan Nginx/Caddy untuk server utama sekolah/SaaS.'
    },
    {
        id: 'licensing',
        icon: '🛡️',
        title: 'Server Lisensi',
        badge: 'Core Infra',
        desc: 'Server Lisensi terisolasi (API, WireGuard, Caddy SSL, PostgreSQL, SNMP).'
    },
    {
        id: 'rfid-agent',
        icon: '📡',
        title: 'Absenta RFID Agent',
        badge: 'Headless / Mini-PC',
        desc: 'Agent UHF RFID & Serial/TCP terpisah di VM/Mini-PC Linux (Node.js, PM2, SQLite Offline).'
    }
];

function renderInstallProjectCatalog() {
    const grid = document.getElementById('install-project-grid');
    if (!grid) return;
    grid.innerHTML = INSTALL_PROJECT_CATALOG.map((p) => {
        const isSelected = installConfig.targetProject === p.id;
        return `
            <div class="selection-card ${isSelected ? 'selected' : ''}" id="card-proj-${p.id}" onclick="selectTargetProject('${p.id}')" style="padding: 14px 16px;">
                <div style="display: flex; justify-content: space-between; align-items: center; gap: 6px; margin-bottom: 6px;">
                    <div class="card-title" style="margin: 0; font-size: 14px;">${p.icon} ${p.title}</div>
                    <span class="badge" style="font-size: 10px; padding: 2px 7px; background: rgba(99,102,241,0.16); color: #a5b4fc; border: 1px solid rgba(99,102,241,0.3);">${p.badge}</span>
                </div>
                <div class="card-desc" style="font-size: 12px; line-height: 1.45;">${p.desc}</div>
            </div>
        `;
    }).join('');
}

function toggleRfidReaderFields() {
    const modeEl = document.getElementById('rfid-reader-mode');
    const mode = modeEl ? modeEl.value : 'TCP_CLIENT';
    const hostGroup = document.getElementById('rfid-tcp-host-group');
    const portGroup = document.getElementById('rfid-tcp-port-group');
    const serialGroup = document.getElementById('rfid-serial-path-group');
    if (hostGroup) hostGroup.style.display = mode === 'TCP_CLIENT' ? 'block' : 'none';
    if (portGroup) portGroup.style.display = mode === 'SERIAL' ? 'none' : 'block';
    if (serialGroup) serialGroup.style.display = mode === 'SERIAL' ? 'block' : 'none';
}

function selectTargetProject(project) {
    const valid = INSTALL_PROJECT_CATALOG.some((p) => p.id === project);
    installConfig.targetProject = valid ? project : 'absenta';
    const isLic = installConfig.targetProject === 'licensing';
    const isRfid = installConfig.targetProject === 'rfid-agent';

    INSTALL_PROJECT_CATALOG.forEach((p) => {
        const card = document.getElementById(`card-proj-${p.id}`);
        if (card) card.classList.toggle('selected', installConfig.targetProject === p.id);
    });

    const keySelect = document.getElementById('vps-key-select');
    if (keySelect && keySelect.value !== 'upload') {
        keySelect.value = isLic ? 'ls-key.pem' : 'nginxonly.pem';
        installConfig.vpsKeyChoice = keySelect.value;
    }

    const domainInput = document.getElementById('target-domain');
    if (domainInput) {
        if (isLic && (!domainInput.value || domainInput.value === 'api.absenta.id')) {
            domainInput.value = 'absenta.id';
        }
    }

    const dbInput = document.getElementById('db-url');
    if (dbInput) {
        if (isLic && dbInput.value.endsWith('/absensi')) {
            dbInput.value = dbInput.value.replace(/\/absensi$/, '/orkestrator_licensing');
        } else if (!isLic && dbInput.value.endsWith('/orkestrator_licensing')) {
            dbInput.value = dbInput.value.replace(/\/orkestrator_licensing$/, '/absensi');
        }
    }

    const domainSaasGroup = document.getElementById('domain-saas-group');
    const portsGroup = document.getElementById('absenta-ports-group');
    const cfGroup = document.getElementById('licensing-cf-group');
    const rfidGroup = document.getElementById('rfid-agent-config-group');
    const redisGroup = document.getElementById('redis-section-group');
    const step3Nav = document.getElementById('step-nav-3');
    const step4Nav = document.getElementById('step-nav-4');

    if (domainSaasGroup) domainSaasGroup.style.display = isRfid ? 'none' : 'block';
    if (portsGroup) portsGroup.style.display = (isLic || isRfid) ? 'none' : 'block';
    if (cfGroup) cfGroup.style.display = isLic ? 'block' : 'none';
    if (rfidGroup) rfidGroup.style.display = isRfid ? 'block' : 'none';
    if (redisGroup) redisGroup.style.display = (isLic || isRfid) ? 'none' : 'block';
    if (step3Nav) step3Nav.style.opacity = isRfid ? '0.45' : '1';
    if (step4Nav) step4Nav.style.opacity = (isLic || isRfid) ? '0.45' : '1';
    if (isRfid) toggleRfidReaderFields();
}

function selectTargetOS(os) {
    installConfig.targetOS = os;
    document.getElementById('card-os-linux').classList.toggle('selected', os === 'linux');
    document.getElementById('card-os-windows').classList.toggle('selected', os === 'windows');
    document.getElementById('vps-details-form').style.display = os === 'linux' ? 'block' : 'none';
}

function handleKeySelection() {
    const val = document.getElementById('vps-key-select').value;
    installConfig.vpsKeyChoice = val;
    document.getElementById('key-upload-group').style.display = val === 'upload' ? 'block' : 'none';
}

function selectScenario(_scenario) {
    // Standar Paten Terpadu: Seluruh instalasi menggunakan 'saas-local' + Wildcard SSL Sync
    installConfig.deployScenario = 'saas-local';
    installConfig.sslScenario = 'sync';

    const domainLabel = document.getElementById('label-target-domain');
    const domainInput = document.getElementById('target-domain');
    const domainTip = document.getElementById('domain-helper-tip');

    if (domainLabel) domainLabel.innerText = 'Domain Utama Platform / Sekolah (Wildcard SSL Sync)';
    if (domainInput) {
        domainInput.placeholder = 'Contoh: absenta.id';
        if (!domainInput.value || domainInput.value === 'absenta.sekolah.sch.id') {
            domainInput.value = 'absenta.id';
        }
    }
    if (domainTip) {
        domainTip.innerHTML = '🏛️ <strong>Unified Hybrid Multi-Tenant Platform (<code>saas-local</code>):</strong> Mendukung akses cepat LAN Lokal (Split-DNS), Multi-Tenant, maupun akses internet publik via EasyTunnel. Sertifikat SSL Wildcard otomatis disinkronkan dari Server Lisensi.';
    }

    const step4Title = document.getElementById('step-4-title');
    const step4Subtitle = document.getElementById('step-4-subtitle');
    const bannerModeTitle = document.getElementById('banner-lic-mode-title');
    const badgeScenario = document.getElementById('badge-lic-scenario');
    const bannerDesc = document.getElementById('banner-lic-desc');
    const labelSchoolName = document.getElementById('label-school-name');
    const schoolNameInput = document.getElementById('school-name');
    const labelAdminEmail = document.getElementById('label-admin-email');
    const adminEmailInput = document.getElementById('admin-email');

    if (step4Title) step4Title.innerText = 'Registrasi & Lisensi Node Server Absenta';
    if (step4Subtitle) step4Subtitle.innerText = 'Server terdaftar di Server Lisensi Pusat (api.absenta.id) untuk sinkronisasi Wildcard SSL, monitoring node, dan manajemen EasyTunnel.';
    if (badgeScenario) {
        badgeScenario.innerText = 'Unified Hybrid (saas-local)';
        badgeScenario.className = 'badge badge-primary';
    }
    if (bannerModeTitle) bannerModeTitle.innerText = 'Otentikasi Node Server Absenta ke Server Lisensi Pusat';
    if (bannerDesc) {
        bannerDesc.innerHTML = 'Server ini beroperasi dalam arsitektur terpadu <strong>Unified Hybrid Platform (<code>saas-local</code>)</strong> yang mendukung Single/Multi-Tenant, Split-DNS LAN, dan EasyTunnel.';
    }
    if (labelSchoolName) labelSchoolName.innerText = 'Nama Sekolah / Identitas Node Server';
    if (schoolNameInput) schoolNameInput.placeholder = 'Contoh: SMKN 1 Plered / Absenta Node 1';
    if (labelAdminEmail) labelAdminEmail.innerText = 'Email Administrator Utama';
    if (adminEmailInput && !adminEmailInput.value) adminEmailInput.value = 'admin@absenta.id';
}

function syncCloudflareDnsFromWizard() {
    const cfToken = (document.getElementById('cf-token')?.value || '').trim();
    const domain = (document.getElementById('target-domain')?.value || '').trim() || 'absenta.id';
    const targetIp = (document.getElementById('vps-ip')?.value || '').trim();
    const alertBox = document.getElementById('cf-dns-alert');

    if (!cfToken) {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Masukkan Cloudflare API Token terlebih dahulu.';
        return;
    }
    if (!targetIp) {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ IP VPS Target di Step 1 belum diisi.';
        return;
    }

    alertBox.className = 'alert-box warning';
    alertBox.innerHTML = '☁️ Mengarahkan DNS A Record di Cloudflare...';

    fetch('/api/cloudflare/sync-dns', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ cfToken, domain, targetIp, subdomains: ['api'] })
    })
    .then(res => res.json())
    .then(data => {
        if (data.success) {
            alertBox.className = 'alert-box success';
            alertBox.innerHTML = '✅ ' + data.message;
        } else {
            alertBox.className = 'alert-box error';
            alertBox.innerHTML = '❌ ' + (data.message || 'Gagal memperbarui DNS Cloudflare.');
        }
    })
    .catch(err => {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Gagal menghubungi API Cloudflare: ' + err.message;
    });
}

async function syncBrandDomainsDnsFromWizard() {
    const cfToken = (document.getElementById('cf-token')?.value || '').trim();
    const rawBrands = (document.getElementById('brand-domains')?.value || '').trim();
    const targetIp = (document.getElementById('vps-ip')?.value || '').trim();
    const alertBox = document.getElementById('cf-dns-alert');

    const domains = rawBrands.split(',').map(d => d.trim().toLowerCase().replace(/^www\./, '')).filter(Boolean);
    if (!cfToken) {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Masukkan Cloudflare API Token terlebih dahulu.';
        return;
    }
    if (!targetIp) {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ IP VPS Target di Step 1 belum diisi.';
        return;
    }
    if (domains.length === 0) {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Isi minimal satu Domain Brand Portal (misal: eduhosta.id).';
        return;
    }

    alertBox.className = 'alert-box warning';
    alertBox.innerHTML = '🌐 Mengarahkan DNS (@ & www) untuk ' + domains.join(', ') + '...';

    const results = [];
    for (const bd of domains) {
        try {
            const res = await fetch('/api/cloudflare/sync-dns', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ cfToken, domain: bd, targetIp, subdomains: ['@', 'www'], proxied: false })
            });
            const data = await res.json();
            results.push(data.success ? `✅ ${bd}: ${data.message}` : `❌ ${bd}: ${data.message || 'Gagal'}`);
        } catch (err) {
            results.push(`❌ ${bd}: ${err.message}`);
        }
    }
    const allOk = results.every(r => r.startsWith('✅'));
    alertBox.className = allOk ? 'alert-box success' : 'alert-box warning';
    alertBox.innerHTML = results.join('<br>');
}

function setPostgresMode(mode) {
    installConfig.postgresMode = mode;
    document.getElementById('card-pg-yes').classList.toggle('selected', mode === 'Y');
    document.getElementById('card-pg-no').classList.toggle('selected', mode === 'N');
}

function setRedisMode(mode) {
    installConfig.redisMode = mode;
    const yesCard = document.getElementById('card-redis-yes');
    const noCard = document.getElementById('card-redis-no');
    const urlGroup = document.getElementById('redis-url-group');
    if (yesCard) yesCard.classList.toggle('selected', mode === 'Y');
    if (noCard) noCard.classList.toggle('selected', mode === 'N');
    if (urlGroup) urlGroup.style.display = mode === 'N' ? 'block' : 'none';
}

function testSSHConnection() {
    const alertBox = document.getElementById('ssh-test-alert');
    alertBox.className = 'alert-box warning';
    alertBox.innerHTML = '🔄 Menguji koneksi SSH ke VPS... Silakan tunggu.';

    const payload = {
        vpsIp: document.getElementById('vps-ip').value,
        vpsUser: document.getElementById('vps-user').value,
        vpsKeyPath: installConfig.vpsKeyPath,
        sshKeyChoice: document.getElementById('vps-key-select')?.value || installConfig.vpsKeyChoice
    };

    fetch('/api/test-ssh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
    })
    .then(res => res.json())
    .then(data => {
        if (data.success) {
            alertBox.className = 'alert-box success';
            alertBox.innerHTML = '✅ ' + data.message;
        } else {
            alertBox.className = 'alert-box error';
            alertBox.innerHTML = '❌ ' + data.message;
        }
    })
    .catch(err => {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Gagal melakukan tes SSH: ' + err.message;
    });
}

let wizardSshEventSource = null;

function setupSshFromWizard() {
    const targetIp = (document.getElementById('vps-ip')?.value || '').trim();
    const targetUser = (document.getElementById('vps-user')?.value || '').trim() || 'root';
    const keySelect = document.getElementById('vps-key-select')?.value || 'nginxonly.pem';
    const keyName = (keySelect === 'upload' && installConfig.vpsKeyPath) ? installConfig.vpsKeyPath : (keySelect === 'upload' ? 'nginxonly.pem' : keySelect);

    if (!targetIp) {
        alert('Alamat IP VPS Target harus diisi terlebih dahulu.');
        return;
    }

    const sshPass = prompt(`Masukkan Password SSH untuk ${targetUser}@${targetIp}\n(Key yang akan didaftarkan: ${keyName}):`, '');
    if (sshPass === null) return;

    const alertBox = document.getElementById('ssh-test-alert');
    alertBox.className = 'alert-box warning';
    alertBox.innerHTML = `🔑 Mendaftarkan SSH Key (<code>${keyName}</code>) ke <strong>${targetUser}@${targetIp}</strong>...`;

    if (wizardSshEventSource) wizardSshEventSource.close();
    const url = `/api/stream-setup-ssh?targetIp=${encodeURIComponent(targetIp)}&targetUser=${encodeURIComponent(targetUser)}&password=${encodeURIComponent(sshPass)}&keyName=${encodeURIComponent(keyName)}`;
    wizardSshEventSource = new EventSource(url);

    wizardSshEventSource.onmessage = function (e) {
        const line = e.data || '';
        if (line.startsWith(': heartbeat')) return;
        if (line.includes('[INSTALL_COMPLETE]')) {
            wizardSshEventSource.close();
            alertBox.className = 'alert-box success';
            alertBox.innerHTML = `✅ SSH Key <code>${keyName}</code> berhasil didaftarkan ke <strong>${targetUser}@${targetIp}</strong>! Silakan klik <strong>Uji Koneksi SSH</strong> untuk memastikan.`;
        } else if (line.includes('[INSTALL_FAILED]')) {
            wizardSshEventSource.close();
            alertBox.className = 'alert-box error';
            alertBox.innerHTML = `❌ Gagal mendaftarkan SSH Key: ${line}`;
        }
    };

    wizardSshEventSource.onerror = function () {
        if (wizardSshEventSource) wizardSshEventSource.close();
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Koneksi stream Setup SSH terputus. Periksa log server deployer.';
    };
}

function testDatabaseConnection() {
    const alertBox = document.getElementById('db-test-alert');
    alertBox.className = 'alert-box warning';
    alertBox.innerHTML = '🔄 Memeriksa jangkauan port PostgreSQL...';

    const dbUrl = document.getElementById('db-url').value;

    fetch('/api/test-db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dbUrl })
    })
    .then(res => res.json())
    .then(data => {
        if (data.success) {
            alertBox.className = 'alert-box success';
            alertBox.innerHTML = '✅ ' + data.message;
        } else {
            alertBox.className = 'alert-box error';
            alertBox.innerHTML = '❌ ' + data.message;
        }
    })
    .catch(err => {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Gagal melakukan tes DB: ' + err.message;
    });
}

function createDatabaseAuto() {
    const alertBox = document.getElementById('db-test-alert');
    alertBox.className = 'alert-box warning';
    alertBox.innerHTML = '🔄 Menghubungi PostgreSQL dan membuat database baru... Silakan tunggu.';

    const dbUrl = document.getElementById('db-url').value;

    fetch('/api/create-db', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ dbUrl })
    })
    .then(res => res.json())
    .then(data => {
        if (data.success) {
            alertBox.className = 'alert-box success';
            alertBox.innerHTML = data.message;
        } else {
            alertBox.className = 'alert-box error';
            alertBox.innerHTML = data.message;
        }
    })
    .catch(err => {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Gagal membuat database: ' + err.message;
    });
}

function toggleLicenseMode(mode) {
    const cardExisting = document.getElementById('card-lic-existing');
    const cardRegister = document.getElementById('card-lic-register');
    const cardMigrate = document.getElementById('card-lic-migrate');
    const formExisting = document.getElementById('form-lic-existing');
    const formRegister = document.getElementById('form-lic-register');
    const formMigrate = document.getElementById('form-lic-migrate');
    const alertBox = document.getElementById('license-test-alert');

    if (alertBox) alertBox.className = 'alert-box';

    if (cardExisting) cardExisting.classList.toggle('selected', mode === 'existing');
    if (cardRegister) cardRegister.classList.toggle('selected', mode === 'register');
    if (cardMigrate) cardMigrate.classList.toggle('selected', mode === 'migrate');

    if (formExisting) formExisting.style.display = (mode === 'existing') ? 'block' : 'none';
    if (formRegister) formRegister.style.display = (mode === 'register') ? 'block' : 'none';
    if (formMigrate) formMigrate.style.display = (mode === 'migrate') ? 'block' : 'none';
}

function requestMigrationOtp() {
    const alertBox = document.getElementById('license-test-alert');
    const slugInput = document.getElementById('mig-slug');
    const slug = (slugInput ? slugInput.value : '').trim().toLowerCase();
    const btnSendOtp = document.getElementById('btn-mig-send-otp');
    const otpSection = document.getElementById('mig-otp-section');
    const phoneNotice = document.getElementById('mig-phone-notice');

    if (!slug) {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Masukkan subdomain sekolah di Cloud SaaS yang ingin dipindahkan.';
        return;
    }

    alertBox.className = 'alert-box warning';
    alertBox.innerHTML = '⏳ Menghubungi server lisensi untuk verifikasi subdomain & mengirim kode OTP WhatsApp...';
    if (btnSendOtp) btnSendOtp.disabled = true;

    fetch('/api/request-migration-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestedSlug: slug })
    })
    .then(res => res.json())
    .then(data => {
        if (btnSendOtp) btnSendOtp.disabled = false;
        if (data.success) {
            alertBox.className = 'alert-box success';
            alertBox.innerHTML = `✅ ${data.message}`;
            if (otpSection) otpSection.style.display = 'block';
            if (phoneNotice) {
                phoneNotice.innerHTML = `📱 Kode OTP 6 digit telah dikirim ke nomor WhatsApp operator: <strong>${data.masked_phone}</strong> (${data.school_name}). Masukkan kode di bawah:`;
            }
            const otpInput = document.getElementById('mig-otp-code');
            if (otpInput) otpInput.focus();
        } else {
            alertBox.className = 'alert-box error';
            alertBox.innerHTML = '❌ ' + (data.message || 'Gagal mengirim OTP migrasi.');
        }
    })
    .catch(err => {
        if (btnSendOtp) btnSendOtp.disabled = false;
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Gagal menghubungi server: ' + err.message;
    });
}

function confirmMigrationOtp() {
    const alertBox = document.getElementById('license-test-alert');
    const slugInput = document.getElementById('mig-slug');
    const slug = (slugInput ? slugInput.value : '').trim().toLowerCase();
    const otpInput = document.getElementById('mig-otp-code');
    const otp = (otpInput ? otpInput.value : '').trim();
    const btnConfirm = document.getElementById('btn-mig-confirm-otp');

    if (!otp || otp.length < 6) {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Masukkan 6 digit kode OTP WhatsApp yang Anda terima.';
        return;
    }

    alertBox.className = 'alert-box warning';
    alertBox.innerHTML = '⏳ Memvalidasi kode OTP dan mengalihkan konfigurasi rute lisensi ke server fisik...';
    if (btnConfirm) btnConfirm.disabled = true;

    fetch('/api/confirm-migration-otp', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestedSlug: slug, otp })
    })
    .then(res => res.json())
    .then(data => {
        if (btnConfirm) btnConfirm.disabled = false;
        if (data.success && data.license_key) {
            document.getElementById('license-key').value = data.license_key;
            const schoolNameInput = document.getElementById('school-name');
            if (schoolNameInput) schoolNameInput.value = data.school_name || '';
            installConfig.licenseKey = data.license_key;
            installConfig.schoolName = data.school_name || '';

            if (installConfig.deployScenario === 'onpremise' && data.domain) {
                installConfig.targetDomain = data.domain;
                const domainInput = document.getElementById('target-domain');
                if (domainInput) domainInput.value = data.domain;
            }

            toggleLicenseMode('existing');

            alertBox.className = 'alert-box success';
            alertBox.style.background = 'rgba(16, 185, 129, 0.1)';
            alertBox.style.border = '1px solid rgba(16, 185, 129, 0.3)';
            alertBox.style.padding = '16px';
            alertBox.style.borderRadius = '12px';
            alertBox.innerHTML = `
                <div style="font-weight: 700; font-size: 15px; color: #34d399; margin-bottom: 8px;">
                    🎉 Migrasi Berhasil! Subdomain Resmi Ditautkan ke Server On-Premise
                </div>
                <div style="font-size: 13px; color: #e2e8f0; line-height: 1.6;">
                    <strong>Serial Key Server (Gratis/Aktif):</strong> <code style="color: #6ee7b7; font-weight: bold; font-size: 14px;">${data.license_key}</code><br>
                    <strong>Sekolah:</strong> ${data.school_name || ''}<br>
                    <strong>Domain Akses Dialihkan:</strong> <span style="color: #38bdf8; font-weight: 600;">${data.domain}</span><br>
                    <strong>Mode Lisensi:</strong> <span style="color: #a78bfa; font-weight: 600;">On-Premise Server Appliance (Aktif Permanen)</span><br>
                    <span style="color: #6ee7b7;">Gateway routing Caddy telah disinkronkan secara otomatis. Anda siap melanjutkan instalasi!</span>
                </div>
            `;
        } else {
            alertBox.className = 'alert-box error';
            alertBox.innerHTML = '❌ ' + (data.message || 'Verifikasi kode OTP gagal.');
        }
    })
    .catch(err => {
        if (btnConfirm) btnConfirm.disabled = false;
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Gagal verifikasi kode OTP: ' + err.message;
    });
}

function requestNewLicense() {
    const alertBox = document.getElementById('license-test-alert');
    const schoolName = document.getElementById('reg-school-name').value.trim();
    const waNumber = document.getElementById('reg-wa-number').value.trim();
    const requestedSlug = document.getElementById('reg-slug').value.trim();

    if (!schoolName) {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Masukkan Nama Resmi Sekolah / Lembaga.';
        return;
    }
    if (!waNumber) {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Masukkan Nomor WhatsApp untuk menerima kunci lisensi.';
        return;
    }
    if (!requestedSlug) {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Masukkan Subdomain / Slug pilihan Anda.';
        return;
    }

    alertBox.className = 'alert-box warning';
    alertBox.innerHTML = '🔄 Mengirim permohonan registrasi lisensi baru ke api.absenta.id... Silakan tunggu.';

    fetch('/api/register-license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ schoolName, waNumber, requestedSlug })
    })
    .then(res => res.json())
    .then(data => {
        if (data.success && data.licenseKey) {
            document.getElementById('license-key').value = data.licenseKey;
            const schoolNameInput = document.getElementById('school-name');
            if (schoolNameInput) schoolNameInput.value = data.schoolName;
            installConfig.licenseKey = data.licenseKey;
            installConfig.schoolName = data.schoolName;

            if (installConfig.deployScenario === 'onpremise' && data.domain) {
                installConfig.targetDomain = data.domain;
                const domainInput = document.getElementById('target-domain');
                if (domainInput) domainInput.value = data.domain;
            }

            toggleLicenseMode('existing');

            alertBox.className = 'alert-box success';
            alertBox.style.background = 'rgba(16, 185, 129, 0.1)';
            alertBox.style.border = '1px solid rgba(16, 185, 129, 0.3)';
            alertBox.style.padding = '16px';
            alertBox.style.borderRadius = '12px';
            alertBox.innerHTML = `
                <div style="font-weight: 700; font-size: 15px; color: #34d399; margin-bottom: 8px;">
                    🎉 Registrasi Berhasil! Kunci Lisensi Baru Telah Diterbitkan
                </div>
                <div style="font-size: 13px; color: #e2e8f0; line-height: 1.6;">
                    <strong>Serial Key:</strong> <code style="color: #6ee7b7; font-weight: bold; font-size: 14px;">${data.licenseKey}</code><br>
                    <strong>Sekolah:</strong> ${data.schoolName}<br>
                    <strong>Domain Portal:</strong> <span style="color: #38bdf8;">${data.domain}</span><br>
                    <span style="color: #a78bfa;">Detail lisensi dan rincian aktivasi juga telah dikirimkan ke WhatsApp Anda (${waNumber}).</span>
                </div>
            `;
        } else {
            alertBox.className = 'alert-box error';
            alertBox.innerHTML = '❌ ' + (data.message || 'Gagal melakukan registrasi lisensi.');
        }
    })
    .catch(err => {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Gagal menghubungi server registrasi: ' + err.message;
    });
}

function checkExistingLicense() {
    const alertBox = document.getElementById('license-test-alert');
    const key = document.getElementById('license-key').value.trim();
    const schoolName = document.getElementById('school-name').value.trim();
    const adminEmail = document.getElementById('admin-email').value.trim();

    if (!key) {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Masukkan Serial Key Lisensi terlebih dahulu.';
        return;
    }

    alertBox.className = 'alert-box warning';
    alertBox.innerHTML = '🛡️ Memverifikasi Serial Key Lisensi ke server Absenta...';

    fetch('/api/verify-license', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ licenseKey: key, schoolName, adminEmail })
    })
    .then(res => res.json())
    .then(data => {
        if (data.success && data.data) {
            const d = data.data;
            alertBox.className = 'alert-box success';
            alertBox.style.background = 'rgba(16, 185, 129, 0.1)';
            alertBox.style.border = '1px solid rgba(16, 185, 129, 0.3)';
            alertBox.style.padding = '16px';
            alertBox.style.borderRadius = '12px';
            alertBox.innerHTML = `
                <div style="font-weight: 700; font-size: 15px; color: #34d399; display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; border-bottom: 1px solid rgba(52,211,153,0.2); padding-bottom: 8px;">
                    <span>🛡️ ${data.message}</span>
                    <span class="badge badge-success" style="background: #059669; color: #fff; padding: 3px 10px; border-radius: 6px; font-size: 11px;">VERIFIED</span>
                </div>
                <div style="display: grid; grid-template-columns: repeat(auto-fit, minmax(200px, 1fr)); gap: 14px; font-size: 13px; text-align: left; color: #e2e8f0;">
                    <div>
                        <span style="color: var(--text-muted); display: block; font-size: 11px; font-weight: 600; text-transform: uppercase;">Serial Key Lisensi</span>
                        <code style="color: #6ee7b7; font-family: 'Fira Code', monospace; font-size: 12.5px; font-weight: 700;">${d.key}</code>
                    </div>
                    <div>
                        <span style="color: var(--text-muted); display: block; font-size: 11px; font-weight: 600; text-transform: uppercase;">Lembaga / Sekolah Target</span>
                        <strong style="color: #fff;">${d.schoolName}</strong>
                    </div>
                    <div>
                        <span style="color: var(--text-muted); display: block; font-size: 11px; font-weight: 600; text-transform: uppercase;">Paket / Tipe Lisensi</span>
                        <span style="color: #38bdf8; font-weight: 600;">${d.packageType}</span>
                    </div>
                    <div>
                        <span style="color: var(--text-muted); display: block; font-size: 11px; font-weight: 600; text-transform: uppercase;">Akses SSL & Domain</span>
                        <span style="color: #a78bfa; font-weight: 600;">${d.tunnelAccess}</span>
                    </div>
                    <div>
                        <span style="color: var(--text-muted); display: block; font-size: 11px; font-weight: 600; text-transform: uppercase;">Masa Berlaku / Status</span>
                        <span style="color: #34d399; font-weight: 600;">${d.status} (${d.expiredDate})</span>
                    </div>
                    <div>
                        <span style="color: var(--text-muted); display: block; font-size: 11px; font-weight: 600; text-transform: uppercase;">Admin / E-mail</span>
                        <span>${d.adminEmail}</span>
                    </div>
                </div>
            `;
        } else {
            alertBox.className = 'alert-box error';
            alertBox.innerHTML = '❌ ' + (data.message || 'Gagal memverifikasi lisensi.');
        }
    })
    .catch(err => {
        alertBox.className = 'alert-box error';
        alertBox.innerHTML = '❌ Gagal memverifikasi lisensi: ' + err.message;
    });
}

function updateStepUI() {
    for (let i = 1; i <= 6; i++) {
        const panel = document.getElementById('panel-' + i);
        const navItem = document.getElementById('step-nav-' + i);
        if (panel) panel.classList.toggle('active', i === currentStep);
        if (navItem) {
            navItem.classList.toggle('active', i === currentStep);
            navItem.classList.toggle('completed', i < currentStep);
        }
    }

    document.getElementById('btn-prev').disabled = currentStep === 1;
    document.getElementById('btn-next').innerText = currentStep === 5 ? '🚀 Jalankan Pemasangan' : (currentStep === 6 ? 'Selesai' : 'Berikutnya');
    if (currentStep === 6) {
        document.getElementById('btn-next').style.display = 'none';
        document.getElementById('btn-prev').style.display = 'none';
    }

    if (currentStep === 5) {
        renderSummary();
    }
}

function nextStep() {
    if (currentStep === 1) {
        // targetOS already set via selectTargetOS() click handler
        if (installConfig.targetOS === 'linux') {
            installConfig.vpsIp = (document.getElementById('vps-ip').value || '').trim();
            installConfig.vpsUser = (document.getElementById('vps-user').value || '').trim();
            installConfig.vpsSudoPass = document.getElementById('vps-sudo-pass').value;
            const keyChoiceEl = document.getElementById('vps-key-select');
            if (keyChoiceEl) installConfig.vpsKeyChoice = keyChoiceEl.value;

            // Auto check if target IP is private LAN IP
            const isPrivate = /^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[0-1])\.)/.test(installConfig.vpsIp);
            if (isPrivate && installConfig.sslScenario === 'letsencrypt') {
                installConfig.sslScenario = 'sync';
            }
        } else {
            // Windows on-premise: clear SSH fields so they don't confuse the backend
            installConfig.vpsIp = 'localhost';
            installConfig.vpsUser = '';
            installConfig.vpsSudoPass = '';
            installConfig.vpsKeyPath = '';
        }
    } else if (currentStep === 2) {
        installConfig.targetDomain = document.getElementById('target-domain').value;
        installConfig.backendPort = document.getElementById('backend-port').value;
        installConfig.frontendPort = document.getElementById('frontend-port').value;
        const tzEl = document.getElementById('platform-timezone');
        if (tzEl) installConfig.defaultTimezone = tzEl.value;
        const cfEl = document.getElementById('cf-token');
        if (cfEl) installConfig.cfToken = cfEl.value.trim();
        const brandEl = document.getElementById('brand-domains');
        if (brandEl) installConfig.brandDomains = brandEl.value.trim();

        if (installConfig.targetProject === 'rfid-agent') {
            installConfig.rfidServerUrl = (document.getElementById('rfid-server-url')?.value || 'https://simulasi.absenta.id').trim();
            installConfig.rfidDeviceId = (document.getElementById('rfid-device-id')?.value || 'GATE-UHF-01').trim();
            installConfig.rfidDeviceName = (document.getElementById('rfid-device-name')?.value || 'Gerbang Utama 1').trim();
            installConfig.rfidReaderMode = document.getElementById('rfid-reader-mode')?.value || 'TCP_CLIENT';
            installConfig.rfidTcpHost = (document.getElementById('rfid-tcp-host')?.value || '192.168.1.201').trim();
            installConfig.rfidTcpPort = (document.getElementById('rfid-tcp-port')?.value || '6000').trim();
            installConfig.rfidSerialPath = (document.getElementById('rfid-serial-path')?.value || '/dev/ttyUSB0').trim();
            currentStep = 5;
            updateStepUI();
            return;
        }
    } else if (currentStep === 3) {
        installConfig.dbUrl = document.getElementById('db-url').value;
        const redisUrlEl = document.getElementById('redis-url');
        if (redisUrlEl && installConfig.redisMode === 'N') {
            installConfig.redisUrl = redisUrlEl.value;
        }
        if (installConfig.targetProject === 'licensing') {
            currentStep = 5;
            updateStepUI();
            return;
        }
    } else if (currentStep === 4) {
        const licKeyEl = document.getElementById('license-key');
        const schoolNameEl = document.getElementById('school-name');
        const adminEmailEl = document.getElementById('admin-email');

        installConfig.licenseKey = licKeyEl ? licKeyEl.value.trim() : '';
        installConfig.schoolName = schoolNameEl ? schoolNameEl.value.trim() : '';
        installConfig.adminEmail = adminEmailEl ? adminEmailEl.value.trim() : '';

        // Default fallbacks
        if (!installConfig.schoolName) {
            installConfig.schoolName = (installConfig.deployScenario === 'onpremise') ? 'Sekolah Absenta' : 'Absenta Cloud Platform';
        }
        if (!installConfig.adminEmail) {
            installConfig.adminEmail = (installConfig.deployScenario === 'onpremise') ? 'admin@sekolah.sch.id' : 'admin@absenta.id';
        }
    } else if (currentStep === 5) {
        startInstallation();
        currentStep = 6;
        updateStepUI();
        return;
    }

    if (currentStep < 6) {
        currentStep++;
        updateStepUI();
    }
}

function prevStep() {
    if (currentStep === 5 && installConfig.targetProject === 'rfid-agent') {
        currentStep = 2;
        updateStepUI();
        return;
    }
    if (currentStep === 5 && installConfig.targetProject === 'licensing') {
        currentStep = 3;
        updateStepUI();
        return;
    }
    if (currentStep > 1) {
        currentStep--;
        updateStepUI();
    }
}

function renderSummary() {
    const summary = document.getElementById('summary-container');
    if (!summary) return;

    if (installConfig.targetProject === 'rfid-agent') {
        const readerInfo = installConfig.rfidReaderMode === 'SERIAL'
            ? `USB/Serial (${installConfig.rfidSerialPath})`
            : (installConfig.rfidReaderMode === 'TCP_SERVER'
                ? `TCP Server (Listen Port ${installConfig.rfidTcpPort})`
                : `TCP Client (${installConfig.rfidTcpHost}:${installConfig.rfidTcpPort})`);
        summary.innerHTML =
            '<strong>📡 Proyek Target:</strong> Absenta RFID Agent Headless (<code>rfid-agent</code>)<br>' +
            '<strong>📌 Target VM / Mini-PC:</strong> LINUX (' + installConfig.vpsIp + ' | User: ' + installConfig.vpsUser + ')<br>' +
            '<strong>🔑 SSH Key:</strong> ' + (installConfig.vpsKeyPath || installConfig.vpsKeyChoice || 'nginxonly.pem') + '<br>' +
            '<strong>🌐 URL Server Absenta Tujuan:</strong> ' + installConfig.rfidServerUrl + '<br>' +
            '<strong>🪪 Reader Awal:</strong> ' + installConfig.rfidDeviceName + ' (<code>' + installConfig.rfidDeviceId + '</code>)<br>' +
            '<strong>🔌 Koneksi Reader:</strong> ' + readerInfo + '<br>' +
            '<strong>📦 Komponen Terpasang:</strong> Node.js 20 LTS, PM2 (<code>absenta-rfid-agent</code>), SQLite Offline Queue, Auto-Startup Systemd';
        return;
    }

    if (installConfig.targetProject === 'licensing') {
        summary.innerHTML =
            '<strong>🛡️ Proyek Target:</strong> Server Lisensi Terisolasi (<code>licensing</code>)<br>' +
            '<strong>📌 Target Server:</strong> LINUX (' + installConfig.vpsIp + ' | User: ' + installConfig.vpsUser + ')<br>' +
            '<strong>🔑 SSH Key:</strong> ' + (installConfig.vpsKeyPath || installConfig.vpsKeyChoice || 'ls-key.pem') + '<br>' +
            '<strong>🌐 Domain Utama Server Lisensi:</strong> ' + installConfig.targetDomain + '<br>' +
            '<strong>🏷️ Domain Brand Portal (Multi-Brand):</strong> ' + (installConfig.brandDomains || 'eduhosta.id') + '<br>' +
            '<strong>☁️ Cloudflare API Token:</strong> ' + (installConfig.cfToken ? 'Terkonfigurasi (DNS-01 Caddy SSL)' : 'Gunakan bawaan .env / standar') + '<br>' +
            '<strong>🗄️ Database PostgreSQL:</strong> ' + (installConfig.postgresMode === 'Y' ? 'Otomatis Install Lokal' : 'Database Eksisting') + ' (' + installConfig.dbUrl + ')<br>' +
            '<strong>📦 Komponen Terpasang:</strong> Node.js 20, PM2, Caddy (Multi-Brand), WireGuard VPN, SNMPd, & Prisma Schema + EduHosta Seed';
        return;
    }

    let scenarioLabel = '🌐 saas-public (Cloud VPS Multi-Tenant, Let\'s Encrypt SSL)';
    if (installConfig.deployScenario === 'saas-local') {
        scenarioLabel = '🏠 saas-local (Server Rumah/Kantor Multi-Tenant + Wildcard SSL Sync)';
    } else if (installConfig.deployScenario === 'onpremise') {
        scenarioLabel = '🏫 onpremise (Dedicated 1 Sekolah: LAN Port 80 + Wildcard SSL Sync)';
    }

    let domainSummaryLabel = installConfig.deployScenario === 'onpremise' ? '🌐 Domain Akses Sekolah:' : '🌐 Domain Induk Platform:';
    let entityLabel = installConfig.deployScenario === 'onpremise' ? '🏫 Lembaga / Sekolah:' : '🏢 Platform / Identitas Node:';
    let adminLabel = installConfig.deployScenario === 'onpremise' ? '📧 Email Admin Sekolah:' : '👤 Email Super Admin:';

    summary.innerHTML =
        '<strong>📌 Target Server:</strong> ' + installConfig.targetOS.toUpperCase() + ' (' + (installConfig.targetOS === 'linux' ? installConfig.vpsIp : 'Localhost') + ')<br>' +
        '<strong>🚀 Skenario Akses:</strong> ' + scenarioLabel + '<br>' +
        '<strong>' + domainSummaryLabel + '</strong> ' + installConfig.targetDomain + '<br>' +
        '<strong>' + entityLabel + '</strong> ' + (installConfig.schoolName || '-') + '<br>' +
        '<strong>' + adminLabel + '</strong> ' + (installConfig.adminEmail || '-') + '<br>' +
        '<strong>🔌 Port Aplikasi:</strong> Backend ' + installConfig.backendPort + ' | Frontend ' + installConfig.frontendPort + '<br>' +
        '<strong>🕒 Zona Waktu:</strong> ' + (installConfig.defaultTimezone || 'Asia/Jakarta') + '<br>' +
        '<strong>🗄️ Database PostgreSQL:</strong> ' + (installConfig.postgresMode === 'Y' ? 'Otomatis Install Lokal' : 'Database Eksisting') + ' (' + installConfig.dbUrl + ')<br>' +
        '<strong>⚡ Redis Cache:</strong> ' + (installConfig.redisMode === 'Y' ? 'Otomatis Install Lokal di VPS' : 'Lewati / Eksternal (' + installConfig.redisUrl + ')') + '<br>' +
        '<strong>🛡️ Serial Key Lisensi Server:</strong> ' + (installConfig.licenseKey ? '<code style="color:#6ee7b7;font-weight:bold;">' + installConfig.licenseKey + '</code> (Terdaftar di api.absenta.id)' : '<span style="color:#f59e0b;">Belum diverifikasi / Trial Mode</span>');
}

function startInstallation() {
    fetch('/api/save-config', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(installConfig)
    })
    .then(() => {
        const consoleContainer = document.getElementById('terminal-logs');
        const progressBar = document.getElementById('install-progress-fill');
        const percentText = document.getElementById('install-progress-percent');
        const statusText = document.getElementById('install-progress-status');
        const finalAlert = document.getElementById('final-install-alert');

        consoleContainer.innerHTML = '>> Menghubungkan ke log stream instan...\n';
        let progress = 5;

        const eventSource = new EventSource('/api/stream-install');

        eventSource.onmessage = function(event) {
            const line = event.data;

            if (line === '[INSTALL_COMPLETE]') {
                eventSource.close();
                progressBar.style.width = '100%';
                percentText.innerHTML = '100%';
                statusText.innerHTML = 'Pemasangan Selesai Sukses! 🎉';
                
                if (installConfig.targetProject === 'rfid-agent') {
                    const agentUiUrl = `http://${installConfig.vpsIp}:3090`;
                    finalAlert.className = 'alert-box success';
                    finalAlert.style.padding = '18px';
                    finalAlert.style.borderRadius = '12px';
                    finalAlert.innerHTML = `
                        <div style="font-weight: 700; font-size: 16px; color: #34d399; margin-bottom: 6px;">
                            🎉 Absenta RFID Agent Headless Berhasil Terpasang!
                        </div>
                        <div style="font-size: 13px; color: #e2e8f0; line-height: 1.6; margin-bottom: 14px;">
                            Proses PM2 <code>absenta-rfid-agent</code> telah aktif di <strong>${installConfig.vpsIp}</strong> dan terhubung ke <code>${installConfig.rfidServerUrl}</code>.<br>
                            Kelola reader UHF, pantau log tap real-time, dan sinkronkan antrean SQLite langsung melalui Web Console Agent.
                        </div>
                        <div style="display: flex; gap: 10px; flex-wrap: wrap;">
                            <a href="${agentUiUrl}" target="_blank" class="btn btn-primary" style="text-decoration: none; padding: 9px 18px; font-size: 13.5px; font-weight: 700; display: inline-flex; align-items: center; gap: 6px;">
                                🌐 Buka Web UI Agent (${agentUiUrl})
                            </a>
                        </div>
                    `;
                    return;
                }

                const hostIp = (installConfig.vpsIp && installConfig.vpsIp !== 'localhost') ? installConfig.vpsIp : 'localhost';
                const ipUrl = `http://${hostIp}`;
                
                let domainUrl = '';
                if (installConfig.targetDomain && installConfig.targetDomain !== 'localhost' && !/^[0-9.]+$/.test(installConfig.targetDomain)) {
                    const proto = (installConfig.sslScenario === 'letsencrypt' || installConfig.sslScenario === 'cloudflare' || installConfig.sslScenario === 'sync') ? 'https://' : 'http://';
                    domainUrl = `${proto}${installConfig.targetDomain}`;
                }

                let buttonsHtml = `
                    <a href="${ipUrl}" target="_blank" class="btn btn-primary" style="text-decoration: none; padding: 9px 18px; font-size: 13.5px; font-weight: 700; display: inline-flex; align-items: center; gap: 6px;">
                        🌐 Buka Portal via IP Server (${ipUrl})
                    </a>
                `;

                if (domainUrl) {
                    buttonsHtml += `
                        <a href="${domainUrl}" target="_blank" class="btn btn-secondary" style="text-decoration: none; padding: 9px 18px; font-size: 13.5px; font-weight: 700; display: inline-flex; align-items: center; gap: 6px;">
                            🔗 Buka via Domain (${installConfig.targetDomain})
                        </a>
                    `;
                }

                finalAlert.className = 'alert-box success';
                finalAlert.style.padding = '18px';
                finalAlert.style.borderRadius = '12px';
                finalAlert.innerHTML = `
                    <div style="font-weight: 700; font-size: 16px; color: #34d399; margin-bottom: 6px;">
                        🎉 Pemasangan Selesai Sukses!
                    </div>
                    <div style="font-size: 13px; color: #e2e8f0; line-height: 1.6; margin-bottom: 14px;">
                        Layanan Web Server Caddy telah aktif dan siap melayani lalu lintas di <strong>Port 80/443</strong>.<br>
                        Port aplikasi internal (<code>${installConfig.frontendPort}</code> & <code>${installConfig.backendPort}</code>) telah diproteksi dan dirutekan secara otomatis.
                    </div>
                    <div style="display: flex; gap: 10px; flex-wrap: wrap;">
                        ${buttonsHtml}
                    </div>
                `;
                return;
            }

            if (line.startsWith('[INSTALL_FAILED]')) {
                eventSource.close();
                statusText.innerHTML = 'Deployment Gagal! ❌';
                finalAlert.className = 'alert-box error';
                finalAlert.innerHTML = '<strong>Instalasi Gagal!</strong><br>' + line;
                return;
            }

            const isError = line.startsWith('[ERROR]');
            const span = document.createElement('span');
            if (isError) span.style.color = 'var(--error)';
            span.appendChild(document.createTextNode(line + '\n'));
            consoleContainer.appendChild(span);
            consoleContainer.scrollTop = consoleContainer.scrollHeight;
        };
    });
}

document.addEventListener('DOMContentLoaded', () => {
    renderInstallProjectCatalog();
    selectTargetProject(installConfig.targetProject || 'absenta');
    selectScenario(installConfig.deployScenario || 'saas-local');
});
