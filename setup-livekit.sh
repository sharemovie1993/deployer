#!/bin/bash
# ==============================================================================
# Script Pemasangan & Konfigurasi LiveKit SFU Server for Absenta (100+ Peserta)
# ==============================================================================

set -e

FORCE_REINSTALL=false
if [ "$1" == "--force" ] || [ "$FORCE_LIVEKIT" == "true" ]; then
  FORCE_REINSTALL=true
fi

# 0. Idempotency Guard
if [ "$FORCE_REINSTALL" = false ] && command -v livekit-server >/dev/null 2>&1 && [ -f /etc/livekit.yaml ] && systemctl is-active --quiet livekit-server 2>/dev/null; then
  echo "======================================================================"
  echo "  ✅ LIVEKIT SFU SERVER SUDAH TERPASANG & AKTIF BERJALAN (IDEMPOTENT)"
  echo "======================================================================"
  echo "  Status : Active (Running)"
  echo "  Binary : $(which livekit-server)"
  echo "  Config : /etc/livekit.yaml"
  echo "  (Gunakan bash setup-livekit.sh --force untuk menulis ulang konfigurasi)."
  echo "======================================================================"
  exit 0
fi

LK_PORT=7880
LK_TCP_PORT=7881
LK_UDP_START=50000
LK_UDP_END=60000

# Pertahankan key/secret eksisting jika sudah pernah dipasang
EXISTING_LINE=""
if [ -f /etc/livekit.yaml ]; then
  EXISTING_LINE=$(grep -E "^\s+absenta_" /etc/livekit.yaml 2>/dev/null | head -n 1 || true)
fi

if [ -n "$EXISTING_LINE" ]; then
  LK_KEY=$(echo "$EXISTING_LINE" | awk -F':' '{print $1}' | tr -d ' ')
  LK_SECRET=$(echo "$EXISTING_LINE" | awk -F':' '{print $2}' | tr -d ' ')
else
  LK_KEY="${LIVEKIT_API_KEY:-absenta_lk_$(openssl rand -hex 4)}"
  LK_SECRET="${LIVEKIT_API_SECRET:-$(openssl rand -hex 24)}"
fi

LISTENING_IP=$(hostname -I | awk '{print $1}')
PUBLIC_IP=$(curl -s4 --connect-timeout 3 -m 5 https://api.ipify.org 2>/dev/null || echo "${LISTENING_IP}")
[ -z "$PUBLIC_IP" ] && PUBLIC_IP="${LISTENING_IP}"

echo "======================================================================"
echo "  PEMASANGAN LIVEKIT SFU SERVER FOR ABSENTA (100+ GURU / PESERTA)"
echo "======================================================================"
echo "  - IP Server        : ${PUBLIC_IP} (LAN: ${LISTENING_IP})"
echo "  - Signaling Port   : ${LK_PORT} (WS/HTTP)"
echo "  - RTC TCP Port     : ${LK_TCP_PORT}"
echo "  - RTC UDP Range    : ${LK_UDP_START}:${LK_UDP_END}"
echo "======================================================================"

# 1. Install LiveKit Server binary
if ! command -v livekit-server >/dev/null 2>&1; then
  echo "📥 Mengunduh & memasang LiveKit Server..."
  curl -sSL https://get.livekit.io | bash
else
  echo "✓ livekit-server sudah terpasang ($(which livekit-server))."
fi

# 2. Tulis /etc/livekit.yaml
REDIS_BLOCK=""
if command -v redis-cli >/dev/null 2>&1 && redis-cli ping >/dev/null 2>&1; then
  REDIS_BLOCK="redis:\n  address: 127.0.0.1:6379"
fi

echo "📝 Menulis konfigurasi /etc/livekit.yaml..."
cat <<EOF > /etc/livekit.yaml
port: ${LK_PORT}
bind_addresses:
  - ""
rtc:
  tcp_port: ${LK_TCP_PORT}
  port_range_start: ${LK_UDP_START}
  port_range_end: ${LK_UDP_END}
  use_external_ip: true
keys:
  ${LK_KEY}: ${LK_SECRET}
room:
  max_participants: 200
  empty_timeout: 300
logging:
  level: info
EOF

if [ -n "$REDIS_BLOCK" ]; then
  printf "\n${REDIS_BLOCK}\n" >> /etc/livekit.yaml
fi

# 3. Buat systemd unit /etc/systemd/system/livekit-server.service
echo "⚙️ Mendaftarkan systemd service livekit-server..."
cat <<EOF > /etc/systemd/system/livekit-server.service
[Unit]
Description=LiveKit SFU Media Server for Absenta
After=network.target

[Service]
Type=simple
ExecStart=/usr/local/bin/livekit-server --config /etc/livekit.yaml
Restart=always
RestartSec=3
LimitNOFILE=65536

[Install]
WantedBy=multi-user.target
EOF

systemctl daemon-reload
systemctl enable livekit-server
systemctl restart livekit-server

# 4. Buka Firewall UFW jika aktif
if command -v ufw >/dev/null 2>&1 && ufw status | grep -q "Status: active"; then
  echo "🛡️ Membuka port UFW untuk LiveKit SFU..."
  ufw allow ${LK_PORT}/tcp >/dev/null 2>&1 || true
  ufw allow ${LK_TCP_PORT}/tcp >/dev/null 2>&1 || true
  ufw allow ${LK_UDP_START}:${LK_UDP_END}/udp >/dev/null 2>&1 || true
fi

# 5. Sinkronkan ke .env absenta_backend jika tersedia
ENV_FILE="/var/www/project-absenta/absenta_backend/.env"
if [ -f "$ENV_FILE" ]; then
  echo "🔗 Menyinkronkan LIVEKIT_* ke $ENV_FILE..."
  grep -q "^LIVEKIT_URL=" "$ENV_FILE" || echo "LIVEKIT_URL=ws://127.0.0.1:${LK_PORT}" >> "$ENV_FILE"
  grep -q "^LIVEKIT_PUBLIC_URL=" "$ENV_FILE" || echo "LIVEKIT_PUBLIC_URL=auto" >> "$ENV_FILE"
  grep -q "^LIVEKIT_API_KEY=" "$ENV_FILE" || echo "LIVEKIT_API_KEY=${LK_KEY}" >> "$ENV_FILE"
  grep -q "^LIVEKIT_API_SECRET=" "$ENV_FILE" || echo "LIVEKIT_API_SECRET=${LK_SECRET}" >> "$ENV_FILE"
fi

# 6. Tambahkan reverse proxy /livekit* ke /etc/caddy/Caddyfile jika Caddy terpasang dan belum ada
CADDY_FILE="/etc/caddy/Caddyfile"
if [ -f "$CADDY_FILE" ] && ! grep -q "/livekit" "$CADDY_FILE"; then
  echo "🌐 Menambahkan proxy /livekit* ke $CADDY_FILE..."
  sed -i "s|reverse_proxy /api/\*|handle_path /livekit* {\n        reverse_proxy 127.0.0.1:${LK_PORT}\n    }\n    reverse_proxy /api/*|" "$CADDY_FILE" || true
  systemctl reload caddy 2>/dev/null || true
fi

echo "======================================================================"
echo "  ✅ LIVEKIT SFU BERHASIL DIPASANG & AKTIF!"
echo "  - LIVEKIT_URL        : ws://127.0.0.1:${LK_PORT}"
echo "  - LIVEKIT_PUBLIC_URL : auto (ws/wss://<host>/livekit)"
echo "  - LIVEKIT_API_KEY    : ${LK_KEY}"
echo "======================================================================"
