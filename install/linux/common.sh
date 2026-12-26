#!/usr/bin/env bash
# common.sh — ฟังก์ชันที่สคริปต์ใน install/linux ใช้ร่วมกัน (source เข้าไป ไม่ได้รันตรง)
# ค่าคงที่ชุดนี้ install.sh ใช้ก่อน clone ด้วย — ถ้าแก้ที่นี่ต้องแก้ใน install.sh ให้ตรงกัน

APP_DIR="/opt/hrscan-update"
APP_USER="hrscan"
SERVICE_NAME="hrscan-update"
UNIT_FILE="/etc/systemd/system/${SERVICE_NAME}.service"

require_root() {
  if [[ $EUID -ne 0 ]]; then
    echo " [x] ต้องรันด้วย sudo — เช่น sudo bash $0"
    exit 1
  fi
}

# รันในนามผู้ใช้ของ service — กันไฟล์ใน repo กลายเป็นของ root และกัน error safe.directory ของ git
as_app() {
  sudo -u "$APP_USER" -H -- "$@"
}

# อ่านค่าจาก ini แบบเดียวกับ src/config.mjs: ข้ามบรรทัด ; และ # ตัดช่องว่างหัวท้าย
ini_get() {
  local file="$1" section="$2" key="$3" default="$4" value=""
  if [[ -f "$file" ]]; then
    value=$(awk -v want="[$section]" -v key="$key" '
      { sub(/\r$/, "") }
      /^[[:space:]]*[;#]/ { next }
      /^[[:space:]]*\[/ { s = $0; gsub(/[[:space:]]/, "", s); sec = s; next }
      sec == want && index($0, "=") > 0 {
        k = substr($0, 1, index($0, "=") - 1); gsub(/[[:space:]]/, "", k)
        if (k == key) { v = substr($0, index($0, "=") + 1); gsub(/^[[:space:]]+|[[:space:]]+$/, "", v); print v; exit }
      }' "$file")
  fi
  echo "${value:-$default}"
}

# ถามค่าพร้อมค่าตั้งต้น — prompt ออก stderr จึงใช้ใน $(...) ได้
ask() {
  local answer
  read -r -p "$1 [$2]: " answer
  echo "${answer:-$2}"
}

current_version() {
  if [[ -f "$APP_DIR/VERSION" ]]; then
    # release.bat เขียน VERSION แบบ CRLF
    tr -d '\r\n' < "$APP_DIR/VERSION"
  else
    echo "(ไม่ทราบ)"
  fi
}

svc_is_active() { systemctl is-active --quiet "$SERVICE_NAME"; }
svc_stop() { systemctl stop "$SERVICE_NAME"; }
svc_start() { systemctl start "$SERVICE_NAME"; }

# วาง unit แล้วเปิด service — ใช้ทั้งตอนติดตั้งครั้งแรกและเมนู "ติดตั้ง service ใหม่"
install_service() {
  as_app mkdir -p "$APP_DIR/logs"
  install -m 644 "$APP_DIR/install/linux/hrscan-update.service" "$UNIT_FILE"
  systemctl daemon-reload
  systemctl enable --now "$SERVICE_NAME" || return 1
  sleep 5
  svc_is_active
}

# สาขาที่ใช้ ZKBioTime ต้องเรียก psql.exe บน Windows เครื่องเดียวกัน — Pi ทำแทนไม่ได้
require_device_source() {
  local type
  type=$(ini_get "$1" source type device)
  if [[ "$type" != "device" ]]; then
    echo " [x] $1 ตั้ง [source] type = $type — Pi รองรับเฉพาะ device สาขานี้ต้องอยู่บน Windows ต่อ"
    return 1
  fi
}

test_connection() {
  local dev_rc sb_rc pr_rc
  echo
  echo "--- 1/2 แหล่งข้อมูลสแกน ---"
  as_app node src/cli.mjs test-source
  dev_rc=$?
  echo
  echo "--- 2/2 ปลายทางข้อมูล ---"
  as_app node src/cli.mjs test-destination
  sb_rc=$?
  echo
  # แสดงผลเฉพาะเครื่องสำรอง บทบาทอื่นผ่านเงียบ ๆ
  as_app node src/cli.mjs test-primary
  pr_rc=$?
  echo
  if [[ $dev_rc -eq 0 && $sb_rc -eq 0 && $pr_rc -eq 0 ]]; then
    echo " [OK] เชื่อมต่อได้ทั้งสองฝั่ง — พร้อมใช้งาน"
    return 0
  fi
  echo " [x] ยังมีส่วนที่ต่อไม่ได้ — แก้การตั้งค่าแล้วทดสอบใหม่ (เมนูข้อ 6)"
  return 1
}

# คำสั่งที่ต้องคุยกับเครื่องสแกน: เครื่อง ZKTeco รับได้ทีละ 1 การเชื่อมต่อ จึงต้องหยุด service ก่อน
# และต้องเปิดกลับเสมอ แม้คำสั่งจะล้มหรือกด Ctrl+C ไม่งั้นสาขาจะหยุดส่งข้อมูลโดยไม่มีใครรู้
run_cli() {
  local was_running="" rc
  if svc_is_active; then
    was_running=1
    echo " [*] หยุด service ชั่วคราว ..."
    svc_stop
  fi
  echo
  trap 'true' INT
  as_app node src/cli.mjs "$@"
  rc=$?
  trap - INT
  echo
  if [[ -n "$was_running" ]]; then
    echo " [*] เปิด service กลับ ..."
    svc_start
  fi
  [[ $rc -eq 0 ]] || echo " [x] ไม่สำเร็จ — ดูข้อความด้านบน"
  return 0
}
