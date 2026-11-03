# รัน HRSCAN-UPDATE บน Raspberry Pi Implementation Plan

> **For agentic workers:** Implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** สาขาที่ใช้ `source = device` ย้ายจาก PC Windows ไปรันบน Raspberry Pi ได้ ติดตั้ง อัปเดต ย้อนกลับ และดูแลผ่าน SSH ด้วยเมนูแบบเดียวกับ `menu.bat`

**Architecture:** เพิ่มสคริปต์ bash ใน `install/linux/` คู่กับ `.bat` เดิม (`common.sh` รวมฟังก์ชันที่ใช้ร่วม) service รันด้วย systemd ในนามผู้ใช้ระบบ `hrscan` แก้ `src/` แค่ 2 จุด คือข้อความ log ที่อ้าง Windows และการตรวจ PID ในล็อกบน Linux

**Tech Stack:** Node.js 22 LTS (ESM, `node:test`), bash 5, systemd, Raspberry Pi OS Lite 64-bit

Spec: `docs/superpowers/specs/2026-11-03-raspberry-pi-linux-design.md`

## Global Constraints

- รองรับเฉพาะ `[source] type = device` — สคริปต์ Linux ต้องไม่เปิด service ถ้า `config.ini` เป็นค่าอื่น
- ห้ามแก้ไฟล์ `install/*.bat`, `install/*.ps1` (ชุด Windows คงเดิม)
- path ติดตั้ง `/opt/hrscan-update`, ผู้ใช้ระบบ `hrscan`, ชื่อ service `hrscan-update`, repo `https://github.com/azsx69/HRSCAN-UPDATE.git`
- `git` และ `npm` ในโฟลเดอร์ติดตั้งต้องรันในนาม `hrscan` เสมอ (ผ่าน `as_app`)
- `config.ini`, `.env`, `state.json` ไม่ถูกแตะตอนอัปเดต/ย้อนกลับ, `.env` ต้องเป็น `chmod 600`
- คำสั่ง CLI ที่คุยกับเครื่องสแกนต้องหยุด service ก่อน และเปิดกลับเสมอแม้คำสั่งล้มหรือกด Ctrl+C
- ไฟล์ `.sh` และ `.service` ต้องเป็น LF
- comment ภาษาไทย ชื่อตัวแปร/ฟังก์ชันภาษาอังกฤษ ตามสไตล์เดิม
- repo เป็น public — ห้ามใส่ชื่อ/รหัสพนักงานจริง, IP จริงของสาขา หรือ key ในไฟล์ใด
- baseline ก่อนเริ่ม (Windows): `npm test` ผ่าน 191/191, skipped 0
- shellcheck ไม่มีบนเครื่อง dev (Windows) — บนเครื่อง dev ตรวจด้วย `bash -n` ส่วน `shellcheck` รันบน Pi ใน Task 8

---

### Task 1: ตรวจ PID ในล็อกบน Linux

**Files:**
- Modify: `src/lock.mjs:20-34` (`isNodeProcess`)
- Test: `test/lock.test.mjs` (เพิ่มต่อจาก test PID 4 ของ Windows บรรทัด 33-41)

**Interfaces:**
- Produces: ไม่มี interface ใหม่ — `acquireDeviceLock` / `withDeviceLock` คงเดิม

- [ ] **Step 1: เขียน test**

เพิ่มใน `test/lock.test.mjs` ต่อจาก test "PID ในล็อกถูก Windows เอาไปให้โปรเซสอื่นที่ไม่ใช่ node ต้องแย่งมาได้":

```js
test("PID ในล็อกเป็นของโปรเซสอื่นที่ไม่ใช่ node บน Linux ต้องแย่งมาได้", { skip: process.platform !== "linux" }, () => {
  const file = lockFile();
  // เหตุเดียวกับฝั่ง Windows: service ถูก kill กลางรอบ แล้ว PID เดิมตกไปเป็นของโปรเซสอื่น
  // จำลองด้วย PID 1 (init/systemd) ที่มีอยู่เสมอแต่ไม่ใช่ node
  writeFileSync(file, JSON.stringify({ pid: 1, owner: "service" }));
  const release = acquireDeviceLock(file, { owner: "service" });
  assert.ok(existsSync(file));
  release();
});
```

test เดิม "โปรเซสอื่นที่ยังมีชีวิตถือล็อกอยู่ ต้องขอไม่ผ่าน" (spawn node ลูก) จะกลายเป็นตัวกันว่าการตรวจใหม่ยังจำโปรเซส node ได้ — ไม่ต้องแก้

- [ ] **Step 2: รัน test บนเครื่อง dev**

Run: `npm test`
Expected: pass 191, skipped 1 (test ใหม่ skip บน Windows) — test นี้ fail ได้จริงเฉพาะบน Linux จะยืนยันการ fail→pass บน Pi ใน Task 8 Step 2

- [ ] **Step 3: แก้ `isNodeProcess`**

แทนที่ comment และฟังก์ชันใน `src/lock.mjs` บรรทัด 20-34 ด้วย:

```js
// Windows เอา PID ของโปรเซสที่ตายแล้วไปให้โปรเซสอื่นใช้ต่อ — ถ้า service ถูก kill กลางรอบ
// ล็อกจะชี้ไปที่ svchost.exe หรืออะไรก็ได้ที่ได้ PID นั้นไป แล้วค้างถาวร จึงต้องเช็คว่ายังเป็น node อยู่
// Linux ก็วน PID กลับมาใช้เหมือนกัน (Raspberry Pi) จึงเช็คชื่อโปรเซสจาก /proc แทน tasklist
function isNodeProcess(pid) {
  if (process.platform === "linux") {
    try {
      return readFileSync(`/proc/${pid}/comm`, "utf8").trim() === "node";
    } catch (e) {
      // ENOENT = โปรเซสเพิ่งตายไประหว่างเช็ค, อย่างอื่น = ไม่รู้แน่ ถือว่ายังมีชีวิตไว้ก่อนเหมือนกรณี tasklist ล้ม
      return e.code !== "ENOENT";
    }
  }
  if (process.platform !== "win32") return true;
  try {
    const out = execFileSync("tasklist", ["/FI", `PID eq ${pid}`, "/FO", "CSV", "/NH"], {
      encoding: "utf8",
      windowsHide: true,
    });
    return /^"node\.exe",/im.test(out);
  } catch {
    // เรียก tasklist ไม่ได้ = ไม่รู้แน่ ถือว่ายังมีชีวิตไว้ก่อน ดีกว่าสองโปรเซสแย่งเครื่องกัน
    return true;
  }
}
```

(`readFileSync` import อยู่แล้วที่บรรทัด 7)

- [ ] **Step 4: รัน test**

Run: `npm test`
Expected: pass 191, skipped 1, fail 0

- [ ] **Step 5: Commit**

```bash
git add src/lock.mjs test/lock.test.mjs
git commit -m "fix(lock): detect reused PIDs on Linux via /proc/<pid>/comm"
```

---

### Task 2: ข้อความเรื่องเวลาไม่อ้าง Windows

**Files:**
- Modify: `src/deviceClock.mjs:118`, `:120`, `:134`

- [ ] **Step 1: แก้ข้อความ**

บรรทัด 118 (comment):
```js
    // เครื่องตั้ง timezone ผิด เวลา UTC ยังตรงกับเซิร์ฟเวอร์ได้ แต่เวลาท้องถิ่นผิดเป็นชั่วโมง
```
บรรทัด 120:
```js
      warn("timezone", "ไม่ตั้งเวลาเครื่องสแกน — timezone ของเครื่องนี้ไม่ใช่ UTC+07:00 (เวลาไทย)");
```
บรรทัด 134:
```js
        `ไม่ตั้งเวลาเครื่องสแกน — นาฬิกา PC ต่างจากเซิร์ฟเวอร์ ${pcDriftSec} วินาที ให้ตรวจการตั้งเวลาของเครื่องนี้`,
```

- [ ] **Step 2: ยืนยันว่าไม่มี test ผูกกับข้อความเดิม**

Run: `grep -rn "ของ Windows" src test`
Expected: ไม่มีผลลัพธ์

Run: `npm test`
Expected: pass 191, skipped 1, fail 0

- [ ] **Step 3: แก้ README บรรทัดที่อ้างข้อความเดิม**

ใน `README.md` หัวข้อ "ตั้งนาฬิกาเครื่องสแกนอัตโนมัติ" บรรทัดแรกของรายการ (`- **ไม่เชื่อนาฬิกา PC ลอย ๆ** ...`) เปลี่ยน "ให้แก้เวลาของ Windows ก่อน" เป็น "ให้แก้เวลาของเครื่อง (Windows หรือ Pi) ก่อน" และตาราง troubleshooting แถว "เวลาสแกนผิด" เปลี่ยน "ให้แก้ timezone/เวลาของ Windows ก่อน" เป็น "ให้แก้ timezone/เวลาของเครื่องก่อน"

- [ ] **Step 4: Commit**

```bash
git add src/deviceClock.mjs README.md
git commit -m "chore(clock): make time warnings platform-neutral"
```

---

### Task 3: `.gitattributes`, `common.sh`, systemd unit

**Files:**
- Modify: `.gitattributes`
- Create: `install/linux/common.sh`
- Create: `install/linux/hrscan-update.service`

**Interfaces:**
- Produces (ใช้ใน Task 4-7 ด้วย `source "$(dirname "$0")/common.sh"`):
  - ตัวแปร: `APP_DIR`, `APP_USER`, `SERVICE_NAME`, `UNIT_FILE`
  - `require_root` — ออกด้วย exit 1 ถ้าไม่ใช่ root
  - `as_app <cmd...>` — รันในนาม `hrscan`, คืน exit code ของคำสั่ง
  - `ini_get <file> <section> <key> <default>` — พิมพ์ค่า (ตัดช่องว่างและ `\r`) หรือ default
  - `ask <prompt> <default>` — พิมพ์คำตอบ หรือ default ถ้ากด Enter
  - `current_version` — พิมพ์ค่าจาก `VERSION` หรือ `(ไม่ทราบ)`
  - `svc_is_active`, `svc_stop`, `svc_start` — คืน exit code ของ systemctl
  - `install_service` — วาง unit, daemon-reload, enable --now, รอ 5 วินาที แล้วคืน 0 ถ้า active
  - `require_device_source <config.ini>` — คืน 1 พร้อมข้อความ ถ้า `source.type` ไม่ใช่ `device`
  - `test_connection` — รัน test-source + test-supabase คืน 0 ถ้าผ่านทั้งคู่
  - `run_cli <args...>` — หยุด service → `node src/cli.mjs <args>` → เปิดกลับเสมอ

- [ ] **Step 1: เพิ่มกฎ line ending**

ต่อท้าย `.gitattributes`:

```
# bash รันไฟล์ที่มี CRLF ไม่ได้ ($'\r': command not found) — บังคับ LF แม้ clone บน Windows แล้วคัดลอกไป Pi
*.sh text eol=lf
*.service text eol=lf
```

- [ ] **Step 2: สร้าง `install/linux/common.sh`**

```bash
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
  local dev_rc sb_rc
  echo
  echo "--- 1/2 แหล่งข้อมูลสแกน ---"
  as_app node src/cli.mjs test-source
  dev_rc=$?
  echo
  echo "--- 2/2 Supabase ---"
  as_app node src/cli.mjs test-supabase
  sb_rc=$?
  echo
  if [[ $dev_rc -eq 0 && $sb_rc -eq 0 ]]; then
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
```

- [ ] **Step 3: สร้าง `install/linux/hrscan-update.service`**

```ini
# systemd unit ของ HRSCAN-UPDATE บน Raspberry Pi — install_service ใน common.sh วางไฟล์นี้ไว้ที่ /etc/systemd/system
[Unit]
Description=HRSCAN Update (ส่งข้อมูลสแกนนิ้วขึ้น Supabase)
# Pi ไม่มีนาฬิกาแบตเตอรี่ — รอเน็ตและ NTP ก่อน (ด่านเทียบเวลา Supabase ใน deviceClock ยังกันอีกชั้น)
Wants=network-online.target time-sync.target
After=network-online.target time-sync.target

[Service]
Type=simple
User=hrscan
Group=hrscan
WorkingDirectory=/opt/hrscan-update
ExecStart=/usr/bin/node src/index.mjs
Restart=always
RestartSec=10
# service ปิดตัวเองเมื่อได้ SIGTERM (src/index.mjs) — ให้เวลาจบรอบเท่ากับ AppStopMethodConsole ของ NSSM
TimeoutStopSec=15

[Install]
WantedBy=multi-user.target
```

- [ ] **Step 4: ตรวจ syntax และ line ending**

Run: `bash -n install/linux/common.sh && echo OK`
Expected: `OK`

Run: `git add .gitattributes install/linux/common.sh install/linux/hrscan-update.service && git ls-files --eol install/linux`
Expected: ทั้งสองไฟล์ขึ้น `i/lf`

- [ ] **Step 5: ทดสอบ `ini_get` บนเครื่อง dev (Git Bash)**

Run:
```bash
bash -c 'source install/linux/common.sh; f=config.example.ini; ini_get $f source type x; ini_get $f device port x; ini_get $f sync interval_minutes x; ini_get $f nosuch key DEF'
```
Expected (4 บรรทัด): `device`, `4370`, `5`, `DEF`

- [ ] **Step 6: Commit**

```bash
git commit -m "feat(linux): add shared helpers and systemd unit for Raspberry Pi"
```

---

### Task 4: `setup.sh` — ตั้งค่าสาขา

**Files:**
- Create: `install/linux/setup.sh`

**Interfaces:**
- Consumes: `require_root`, `as_app`, `ini_get`, `ask`, `test_connection`, `APP_DIR` จาก Task 3; `install/patch-config.mjs` เดิม (`node install/patch-config.mjs config.ini "section.key=value" ...` / `--env .env "KEY=value"`)
- Produces: `sudo bash install/linux/setup.sh` — exit 0 เมื่อบันทึกสำเร็จ (ผลทดสอบการเชื่อมต่อไม่กระทบ exit code), exit 1 เมื่อเขียน config ไม่สำเร็จ

- [ ] **Step 1: สร้าง `install/linux/setup.sh`**

```bash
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
echo "--- Supabase ---"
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
  "device.ip=$dev_ip" "device.port=$dev_port" \
  "sync.interval_minutes=$interval" "sync.start_date=$start_date" \
  "employee_import.enabled=$import_enabled" \
  "device_inventory.enabled=$inventory_enabled" "device_inventory.interval_minutes=$inventory_interval"; then
  echo " [x] เขียน config.ini ไม่สำเร็จ"
  exit 1
fi

[[ -n "$sb_url" ]] && as_app node install/patch-config.mjs --env .env "SUPABASE_URL=$sb_url"
[[ -n "$sb_key" ]] && as_app node install/patch-config.mjs --env .env "SUPABASE_SERVICE_KEY=$sb_key"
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
```

- [ ] **Step 2: ตรวจ syntax**

Run: `bash -n install/linux/setup.sh && echo OK`
Expected: `OK`

- [ ] **Step 3: Commit**

```bash
git add install/linux/setup.sh
git commit -m "feat(linux): add setup.sh for branch config on Raspberry Pi"
```

---

### Task 5: `install.sh` — ติดตั้งครั้งแรก

**Files:**
- Create: `install/linux/install.sh`

**Interfaces:**
- Consumes: `common.sh` (source หลัง clone เสร็จ), `setup.sh` จาก Task 4, `install_service`, `require_device_source`
- Produces: วิธีใช้ที่ README (Task 7) อ้างถึง:
  ```
  curl -fsSL https://raw.githubusercontent.com/azsx69/HRSCAN-UPDATE/main/install/linux/install.sh -o install.sh
  sudo bash install.sh [--from <โฟลเดอร์ที่มี config.ini/.env/state.json>]
  ```

- [ ] **Step 1: สร้าง `install/linux/install.sh`**

```bash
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
```

- [ ] **Step 2: ตรวจ syntax**

Run: `bash -n install/linux/install.sh && echo OK`
Expected: `OK`

- [ ] **Step 3: ตรวจว่าค่าคงที่ตรงกับ `common.sh`**

Run: `grep -hE '^(APP_DIR|APP_USER)=' install/linux/install.sh install/linux/common.sh | sort | uniq -c`
Expected: ทุกบรรทัดขึ้นต้นด้วย `2`

- [ ] **Step 4: Commit**

```bash
git add install/linux/install.sh
git commit -m "feat(linux): add install.sh for first-time Raspberry Pi setup"
```

---

### Task 6: `update.sh` และ `rollback.sh`

**Files:**
- Create: `install/linux/update.sh`
- Create: `install/linux/rollback.sh`

**Interfaces:**
- Consumes: `require_root`, `as_app`, `ask`, `current_version`, `svc_is_active`, `svc_stop`, `svc_start`, `SERVICE_NAME`, `APP_DIR` จาก Task 3
- Produces: `sudo bash install/linux/update.sh` / `rollback.sh` — exit 0 สำเร็จหรือยกเลิก, exit 1 ล้ม

- [ ] **Step 1: สร้าง `install/linux/update.sh`**

```bash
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
```

- [ ] **Step 2: สร้าง `install/linux/rollback.sh`**

```bash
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
```

- [ ] **Step 3: ตรวจ syntax**

Run: `bash -n install/linux/update.sh && bash -n install/linux/rollback.sh && echo OK`
Expected: `OK`

- [ ] **Step 4: ทดสอบการหา tag ก่อนหน้าของ rollback บนเครื่อง dev**

Run:
```bash
bash -c "source install/linux/common.sh; APP_DIR=\$PWD; cur=\$(current_version); echo cur=\$cur; git tag -l 'v*' --sort=-v:refname | awk -v cur=\"\$cur\" 'seen { print; exit } \$0 == cur { seen = 1 }'"
```
Expected: `cur=v0.7.2` ตามด้วย `v0.7.1` (ตรวจแล้วตอนเขียนแผน — ถ้ามี release ใหม่ก่อนลงมือ ค่าจะเลื่อนตาม)

- [ ] **Step 5: Commit**

```bash
git add install/linux/update.sh install/linux/rollback.sh
git commit -m "feat(linux): add update and rollback scripts with auto-revert"
```

---

### Task 7: `menu.sh` และ README

**Files:**
- Create: `install/linux/menu.sh`
- Modify: `README.md` (เพิ่มหัวข้อ "ติดตั้งบน Raspberry Pi" ต่อจากหัวข้อการติดตั้งบน Windows)

**Interfaces:**
- Consumes: ทุกฟังก์ชันใน `common.sh` (Task 3), `setup.sh` (Task 4), `update.sh` / `rollback.sh` (Task 6)

- [ ] **Step 1: สร้าง `install/linux/menu.sh`**

```bash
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
```

- [ ] **Step 2: ตรวจ syntax ทุกสคริปต์**

Run: `for f in install/linux/*.sh; do bash -n "$f" || echo "FAIL $f"; done; echo done`
Expected: `done` บรรทัดเดียว ไม่มี `FAIL`

- [ ] **Step 3: เพิ่มหัวข้อใน README**

เพิ่มใน `README.md` ต่อจากหัวข้อการติดตั้งบน Windows:

````markdown
## ติดตั้งบน Raspberry Pi

ใช้แทน PC Windows ได้ **เฉพาะสาขาที่ `[source] type = device`** — สาขาที่ใช้ ZKBioTime ต้องอยู่บน Windows ต่อ เพราะต้องเรียก `psql.exe` ของ ZKBioTime ในเครื่องเดียวกัน

ต้องใช้ Raspberry Pi OS Lite 64-bit ที่ต่อเน็ตและ SSH ได้ (แนะนำ SD card เกรด endurance) — ผู้ดูแล SSH เข้าไปติดตั้งและดูแล คนที่สาขาไม่ต้องทำอะไร

**ติดตั้งใหม่ (ตั้งค่าทีละข้อ):**

```bash
curl -fsSL https://raw.githubusercontent.com/azsx69/HRSCAN-UPDATE/main/install/linux/install.sh -o install.sh
sudo bash install.sh
```

**ย้ายสาขาจาก PC มา Pi:**

1. ดู `config.ini` บน PC — ถ้า `[source] type = biotime` ย้ายไม่ได้
2. หยุด service บน PC (เมนูข้อ 7) — **ห้ามเปิดสองเครื่องพร้อมกัน** เครื่องสแกนรับได้ทีละ 1 การเชื่อมต่อ
3. คัดลอก `config.ini`, `.env`, `state.json` จาก `C:\Jaybon\HRSCAN-UPDATE` ไปไว้บน Pi เช่น `~/from-pc`
4. `sudo bash install.sh --from ~/from-pc` แล้วลบ `~/from-pc` ทิ้ง (มี service key)
5. เก็บ PC ไว้ก่อนจนกว่า Pi จะทำงานนิ่ง

ไม่ได้คัดลอก `state.json` มาก็ไม่เสียหาย ข้อมูลไม่ซ้ำ แค่ส่งย้อนหลังจาก `start_date` ใหม่

**ใช้งานประจำ:** `sudo bash /opt/hrscan-update/install/linux/menu.sh` — เมนูเหมือนฝั่ง Windows ดู error ของ service ด้วย `journalctl -u hrscan-update -n 50`

| ต่างจาก Windows | |
|---|---|
| service | systemd ชื่อ `hrscan-update` รันด้วยผู้ใช้ `hrscan` เปิดเองตอนบูต และเปิดใหม่ใน 10 วินาทีถ้าล้ม |
| log ของ service | journald แทน `logs/service.*.log` (ไฟล์ `logs/sync-*.log` เหมือนเดิม) |
| เวลา | install.sh ตั้ง `Asia/Bangkok` และเปิด NTP ให้ — Pi ไม่มีถ่านนาฬิกา บูตตอนไม่มีเน็ตเวลาจะผิดจนกว่า NTP จะ sync ระหว่างนั้นโปรแกรมจะไม่ตั้งนาฬิกาเครื่องสแกน |

> ตรรกะอัปเดต/ย้อนกลับมีสองชุด (`install/*.bat` กับ `install/linux/*.sh`) — แก้ฝั่งหนึ่งต้องแก้อีกฝั่งด้วย
````

- [ ] **Step 4: รัน test ชุดเดิม**

Run: `npm test`
Expected: pass 191, skipped 1, fail 0

- [ ] **Step 5: Commit**

```bash
git add install/linux/menu.sh README.md
git commit -m "feat(linux): add menu.sh and Raspberry Pi install guide"
```

---

### Task 8: ทดสอบบน Raspberry Pi จริง (ผู้ใช้ทำ ร่วมกับ Claude อ่านผล)

ทำหลัง push และ release tag ใหม่แล้ว (`install.sh` checkout tag ล่าสุด) — ต้องให้ผู้ใช้อนุมัติการ push และ release ก่อน

**Files:** ไม่มี (บันทึกผลลงในข้อความสรุป)

- [ ] **Step 1: ติดตั้ง**

บน Pi ที่ลง Raspberry Pi OS Lite 64-bit ใหม่:
```bash
curl -fsSL https://raw.githubusercontent.com/azsx69/HRSCAN-UPDATE/main/install/linux/install.sh -o install.sh
sudo bash install.sh --from ~/from-pc
```
Expected: จบด้วย `[OK] ติดตั้งเสร็จ service ทำงานแล้ว`, `systemctl is-active hrscan-update` = `active`, `stat -c %a /opt/hrscan-update/.env` = `600`, `stat -c %U /opt/hrscan-update/src` = `hrscan`

- [ ] **Step 2: test และ shellcheck บน Pi**

```bash
cd /opt/hrscan-update
sudo -u hrscan -H npm test
sudo apt-get install -y shellcheck && shellcheck -x install/linux/*.sh
cat /proc/$(systemctl show -p MainPID --value hrscan-update)/comm
```
Expected: test ผ่านทั้งหมด (test Windows PID 4 skip, test Linux PID 1 ผ่าน — `package.json` ไม่มี devDependencies จึงไม่ต้อง `npm ci` ใหม่), shellcheck ไม่มี warning (ถ้ามีให้แก้ใน repo แล้ว commit), `comm` = `node`

ยืนยันว่า test PID 1 จับ bug ได้จริง: แก้ `src/lock.mjs` ชั่วคราวให้ `isNodeProcess` คืน `true` ทันที → `npm test` ต้อง fail ที่ test PID 1 → `git checkout src/lock.mjs`

- [ ] **Step 3: การทำงานจริง**

1. เมนูข้อ 4 → `[OK] เชื่อมต่อได้ทั้งสองฝั่ง`
2. รอ 1 รอบ sync → เมนูข้อ 1: มีแถวขึ้น Supabase, log ไม่มี `ERR`, นาฬิกาเครื่องสแกนตั้งหรือไม่ต้องตั้งตามเกณฑ์เดิม
3. เมนูข้อ 5 → 1 → เห็น "หยุด service ชั่วคราว" และ "เปิด service กลับ", จากนั้น `systemctl is-active hrscan-update` = `active`
4. เมนูข้อ 5 → 2 ใส่ช่วงวันที่ แล้วกด Ctrl+C ระหว่างรัน → service ต้องถูกเปิดกลับ และเมนูยังอยู่
5. เมนูข้อ 9 ย้อนไป tag ก่อนหน้า → ข้อ 8 อัปเดตกลับ → เวอร์ชันถูกต้องและ service `active`
6. `sudo reboot` → หลังบูต service `active` และ sync ต่อได้
7. `sudo kill -9 $(systemctl show -p MainPID --value hrscan-update)` → ภายใน ~10 วินาที service `active` ด้วย PID ใหม่ และ เมนูข้อ 5 → 1 ไม่ขึ้นข้อความ "กำลังคุยกับเครื่องสแกนอยู่"
