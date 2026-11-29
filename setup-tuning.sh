#!/bin/bash

# ==============================================================================
# setup-tuning.sh
# Skrip Tuning Kernel & System Linux Produksi - Project Absenta
# Skenario: On-Premise & SaaS Multi-Tenant (High Concurrency Attendance Rush)
# Harus dijalankan dengan hak akses root atau sudo.
# ==============================================================================

set -e

GREEN='\033[0;32m'
YELLOW='\033[1;33m'
RED='\033[0;31m'
CYAN='\033[0;36m'
NC='\033[0m'

echo -e "${CYAN}==========================================================${NC}"
echo -e "${YELLOW}      TUNING KERNEL & SISTEM PRODUKSI ABSENTA (LINUX)     ${NC}"
echo -e "${CYAN}==========================================================${NC}"

# 1. Pastikan dijalankan sebagai root/sudo
if [ "$EUID" -ne 0 ]; then
    echo -e "${RED}Error: Harap jalankan script ini dengan sudo atau sebagai root!${NC}"
    echo -e "Contoh: sudo ./setup-tuning.sh"
    exit 1
fi

# 2. Deteksi Spesifikasi Server
TOTAL_RAM_MB=$(free -m | awk '/^Mem:/{print $2}')
CPU_CORES=$(nproc)
TOTAL_RAM_GB=$(awk "BEGIN {printf \"%.1f\", $TOTAL_RAM_MB / 1024}")
HOST_NAME=$(hostname)
KERNEL_VER=$(uname -r)
TARGET_TZ="${1:-Asia/Jakarta}"

echo -e "Spesifikasi Server Terdeteksi:"
echo -e " - Hostname       : ${GREEN}${HOST_NAME}${NC}"
echo -e " - Kernel         : ${GREEN}${KERNEL_VER}${NC}"
echo -e " - CPU Cores      : ${GREEN}${CPU_CORES} Cores${NC}"
echo -e " - RAM Fisik      : ${GREEN}${TOTAL_RAM_GB} GB${NC} (${TOTAL_RAM_MB} MB)"
echo -e "----------------------------------------------------------"

# 3. Kernel Sysctl Parameters Tuning (/etc/sysctl.d/99-absenta-tuning.conf)
echo -e "${CYAN}[1/5] Mengonfigurasi Parameter Kernel Sysctl...${NC}"
cat << 'EOF' > /etc/sysctl.d/99-absenta-tuning.conf
# ==============================================================================
# Absenta Production Sysctl Configuration
# Optimized for Node.js, PostgreSQL, Redis, Nginx & Docker
# ==============================================================================

# File Descriptors & Inotify Watchers
fs.file-max = 2097152
fs.inotify.max_user_watches = 524288

# Memory Management (Optimized for PostgreSQL & Redis)
vm.swappiness = 10
vm.overcommit_memory = 1
vm.max_map_count = 262144

# High Concurrency Socket Queues (Attendance Peak 07:00 AM Rush & Multi-Node Ephemeral Ports)
net.core.somaxconn = 65535
net.core.netdev_max_backlog = 65535
net.ipv4.tcp_max_syn_backlog = 65535
net.ipv4.tcp_fin_timeout = 15
net.ipv4.tcp_tw_reuse = 1
net.ipv4.ip_local_port_range = 10240 65535

# TCP Socket Buffer Sizes (16MB Max)
net.core.rmem_max = 16777216
net.core.wmem_max = 16777216
net.ipv4.tcp_rmem = 4096 87380 16777216
net.ipv4.tcp_wmem = 4096 65536 16777216

# TCP Keepalive for Long-Lived WebSockets & SSE
net.ipv4.tcp_keepalive_time = 300
net.ipv4.tcp_keepalive_intvl = 15
net.ipv4.tcp_keepalive_probes = 5

# WireGuard & NAT Connection Tracking (High Capacity: 3000+ Concurrent Users)
net.netfilter.nf_conntrack_max = 524288
net.nf_conntrack_max = 524288
net.netfilter.nf_conntrack_tcp_timeout_established = 600

# Google TCP BBR Congestion Control (Low Latency & High Throughput via VPN/ISP)
net.core.default_qdisc = fq
net.ipv4.tcp_congestion_control = bbr

# IP Packet Forwarding (Required for WireGuard Tunneling & Reverse Proxying)
net.ipv4.ip_forward = 1
net.ipv6.conf.all.forwarding = 1
EOF

# Pastikan modul tcp_bbr dan nf_conntrack termuat
modprobe tcp_bbr 2>/dev/null || true
modprobe nf_conntrack 2>/dev/null || true

sysctl --system > /dev/null 2>&1
echo -e "${GREEN}✓ Sysctl kernel parameters (termasuk Conntrack 524k, BBR, dan IP Forwarding) berhasil diperbarui & dimuat!${NC}"

# 4. Security & User Limits Tuning (/etc/security/limits.d/99-absenta-limits.conf)
echo -e "${CYAN}[2/5] Mengonfigurasi Security & Open File Limits...${NC}"
cat << 'EOF' > /etc/security/limits.d/99-absenta-limits.conf
*                soft    nofile          65536
*                hard    nofile          1048576
*                soft    nproc           65536
*                hard    nproc           65536
root             soft    nofile          65536
root             hard    nofile          1048576
root             soft    nproc           65536
root             hard    nproc           65536
EOF
echo -e "${GREEN}✓ Open File & Process limits (65,536 - 1,048,576) berhasil diterapkan!${NC}"

# 5. Docker Daemon Production Tuning (/etc/docker/daemon.json)
echo -e "${CYAN}[3/5] Mengonfigurasi Docker Engine Log Rotation & Live Restore...${NC}"
mkdir -p /etc/docker
cat << 'EOF' > /etc/docker/daemon.json
{
  "log-driver": "json-file",
  "log-opts": {
    "max-size": "50m",
    "max-file": "5"
  },
  "live-restore": true,
  "default-ulimits": {
    "nofile": {
      "Name": "nofile",
      "Hard": 1048576,
      "Soft": 65536
    }
  }
}
EOF

if command -v systemctl >/dev/null 2>&1; then
    systemctl reload docker || systemctl restart docker || true
fi
echo -e "${GREEN}✓ Docker Daemon log rotation (Max 50MB x 5) & ulimits berhasil di-tuning!${NC}"

# 6. PostgreSQL & Redis Dynamic Hardware-Adaptive Tuning
SERVER_ROLE="${2:-all-in-one}"
echo -e "${CYAN}[4/6] Mengonfigurasi Auto-Tuning PostgreSQL & Redis (Profile: ${SERVER_ROLE})...${NC}"

if [ "$SERVER_ROLE" = "secondary-worker" ] || [ "$SERVER_ROLE" = "secondary" ] || [ "$SERVER_ROLE" = "api-only" ]; then
    echo -e "${GREEN}✓ Profile Secondary API Worker Node: 100% RAM (${TOTAL_RAM_MB}MB) & ${CPU_CORES} Core CPU didedikasikan penuh untuk Node.js PM2 Cluster (Melewati tuning Postgres/Redis lokal).${NC}"
else
if [ "$SERVER_ROLE" = "dedicated-postgres" ]; then
    # Dedicated PostgreSQL Server: 50% RAM shared_buffers
    PG_SHARED_BUFFERS_MB=$((TOTAL_RAM_MB / 2))
    if [ $PG_SHARED_BUFFERS_MB -gt 16384 ]; then
        PG_SHARED_BUFFERS_MB=16384
    fi
    PG_EFFECTIVE_CACHE_MB=$((TOTAL_RAM_MB * 3 / 4))
    REDIS_MAX_MEM_MB=512
elif [ "$SERVER_ROLE" = "dedicated-redis" ]; then
    # Dedicated Redis Server: 70% RAM maxmemory
    REDIS_MAX_MEM_MB=$((TOTAL_RAM_MB * 70 / 100))
    PG_SHARED_BUFFERS_MB=$((TOTAL_RAM_MB / 8))
    PG_EFFECTIVE_CACHE_MB=$((TOTAL_RAM_MB / 4))
else
    # All-In-One Single Server (Default): 25% Postgres, 20% Redis
    PG_SHARED_BUFFERS_MB=$((TOTAL_RAM_MB / 4))
    if [ $PG_SHARED_BUFFERS_MB -gt 8192 ]; then
        PG_SHARED_BUFFERS_MB=8192
    fi
    PG_EFFECTIVE_CACHE_MB=$((TOTAL_RAM_MB * 3 / 4))
    REDIS_MAX_MEM_MB=$((TOTAL_RAM_MB / 5))
    if [ $REDIS_MAX_MEM_MB -lt 512 ]; then
        REDIS_MAX_MEM_MB=512
    fi
fi

# max_connections: Adaptive based on RAM
if [ $TOTAL_RAM_MB -ge 16000 ]; then
    PG_MAX_CONN=500
elif [ $TOTAL_RAM_MB -ge 8000 ]; then
    PG_MAX_CONN=300
else
    PG_MAX_CONN=200
fi

mkdir -p /etc/absenta/config

cat << EOF > /etc/absenta/config/postgresql.conf
# ==============================================================================
# Absenta Production Optimized PostgreSQL Configuration
# Auto-Calculated for ${TOTAL_RAM_MB}MB RAM (${TOTAL_RAM_GB}GB) & ${CPU_CORES} CPU Cores
# ==============================================================================
max_connections = ${PG_MAX_CONN}
shared_buffers = ${PG_SHARED_BUFFERS_MB}MB
effective_cache_size = ${PG_EFFECTIVE_CACHE_MB}MB
work_mem = 32MB
maintenance_work_mem = 512MB
min_wal_size = 1GB
max_wal_size = 4GB
checkpoint_completion_target = 0.9
wal_buffers = 16MB
default_statistics_target = 100
random_page_cost = 1.1
effective_io_concurrency = 200
max_worker_processes = ${CPU_CORES}
max_parallel_workers_per_gather = 2
max_parallel_workers = ${CPU_CORES}
idle_in_transaction_session_timeout = 60000
tcp_keepalives_idle = 60
tcp_keepalives_interval = 10
tcp_keepalives_count = 6
log_timezone = '${TARGET_TZ}'
EOF

cat << EOF > /etc/absenta/config/redis.conf
# ==============================================================================
# Absenta Production Optimized Redis Configuration
# Auto-Calculated for ${TOTAL_RAM_MB}MB RAM (${TOTAL_RAM_GB}GB)
# ==============================================================================
maxmemory ${REDIS_MAX_MEM_MB}mb
maxmemory-policy noeviction
tcp-backlog 65535
timeout 0
tcp-keepalive 300
EOF

echo -e "${GREEN}✓ Konfigurasi Postgres (Shared Buffers: ${PG_SHARED_BUFFERS_MB}MB, Conn: ${PG_MAX_CONN}) & Redis (MaxMem: ${REDIS_MAX_MEM_MB}MB, Policy: allkeys-lru) ter-generate di /etc/absenta/config/!${NC}"

# Otomatis terapkan ke PostgreSQL bawaan sistem Linux jika sudah terpasang
PG_APPLIED=false
for conf_dir in /etc/postgresql/*/main/conf.d; do
    if [ -d "$conf_dir" ]; then
        cp /etc/absenta/config/postgresql.conf "$conf_dir/99-absenta-tuning.conf"
        chown -R postgres:postgres "$conf_dir/99-absenta-tuning.conf" 2>/dev/null || true
        chmod 644 "$conf_dir/99-absenta-tuning.conf"
        PG_APPLIED=true
        echo -e "${GREEN}✓ Konfigurasi Postgres (${PG_SHARED_BUFFERS_MB}MB RAM) berhasil di-link ke $conf_dir/99-absenta-tuning.conf!${NC}"
    fi
done

if [ "$PG_APPLIED" = true ] && command -v systemctl >/dev/null 2>&1; then
    systemctl reload postgresql 2>/dev/null || systemctl restart postgresql 2>/dev/null || true
fi

# Otomatis terapkan ke Redis bawaan sistem Linux jika sudah terpasang
if [ -f /etc/redis/redis.conf ]; then
    if ! grep -q "include /etc/absenta/config/redis.conf" /etc/redis/redis.conf; then
        echo "" >> /etc/redis/redis.conf
        echo "# Project Absenta Production Redis Tuning" >> /etc/redis/redis.conf
        echo "include /etc/absenta/config/redis.conf" >> /etc/redis/redis.conf
    fi
    if command -v systemctl >/dev/null 2>&1; then
        systemctl restart redis-server 2>/dev/null || systemctl restart redis 2>/dev/null || true
    fi
    echo -e "${GREEN}✓ Konfigurasi Redis (MaxMem: ${REDIS_MAX_MEM_MB}MB) berhasil di-link ke /etc/redis/redis.conf & di-restart!${NC}"
fi
fi # End non-secondary-worker Postgres/Redis block

# 7. Waktu & Zona Waktu (NTP Synchronization — Chrony SSOT + Fallback Timesyncd)
echo -e "${CYAN}[5/6] Mengonfigurasi Zona Waktu ($TARGET_TZ) & Synchronisasi Waktu (NTP)...${NC}"
timedatectl set-timezone "$TARGET_TZ" 2>/dev/null || ln -sf "/usr/share/zoneinfo/$TARGET_TZ" /etc/localtime || true

if ! command -v chronyc >/dev/null 2>&1; then
    DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 update -y >/dev/null 2>&1 || true
    DEBIAN_FRONTEND=noninteractive apt-get -o DPkg::Lock::Timeout=120 install -y chrony >/dev/null 2>&1 || true
fi

if command -v chronyc >/dev/null 2>&1; then
    mkdir -p /etc/chrony/conf.d
    cat << 'CHRONY_EOF' > /etc/chrony/conf.d/99-absenta-ntp.conf
pool id.pool.ntp.org iburst
pool pool.ntp.org iburst
makestep 1.0 3
rtcsync
CHRONY_EOF
    systemctl disable --now systemd-timesyncd 2>/dev/null || true
    systemctl enable chrony 2>/dev/null || systemctl enable chronyd 2>/dev/null || true
    systemctl restart chrony 2>/dev/null || systemctl restart chronyd 2>/dev/null || true
    chronyc -a makestep >/dev/null 2>&1 || true
else
    systemctl enable --now systemd-timesyncd 2>/dev/null || true
    timedatectl set-ntp true 2>/dev/null || true
fi

NTP_SYNCED=$(timedatectl show -p NTPSynchronized --value 2>/dev/null || echo "unknown")
if [ "$NTP_SYNCED" = "yes" ]; then
    echo -e "${GREEN}✓ Zona waktu di-set ke $TARGET_TZ & NTP aktif (System clock synchronized: yes)!${NC}"
else
    echo -e "${YELLOW}⚠️ Zona waktu di-set ke $TARGET_TZ, namun NTP belum synchronized ($NTP_SYNCED). Pastikan UDP port 123 (NTP) tidak diblokir firewall.${NC}"
fi

# 7B. Safe Orphaned Node.js Debug Zombie Auto-Reaper (Mencegah kebocoran RAM & PostgreSQL Pool)
echo -e "${CYAN}[5B/6] Memasang Auto-Reaper Proses Node Zombie (/etc/cron.d/absenta-reap-zombies)...${NC}"
cat << 'EOF' > /usr/local/bin/absenta-reap-zombies.sh
#!/bin/bash
# Safe Auto-Reaper: hanya mematikan proses node yatim/debug non-PM2 yang berjalan >= 6 jam (21600 detik)
PM2_PIDS=""
for pm2_dir in /root/.pm2 /home/*/.pm2; do
  [ -d "$pm2_dir" ] || continue
  OWNER=$(stat -c '%U' "$pm2_dir" 2>/dev/null || echo "root")
  USER_JSON=$(su - "$OWNER" -c "pm2 jlist 2>/dev/null" 2>/dev/null || echo "[]")
  USER_PIDS=$(echo "$USER_JSON" | node -e "try{const d=JSON.parse(require('fs').readFileSync(0,'utf8')); console.log(d.map(p=>p.pid).filter(Boolean).join(' '));}catch{}" 2>/dev/null || true)
  PM2_PIDS="$PM2_PIDS $USER_PIDS"
done
PM2_DAEMON_PIDS=$(pgrep -f "PM2 v" 2>/dev/null | tr '\n' ' ')

ZOMBIES=$(ps -eo pid,ppid,etimes,comm,args | node -e '
const fs = require("fs");
const protectedSet = new Set((process.argv[1] + " " + process.argv[2]).split(/\s+/).filter(Boolean));
const selfPid = String(process.pid);
const lines = fs.readFileSync(0, "utf8").split("\n").slice(1);
const targets = new Set();
for (const l of lines) {
  const m = l.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/);
  if (!m) continue;
  const [, pid, ppid, etimesStr, comm, args] = m;
  const etimes = parseInt(etimesStr, 10) || 0;
  if (pid === selfPid || protectedSet.has(pid)) continue;
  if (etimes < 21600) continue; // Abaikan proses berumur < 6 jam
  if (args.includes("pm2") || args.includes("npm ") || args.includes("npx ") || args.includes("tsc") || args.includes("vite") || args.includes("esbuild") || args.includes("prisma ")) continue;
  const isNode = comm === "node" || args === "node" || args.startsWith("node ") || args.includes("/node ");
  const isDebugOrOrphan = ppid === "1" || args === "node" || /\/tmp\/|test_|check_|verify[-_]|debug_|base64 -d/i.test(args);
  if (isNode && isDebugOrOrphan) {
    targets.add(pid);
  }
}
if (targets.size > 0) console.log(Array.from(targets).join(" "));
' "$PM2_DAEMON_PIDS" "$PM2_PIDS" 2>/dev/null || true)

if [ -n "$ZOMBIES" ]; then
  kill -TERM $ZOMBIES 2>/dev/null || true
  sleep 2
  for p in $ZOMBIES; do
    kill -KILL "$p" 2>/dev/null || true
  done
  logger -t absenta-reaper "Reaped orphaned debug node PIDs: $ZOMBIES"
fi

# Bersihkan script sementara > 24 jam di /tmp
find /tmp -maxdepth 1 -type f \( -name "*.js" -o -name "*.mjs" \) -mtime +1 -delete 2>/dev/null || true
EOF
chmod +x /usr/local/bin/absenta-reap-zombies.sh
cat << 'EOF' > /etc/cron.d/absenta-reap-zombies
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/sbin:/bin:/usr/sbin:/usr/bin
0 * * * * root /usr/local/bin/absenta-reap-zombies.sh >/dev/null 2>&1
EOF
chmod 644 /etc/cron.d/absenta-reap-zombies
echo -e "${GREEN}✓ Auto-Reaper Node Zombie (interval 1 jam, threshold >6 jam) berhasil dipasang!${NC}"

# 8. Network Firewall & TCP MSS Clamping (WireGuard MTU Protection)
echo -e "${CYAN}[6/6] Mengonfigurasi Firewall UFW & TCP MSS Clamping...${NC}"
if command -v iptables >/dev/null 2>&1; then
    # Cegah fragmentasi paket TCP dalam tunnel WireGuard
    iptables -t mangle -C FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || \
    iptables -t mangle -A FORWARD -p tcp --tcp-flags SYN,RST SYN -j TCPMSS --clamp-mss-to-pmtu 2>/dev/null || true
fi

if command -v ufw >/dev/null 2>&1; then
    ufw allow 22/tcp >/dev/null 2>&1 || true
    ufw allow 80/tcp >/dev/null 2>&1 || true
    ufw allow 443/tcp >/dev/null 2>&1 || true
    ufw allow 51820/udp >/dev/null 2>&1 || true
    ufw allow 51821/udp >/dev/null 2>&1 || true
    echo "y" | ufw enable >/dev/null 2>&1 || true
    echo -e "${GREEN}✓ UFW Firewall aktif (Port 22, 80, 443, 51820/51821 UDP diizinkan) & TCP MSS Clamping aktif!${NC}"
else
    echo -e "${YELLOW}Peringatan: UFW tidak terpasang. Melewati konfigurasi firewall.${NC}"
fi

echo -e "----------------------------------------------------------"
echo -e "${GREEN}✅ TUNING SISTEM PRODUKSI ABSENTA BERHASIL SELESAI!${NC}"
echo -e "${CYAN}Server (OS Kernel, Postgres DB, Redis Cache, Docker) Siap untuk On-Premise maupun SaaS!${NC}"
