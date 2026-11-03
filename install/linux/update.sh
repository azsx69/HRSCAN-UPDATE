#!/usr/bin/env bash
# update.sh — ดึง tag ล่าสุดมาใช้ แล้ว restart service
# ถ้า npm ci ล้มหรือ service ไม่ขึ้นหลังอัปเดต จะย้อนกลับเวอร์ชันเดิมอัตโนมัติ (เหมือน update.bat)
set -uo pipefail
source "$(dirname "$(readlink -f "$0")")/common.sh"
require_root
cd "$APP_DIR" || exit 1

echo "=== HRSCAN-UPDATE : อัปเดต ==="
echo
current=$(current_version)
echo " เวอร์ชันปัจจุบัน : $current"

echo " [*] ตรวจหาเวอร์ชันใหม่ ..."
as_app git fetch --tags --prune --quiet || { echo " [x] ดึงข้อมูลจาก GitHub ไม่สำเร็จ — ตรวจอินเทอร์เน็ต"; exit 1; }
latest=$(as_app git tag -l 'v*' --sort=-v:refname | head -n1)
[[ -n "$latest" ]] || { echo " [x] ไม่พบ tag เวอร์ชันบน GitHub"; exit 1; }
echo " เวอร์ชันล่าสุด   : $latest"

if [[ "$latest" == "$current" ]]; then
  echo
  echo " [OK] ใช้เวอร์ชันล่าสุดอยู่แล้ว ไม่ต้องอัปเดต"
  exit 0
fi

echo
ok=$(ask "อัปเดตจาก $current เป็น $latest หรือไม่? (Y/n)" Y)
if [[ "${ok,,}" == "n" ]]; then
  echo " ยกเลิก"
  exit 0
fi

# จำตำแหน่งเดิมไว้เผื่อต้องย้อนกลับ — ปกติเป็น tag ถ้าไม่ใช่ใช้ commit
prev=$(as_app git describe --tags --exact-match 2>/dev/null || as_app git rev-parse HEAD)

restore() {
  as_app git checkout --quiet "$prev"
  as_app npm ci --omit=dev --no-audit --no-fund >/dev/null
  [[ -n "$was_running" ]] && svc_start
}

was_running=""
if svc_is_active; then
  was_running=1
  echo " [*] หยุด service ..."
  svc_stop
fi

echo " [*] เปลี่ยนไปเวอร์ชัน $latest ..."
if ! as_app git checkout --quiet "$latest"; then
  echo " [x] เปลี่ยนเวอร์ชันไม่สำเร็จ — อาจมีไฟล์ถูกแก้ไว้ในเครื่อง"
  [[ -n "$was_running" ]] && svc_start
  exit 1
fi

echo " [*] ติดตั้ง dependency ..."
if ! as_app npm ci --omit=dev --no-audit --no-fund >/dev/null; then
  echo " [x] npm ci ไม่สำเร็จ — ย้อนกลับ $prev"
  restore
  exit 1
fi

if [[ -n "$was_running" ]]; then
  echo " [*] เปิด service ..."
  svc_start
  sleep 5
  if ! svc_is_active; then
    echo " [x] service ไม่ขึ้นหลังอัปเดต — ย้อนกลับ $prev อัตโนมัติ"
    restore
    echo "     ดูสาเหตุได้ที่: journalctl -u $SERVICE_NAME -n 50"
    exit 1
  fi
fi

echo
echo " [OK] อัปเดตเป็น $latest แล้ว"
echo "      การตั้งค่าและ cursor ไม่ถูกแตะ (config.ini/.env/state.json ไม่ได้อยู่ใน git)"
exit 0
