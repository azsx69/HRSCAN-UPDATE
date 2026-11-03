#!/usr/bin/env bash
# install.sh — ติดตั้ง HRSCAN-UPDATE บน Raspberry Pi (Raspberry Pi OS Lite 64-bit)
#   sudo bash install.sh                    ตั้งค่าใหม่ทีละข้อ
#   sudo bash install.sh --from ~/from-pc   ใช้ config.ini / .env / state.json ที่ยกมาจาก PC
# สั่งซ้ำได้: ไม่ clone ซ้ำ ไม่เปลี่ยนเวอร์ชันที่ใช้อยู่ ไม่ทับ config ที่มีอยู่
# ไฟล์นี้ถูกดาวน์โหลดมารันก่อนมี repo ในเครื่อง จึง source common.sh ได้หลัง clone เท่านั้น
set -uo pipefail

# ต้องตรงกับ common.sh
APP_DIR="/opt/hrscan-update"
APP_USER="hrscan"
REPO_URL="https://github.com/azsx69/HRSCAN-UPDATE.git"

if [[ $EUID -ne 0 ]]; then
  echo " [x] ต้องรันด้วย sudo — เช่น sudo bash $0"
  exit 1
fi

from_dir=""
if [[ "${1:-}" == "--from" ]]; then
  from_dir="${2:-}"
  if [[ -z "$from_dir" || ! -d "$from_dir" ]]; then
    echo " [x] ไม่พบโฟลเดอร์ --from: ${from_dir:-(ไม่ได้ระบุ)}"
    exit 1
  fi
elif [[ -n "${1:-}" ]]; then
  echo " [x] วิธีใช้: sudo bash $0 [--from <โฟลเดอร์ที่มี config.ini/.env/state.json>]"
  exit 1
fi

echo "=== HRSCAN-UPDATE : ติดตั้งบน Raspberry Pi ==="
echo

echo " [*] ติดตั้ง git / curl ..."
apt-get update -qq && apt-get install -y -qq git curl ca-certificates >/dev/null || {
  echo " [x] apt-get ไม่สำเร็จ — ตรวจอินเทอร์เน็ต"
  exit 1
}

# -- Node 22 LTS จาก NodeSource (ของ apt ใน Pi OS เก่าเกินไป) --
node_major=$(node -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)
if [[ "$node_major" -lt 22 ]]; then
  echo " [*] ติดตั้ง Node.js 22 ..."
  curl -fsSL https://deb.nodesource.com/setup_22.x | bash - >/dev/null && apt-get install -y -qq nodejs >/dev/null || {
    echo " [x] ติดตั้ง Node.js ไม่สำเร็จ"
    exit 1
  }
fi
echo "      node $(node --version)"

# -- ผู้ใช้ระบบของ service: ไม่มี shell login และไม่ใช่ root --
if ! id "$APP_USER" >/dev/null 2>&1; then
  useradd --system --create-home --home-dir "/var/lib/$APP_USER" --shell /usr/sbin/nologin "$APP_USER"
fi

# -- clone ครั้งแรกเท่านั้น แล้วใช้ tag ล่าสุด (เวอร์ชันถัดไปเปลี่ยนผ่าน update.sh) --
if [[ ! -d "$APP_DIR/.git" ]]; then
  if [[ -d "$APP_DIR" && -n "$(ls -A "$APP_DIR")" ]]; then
    echo " [x] $APP_DIR มีไฟล์อยู่แต่ไม่ใช่ repo — ย้ายออกก่อนแล้วสั่งใหม่"
    exit 1
  fi
  mkdir -p "$APP_DIR"
  chown "$APP_USER:$APP_USER" "$APP_DIR"
  echo " [*] ดาวน์โหลดโปรแกรม ..."
  sudo -u "$APP_USER" -H git clone --quiet "$REPO_URL" "$APP_DIR" || { echo " [x] clone ไม่สำเร็จ"; exit 1; }
  latest=$(sudo -u "$APP_USER" -H git -C "$APP_DIR" tag -l 'v*' --sort=-v:refname | head -n1)
  if [[ -n "$latest" ]]; then
    sudo -u "$APP_USER" -H git -C "$APP_DIR" checkout --quiet "$latest"
  fi
fi

source "$APP_DIR/install/linux/common.sh"
cd "$APP_DIR" || exit 1
echo "      เวอร์ชัน $(current_version)"

echo " [*] ติดตั้ง dependency ..."
as_app npm ci --omit=dev --no-audit --no-fund >/dev/null || { echo " [x] npm ci ไม่สำเร็จ"; exit 1; }

# -- เวลา: deviceClock ตั้งนาฬิกาเครื่องสแกนเฉพาะเมื่อเครื่องนี้เป็นเวลาไทยและเดินตรง --
timedatectl set-timezone Asia/Bangkok
timedatectl set-ntp true

# -- ยกค่าจาก PC มา: ตรวจ source ก่อนคัดลอกอะไรทั้งนั้น และไม่ทับไฟล์ที่มีอยู่แล้ว --
if [[ -n "$from_dir" ]]; then
  if [[ -f "$from_dir/config.ini" ]]; then
    require_device_source "$from_dir/config.ini" || exit 1
  fi
  for f in config.ini .env state.json; do
    if [[ ! -f "$from_dir/$f" ]]; then
      continue
    elif [[ -f "$APP_DIR/$f" ]]; then
      echo " [!] มี $f อยู่แล้ว — ไม่ทับ (ลบเองก่อนถ้าต้องการใช้ของ PC)"
    else
      install -o "$APP_USER" -g "$APP_USER" -m 640 "$from_dir/$f" "$APP_DIR/$f"
      echo "      คัดลอก $f จาก PC แล้ว"
    fi
  done
  [[ -f .env ]] && chmod 600 .env
fi

if [[ ! -f config.ini ]]; then
  bash "$APP_DIR/install/linux/setup.sh" || exit 1
fi
require_device_source config.ini || exit 1

echo " [*] ติดตั้ง service ..."
if ! install_service; then
  echo " [x] service ไม่ขึ้น — ดูสาเหตุ: journalctl -u $SERVICE_NAME -n 50"
  exit 1
fi

echo
echo " [OK] ติดตั้งเสร็จ service ทำงานแล้ว"
echo "      เมนู: sudo bash $APP_DIR/install/linux/menu.sh"
[[ -n "$from_dir" ]] && echo "      ลบโฟลเดอร์ $from_dir ทิ้งได้แล้ว (มี service key อยู่ในนั้น)"
exit 0
