#!/usr/bin/env bash
# menu.sh — เมนูหลักบน Raspberry Pi (ผู้ดูแล SSH เข้ามาแล้วสั่ง sudo bash menu.sh)
# ข้อเหมือน menu.bat ทุกข้อ ต่างที่ข้อ 3 ดู log สด และ service จัดการด้วย systemd
set -uo pipefail
HERE="$(dirname "$(readlink -f "$0")")"
source "$HERE/common.sh"
require_root
cd "$APP_DIR" || exit 1

today_log() { echo "$APP_DIR/logs/sync-$(date +%F).log"; }

pause() { read -r -p "กด Enter เพื่อกลับเมนู ..." _; }

show_status() {
  echo
  echo "===== สถานะ HRSCAN-UPDATE ====="
  echo "service       : $(systemctl is-active "$SERVICE_NAME" 2>/dev/null)"
  as_app node src/cli.mjs status
  echo
  echo "===== log ล่าสุด 20 บรรทัด ====="
  if [[ -f "$(today_log)" ]]; then tail -n 20 "$(today_log)"; else echo "  ยังไม่มี log ของวันนี้ที่ $(today_log)"; fi
  echo
  # แทน logs/service.err.log ของ NSSM — error ที่ทำให้ service ล้มอยู่ใน journald
  echo "===== journald ล่าสุด 10 บรรทัด ====="
  journalctl -u "$SERVICE_NAME" -n 10 --no-pager
}

sync_menu() {
  echo
  echo "   1. sync เดี๋ยวนี้ (ส่งต่อจากที่ค้างไว้)"
  echo "   2. ดึงข้อมูลย้อนหลังตามช่วงวันที่"
  echo "   3. นำเข้าพนักงานจากคิว Supabase เดี๋ยวนี้"
  echo "   4. อ่านรายชื่อผู้ใช้ทั้งเครื่องขึ้น inventory เดี๋ยวนี้"
  echo "   0. กลับ"
  read -r -p "เลือก: " s
  case "$s" in
    1) run_cli sync-now; pause ;;
    2)
      echo
      echo " ดึงย้อนหลังไม่กระทบตัวจำของ service และสั่งซ้ำช่วงเดิมได้ ข้อมูลไม่ซ้ำ"
      read -r -p "ตั้งแต่วันที่ YYYY-MM-DD: " dfrom
      read -r -p "ถึงวันที่ YYYY-MM-DD (รวมทั้งวัน): " dto
      if [[ -z "$dfrom" || -z "$dto" ]]; then echo " ยกเลิก"; else run_cli sync-range "$dfrom" "$dto"; fi
      pause ;;
    3) run_cli import-users-now; pause ;;
    4) run_cli sync-inventory-now; pause ;;
  esac
}

svc_menu() {
  echo
  echo "   1. Start   2. Stop   3. Restart   0. กลับ"
  read -r -p "เลือก: " s
  case "$s" in
    1) svc_start ;;
    2) svc_stop ;;
    3) systemctl restart "$SERVICE_NAME" ;;
    *) return ;;
  esac
  systemctl status "$SERVICE_NAME" --no-pager -n 0
  pause
}

uninstall_service() {
  ok=$(ask "ถอน service? ข้อมูล config/state/log ยังอยู่ครบ (y/N)" N)
  [[ "${ok,,}" == "y" ]] || { echo " ยกเลิก"; return; }
  systemctl disable --now "$SERVICE_NAME"
  rm -f "$UNIT_FILE"
  systemctl daemon-reload
  echo " [OK] ถอน service แล้ว — ติดตั้งกลับได้จากข้อ 10"
}

while true; do
  clear
  echo "========= HRSCAN-UPDATE (Raspberry Pi) ========="
  echo "  service : $(systemctl is-active "$SERVICE_NAME" 2>/dev/null)        เวอร์ชัน : $(current_version)"
  echo
  as_app node src/cli.mjs status
  echo
  echo "  --- ใช้งานประจำ ---"
  echo "   1. ดูสถานะ + log ล่าสุด"
  echo "   2. ดู log วันนี้ทั้งไฟล์"
  echo "   3. ดู log สด (Ctrl+C เพื่อกลับ)"
  echo "   4. ทดสอบการเชื่อมต่อ (เครื่องสแกน / Supabase)"
  echo "   5. สั่ง sync เดี๋ยวนี้ / ดึงย้อนหลัง"
  echo
  echo "  --- ตั้งค่า ---"
  echo "   6. แก้ไขการตั้งค่า"
  echo "   7. Start / Stop / Restart service"
  echo
  echo "  --- ติดตั้งและอัปเดต ---"
  echo "   8. อัปเดตเป็นเวอร์ชันล่าสุด"
  echo "   9. ย้อนกลับเวอร์ชันก่อนหน้า"
  echo "  10. ติดตั้ง service ใหม่"
  echo "  11. ถอน service"
  echo
  echo "   0. ออก"
  echo
  read -r -p "เลือก: " ch
  case "$ch" in
    1) show_status; pause ;;
    2) if [[ -f "$(today_log)" ]]; then less "$(today_log)"; else echo "  ยังไม่มี log ของวันนี้"; pause; fi ;;
    3)
      if [[ -f "$(today_log)" ]]; then
        # Ctrl+C ต้องหยุดแค่ tail ไม่ใช่ปิดเมนูทั้งอัน
        trap 'true' INT
        tail -f "$(today_log)"
        trap - INT
      else
        echo "  ยังไม่มี log ของวันนี้"; pause
      fi ;;
    4) test_connection; pause ;;
    5) sync_menu ;;
    6) bash "$HERE/setup.sh"; pause ;;
    7) svc_menu ;;
    8) bash "$HERE/update.sh"; pause ;;
    9) bash "$HERE/rollback.sh"; pause ;;
    10)
      if require_device_source config.ini && install_service; then echo " [OK] service ทำงานแล้ว"; else echo " [x] service ไม่ขึ้น — ดู journalctl -u $SERVICE_NAME -n 50"; fi
      pause ;;
    11) uninstall_service; pause ;;
    0) exit 0 ;;
  esac
done
