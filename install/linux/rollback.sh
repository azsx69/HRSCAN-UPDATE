#!/usr/bin/env bash
# rollback.sh — ย้อนกลับไปเวอร์ชันก่อนหน้า (หรือเวอร์ชันที่เลือก) เหมือน rollback.bat
set -uo pipefail
source "$(dirname "$(readlink -f "$0")")/common.sh"
require_root
cd "$APP_DIR" || exit 1

echo "=== HRSCAN-UPDATE : ย้อนเวอร์ชัน ==="
echo
current=$(current_version)
echo " เวอร์ชันปัจจุบัน : $current"
echo
echo " เวอร์ชันที่มี:"
tags=$(as_app git tag -l 'v*' --sort=-v:refname)
echo "$tags"

# tag ตัวถัดจากปัจจุบัน (เรียงใหม่ไปเก่า)
prev=$(echo "$tags" | awk -v cur="$current" 'seen { print; exit } $0 == cur { seen = 1 }')
if [[ -z "$prev" ]]; then
  echo
  echo " [x] ไม่มีเวอร์ชันเก่ากว่านี้ให้ย้อนกลับ"
  exit 1
fi

echo
target=$(ask "ย้อนไปเวอร์ชัน" "$prev")
if ! echo "$tags" | grep -qxF "$target"; then
  echo " [x] ไม่มีเวอร์ชัน $target"
  exit 1
fi

echo
ok=$(ask "ยืนยันย้อนจาก $current ไป $target หรือไม่? (y/N)" N)
if [[ "${ok,,}" != "y" ]]; then
  echo " ยกเลิก"
  exit 0
fi

was_running=""
if svc_is_active; then
  was_running=1
  svc_stop
fi

if ! as_app git checkout --quiet "$target"; then
  echo " [x] เปลี่ยนเวอร์ชันไม่สำเร็จ"
  [[ -n "$was_running" ]] && svc_start
  exit 1
fi
as_app npm ci --omit=dev --no-audit --no-fund >/dev/null || echo " [!] npm ci ไม่สำเร็จ — ดูข้อความด้านบน"
[[ -n "$was_running" ]] && svc_start

echo
echo " [OK] ย้อนกลับเป็น $target แล้ว"
exit 0
