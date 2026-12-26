#!/usr/bin/env bash
# setup.sh — ตั้งค่าประจำสาขา (config.ini + .env) บน Raspberry Pi
# ทำงานแบบเดียวกับ bootstrap.bat แต่บังคับ source = device (Pi ต่อ ZKBioTime ไม่ได้)
set -uo pipefail
source "$(dirname "$(readlink -f "$0")")/common.sh"
require_root
cd "$APP_DIR" || exit 1

echo "=== HRSCAN-UPDATE : ตั้งค่าสาขา ==="
echo

# -- สำรองของเดิมก่อนทุกครั้ง --
as_app mkdir -p backups
ts=$(date +%Y%m%d-%H%M%S)
[[ -f config.ini ]] && as_app cp config.ini "backups/config.ini.$ts"
[[ -f .env ]] && as_app cp .env "backups/.env.$ts"

[[ -f config.ini ]] || as_app cp config.example.ini config.ini
[[ -f .env ]] || as_app cp .env.example .env
chmod 600 .env backups/.env.* 2>/dev/null

cfg() { ini_get config.ini "$1" "$2" "$3"; }

echo "--- สาขา ---"
branch=$(ask "Branch code (ต้องตรงกับที่ระบบ HR ใช้)" "$(cfg branch code 'Store 1')")
machine=$(ask "Machine code" "$(cfg branch machine_code FP-01)")

echo
echo "--- เครื่องสแกน ZKTeco ---"
dev_ip=$(ask "IP เครื่องสแกน" "$(cfg device ip 192.168.88.175)")
dev_port=$(ask "Port" "$(cfg device port 4370)")

echo
echo "--- บทบาทของเครื่องนี้ ---"
echo "   1. เครื่องเดียว"
echo "   2. เครื่องหลัก - มีเครื่องสำรองอีกเครื่องในสาขา"
echo "   3. เครื่องสำรอง - ทำงานแทนเมื่อติดต่อเครื่องหลักไม่ได้"
case "$(cfg standby role single)" in primary) cur_role=2 ;; backup) cur_role=3 ;; *) cur_role=1 ;; esac
role_choice=$(ask "เลือก" "$cur_role")
role=single
primary_host=$(cfg standby primary_host "")
if [[ "$role_choice" == "2" ]]; then
  role=primary
elif [[ "$role_choice" == "3" ]]; then
  role=backup
  primary_host=$(ask "IP เครื่องหลัก" "$primary_host")
fi

echo
echo "--- ปลายทางรายการสแกน ---"
echo "   1. Supabase แล้วระบบ HR ดึงลงเอง"
echo "   2. API ภายนอก ลงฐาน HR ตรง  (ขอคีย์จากเมนู ตั้งค่า / คีย์ API HR-SCAN)"
cur_dest=1
[[ "$(cfg destination type supabase)" == "api" ]] && cur_dest=2
dest_choice=$(ask "เลือก" "$cur_dest")

dest_type=supabase
api_url=""
api_key=""
if [[ "$dest_choice" == "2" ]]; then
  dest_type=api
  api_url=$(ask "API URL" "https://api.jaybononline.com")
  # -s ไม่แสดง key บนจอ — เหตุผลเดียวกับ Supabase service key ด้านล่าง
  read -r -s -p "API key (เว้นว่าง = ไม่เปลี่ยน): " api_key
  echo
fi

echo
echo "--- Supabase ---"
echo "  (ใช้กับคิวนำเข้าพนักงาน, inventory และสาขาที่ยังส่งสแกนขึ้น Supabase)"
echo "  (service key มีสิทธิ์สูงสุด อย่าแชร์ให้ใคร และห้ามใส่ในไฟล์อื่น)"
read -r -p "Supabase URL (เว้นว่าง = ไม่เปลี่ยน): " sb_url
# -s ไม่แสดง key บนจอ — กันคนข้างหลังเห็นและไม่ค้างใน scrollback ของ SSH
read -r -s -p "Supabase service key (เว้นว่าง = ไม่เปลี่ยน): " sb_key
echo

echo
echo "--- การทำงาน ---"
interval=$(ask "ความถี่ sync เป็นนาที" "$(cfg sync interval_minutes 5)")
start_date=$(ask "เริ่มดึงข้อมูลตั้งแต่วันที่ YYYY-MM-DD" "$(cfg sync start_date 2026-01-01)")

echo
echo "--- นำเข้าพนักงานจาก Supabase ไปเครื่องสแกนของสาขานี้ ---"
echo "  ต้องติดตั้ง SQL migration ใน Supabase ก่อนเปิด"
import_enabled=$(ask "เปิดคิวนำเข้าพนักงาน? true/false" "$(cfg employee_import enabled false)")

echo
echo "--- ตรวจรายชื่อผู้ใช้ที่ถูกเพิ่มหน้าเครื่อง ---"
echo "  อ่านรายชื่อทั้งเครื่องขึ้น Supabase อย่างเดียว ไม่แก้หรือลบข้อมูลในเครื่อง"
inventory_enabled=$(ask "เปิด device inventory? true/false" "$(cfg device_inventory enabled false)")
inventory_interval=$(ask "อ่านทุกกี่นาที" "$(cfg device_inventory interval_minutes 60)")

if ! as_app node install/patch-config.mjs config.ini \
  "branch.code=$branch" "branch.machine_code=$machine" \
  "source.type=device" \
  "destination.type=$dest_type" \
  "standby.role=$role" "standby.primary_host=$primary_host" \
  "device.ip=$dev_ip" "device.port=$dev_port" \
  "sync.interval_minutes=$interval" "sync.start_date=$start_date" \
  "employee_import.enabled=$import_enabled" \
  "device_inventory.enabled=$inventory_enabled" "device_inventory.interval_minutes=$inventory_interval"; then
  echo " [x] เขียน config.ini ไม่สำเร็จ"
  exit 1
fi

[[ -n "$sb_url" ]] && as_app node install/patch-config.mjs --env .env "SUPABASE_URL=$sb_url"
[[ -n "$sb_key" ]] && as_app node install/patch-config.mjs --env .env "SUPABASE_SERVICE_KEY=$sb_key"
[[ -n "$api_url" ]] && as_app node install/patch-config.mjs --env .env "HR_API_URL=$api_url"
[[ -n "$api_key" ]] && as_app node install/patch-config.mjs --env .env "HR_API_KEY=$api_key"
chmod 600 .env

echo
echo " [OK] บันทึกการตั้งค่าแล้ว (สำรองของเดิมไว้ที่ backups/)"
echo "      ถ้า service ทำงานอยู่ ต้อง restart (เมนูข้อ 7) ค่าใหม่จึงมีผล"
echo

# ทดสอบทันทีตอนที่คนติดตั้งยังอยู่ ดีกว่าไปพบว่าพิมพ์ IP ผิดในอีกสามวัน
do_test=$(ask "ทดสอบการเชื่อมต่อเลยไหม? (Y/n)" Y)
if [[ "${do_test,,}" != "n" ]]; then
  test_connection
fi
exit 0
