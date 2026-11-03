# รัน HRSCAN-UPDATE บน Raspberry Pi (Linux + systemd) — Design

- วันที่: 2026-11-03
- สถานะ: ผู้ใช้อนุมัติแนวทางแล้ว
- ขอบเขต: HRSCAN-UPDATE เท่านั้น — เพิ่มชุดติดตั้งสำหรับ Linux และแก้ `src/` ให้น้อยที่สุด ไม่แตะชุดติดตั้ง Windows

## เป้าหมาย

ใช้ Raspberry Pi **แทน PC Windows เดิม** ของสาขาที่ตั้ง `[source] type = device` เพื่อให้ service ไม่ต้องพึ่งเครื่อง PC ที่คนที่สาขาใช้งานทั่วไป

| เรื่อง | ตัดสินใจ |
|---|---|
| สาขาที่รองรับ | เฉพาะ `source = device` — `biotime` ต้องเรียก `psql.exe` ของ ZKBioTime บน Windows เครื่องเดียวกัน จึงอยู่บน Windows ต่อ |
| ผู้ดูแล | ผู้ดูแลส่วนกลาง SSH เข้า Pi แล้วใช้เมนูแบบตัวอักษร — คนที่สาขาไม่ต้องทำอะไร |
| การอัปเดต | สั่งเองเหมือนเดิม (ดึง git tag ล่าสุด + ย้อนกลับอัตโนมัติถ้า service ไม่ขึ้น) ไม่มีอัปเดตอัตโนมัติ |
| แนวทาง | สคริปต์ bash แยกไว้ที่ `install/linux/` คู่กับ `.bat` เดิม + systemd unit |

แนวทางที่ไม่เลือก:
- **เขียนเมนู/ติดตั้งใหม่เป็น Node ชุดเดียวใช้ทั้งสองระบบ** — ต้องรื้อชุด Windows ที่ทำงานดีอยู่ เสี่ยงทำสาขาเดิมพัง
- **Docker** — หนักเกินไปสำหรับ Pi ต้องจัดการ TZ, network และ registry เพิ่มโดยไม่ได้ประโยชน์

ไม่อยู่ในขอบเขต: biotime บน Linux, อัปเดตอัตโนมัติ, หน้าเว็บดูสถานะ, ระบบ VPN/การเข้าถึง SSH จากส่วนกลาง (ผู้ดูแลจัดการเอง)

## โครงสร้างบน Pi

```
Raspberry Pi OS Lite 64-bit + Node 22 LTS (NodeSource) + git
/opt/hrscan-update/                ← git clone, checkout ตาม tag เหมือน Windows
  config.ini, .env, state.json     ← ไม่อยู่ใน git เหมือนเดิม (.env สิทธิ์ 600)
  logs/sync-YYYY-MM-DD.log         ← logger เดิม ไม่ต้องแก้
/etc/systemd/system/hrscan-update.service
```

- ไฟล์ทั้งหมดใน `/opt/hrscan-update` เป็นของผู้ใช้ระบบ `hrscan` (ไม่มี shell, ไม่ใช่ root) service รันด้วยผู้ใช้นี้
- stdout/stderr ของ service ไปที่ journald (`journalctl -u hrscan-update`) แทน `logs/service.out.log` / `service.err.log` ของ NSSM — journald หมุนไฟล์เอง
- service รับ SIGTERM และปิดตัวเรียบร้อยอยู่แล้ว (`src/index.mjs`) path ทั้งหมดใช้ `path.join` จึงไม่ต้องแก้

## ไฟล์ใหม่ใน `install/linux/`

| ไฟล์ | หน้าที่ | เทียบกับ |
|---|---|---|
| `common.sh` | ฟังก์ชันที่ใช้ร่วม: บังคับรันด้วย root, `svc_is_active` / `svc_stop` / `svc_start`, อ่าน `VERSION`, `as_app` (รันคำสั่งในนาม `hrscan` ด้วย `sudo -u hrscan`) | — |
| `install.sh` | ติดตั้งครั้งแรก (`sudo bash install.sh`): ลง git + Node 22 → สร้างผู้ใช้ `hrscan` → clone ไป `/opt/hrscan-update` → checkout tag ล่าสุด → `npm ci` → `timedatectl set-timezone Asia/Bangkok` + `set-ntp true` → ถ้าส่ง `--from <โฟลเดอร์>` ให้คัดลอก `config.ini`, `.env`, `state.json` จากโฟลเดอร์นั้นมา (ไฟล์ไหนไม่มีก็ข้าม) → ถ้ายังไม่มี `config.ini` จึงเรียก `setup.sh` → ติดตั้งและ enable/start service — สั่งซ้ำได้ ไม่ทับ config ที่มีอยู่ | `install.bat` + `install-service.bat` |
| `setup.sh` | ถามค่าทีละข้อ (branch code, machine code, IP/port เครื่องสแกน, Supabase URL/key, interval, start_date, employee_import, device_inventory) เขียนด้วย `install/patch-config.mjs` ตัวเดิม บังคับ `source.type=device` ไม่ถามหมวด biotime ตั้ง `.env` เป็น `chmod 600` ของ `hrscan` แล้วถามว่าจะทดสอบการเชื่อมต่อเลยไหม | `bootstrap.bat` |
| `hrscan-update.service` | `User=hrscan`, `WorkingDirectory=/opt/hrscan-update`, `ExecStart=/usr/bin/node src/index.mjs`, `Restart=always`, `RestartSec=10`, `TimeoutStopSec=15`, `After=network-online.target time-sync.target`, `WantedBy=multi-user.target` | ค่าที่ตั้งผ่าน NSSM |
| `update.sh` | `git fetch --tags --prune` → หา tag ล่าสุด → ถามยืนยัน → หยุด service → checkout → `npm ci` → start → รอ 5 วินาทีแล้วตรวจ `systemctl is-active` — ถ้า `npm ci` ล้มหรือ service ไม่ขึ้น ย้อนกลับ tag เดิม + `npm ci` + start ให้อัตโนมัติ | `update.bat` |
| `rollback.sh` | แสดง tag → เสนอเวอร์ชันก่อนหน้าเป็นค่าตั้งต้น → ยืนยัน (ค่าตั้งต้น N) → หยุด service → checkout + `npm ci` → start | `rollback.bat` |
| `menu.sh` | เมนูเดียวกับ `menu.bat` (สถานะ, log, ทดสอบการเชื่อมต่อ, sync/ดึงย้อนหลัง/นำเข้า/inventory, ตั้งค่า, start/stop/restart, อัปเดต, ย้อนกลับ, ติดตั้ง/ถอน service) — ข้อ 3 เปลี่ยนจากเปิดโฟลเดอร์ log เป็น `tail -f` log วันนี้, ข้อ 10/11 ใช้ `systemctl enable --now` / `disable --now` | `menu.bat` |

กติกาที่ทุกสคริปต์ต้องคงไว้เหมือนฝั่ง Windows:
- คำสั่ง CLI ที่ต้องคุยกับเครื่องสแกน (`sync-now`, `sync-range`, `import-users-now`, `sync-inventory-now`) ต้องหยุด service ก่อน แล้ว **เปิดกลับเสมอแม้คำสั่งจะล้ม** (เหมือน `:runcli`)
- `git` และ `npm` รันในนาม `hrscan` เสมอ — กันไฟล์ใน repo กลายเป็นของ root และกัน error `safe.directory`
- `config.ini`, `.env`, `state.json` ไม่ถูกแตะตอนอัปเดต/ย้อนกลับ

ไฟล์อื่นที่แก้:
- `.gitattributes` เพิ่ม `*.sh text eol=lf` และ `*.service text eol=lf` — ถ้าไฟล์ได้ CRLF (clone บน Windows แล้วคัดลอกไป) bash จะรันไม่ได้
- `README.md` เพิ่มหัวข้อติดตั้งบน Raspberry Pi และการย้ายจาก PC

## การแก้ใน `src/`

### 1. ข้อความ log ที่อ้าง Windows — `src/deviceClock.mjs`

- บรรทัด 120: "timezone ของ Windows ไม่ใช่ UTC+07:00" → "timezone ของเครื่องนี้ไม่ใช่ UTC+07:00"
- บรรทัด 134: "ให้ตรวจการตั้งเวลาของ Windows" → "ให้ตรวจการตั้งเวลาของเครื่องนี้"
- คอมเมนต์บรรทัด 118 ปรับตามกัน ไม่มี test ที่ตรวจข้อความนี้

### 2. ตรวจ PID ในล็อกบน Linux — `src/lock.mjs`

ปัจจุบัน `isNodeProcess()` คืน `true` เสมอเมื่อไม่ใช่ Windows ถ้า service ถูก kill กลางรอบแล้ว PID เดิมตกไปเป็นของโปรเซสอื่น ล็อกจะค้างถาวรแบบเดียวกับที่ฝั่ง Windows กันไว้แล้ว

แก้: บน Linux อ่าน `/proc/<pid>/comm` แล้วถือว่าเป็น node เมื่อค่าเป็น `node` (ไม่มีที่ใดใน `src/` ตั้ง `process.title` ค่าจึงเป็น `node` เสมอ) — ถ้าอ่านไฟล์ไม่ได้ ให้ถือว่ายังมีชีวิตไว้ก่อน เหมือนกรณี `tasklist` ล้ม ส่วนระบบอื่น (เช่น macOS ตอน dev) คงพฤติกรรมเดิมคือคืน `true`

test ใหม่ใน `test/lock.test.mjs` (รันเฉพาะ `process.platform === "linux"`): เขียนล็อกด้วย PID 1 (init/systemd — มีอยู่เสมอแต่ไม่ใช่ node) แล้วต้องขอล็อกได้ — คู่กับ test PID 4 ของ Windows ที่มีอยู่

## ขั้นตอนย้ายสาขาจาก PC ไป Pi

1. ตรวจ `config.ini` ของ PC ก่อน — ถ้าตั้ง `source.type=biotime` สาขานั้นย้ายไม่ได้ หยุดที่นี่
2. บน PC: หยุด service (`menu.bat` ข้อ 7) — **ห้ามรันสองเครื่องพร้อมกัน** เครื่อง ZKTeco รับได้ทีละ 1 การเชื่อมต่อ
3. คัดลอก `config.ini`, `.env`, `state.json` จาก `C:\Jaybon\HRSCAN-UPDATE` ไปไว้ในโฟลเดอร์ชั่วคราวบน Pi (เช่น `scp` ไป `~/from-pc`)
4. `sudo bash install.sh --from ~/from-pc` — install.sh ตั้งเจ้าของเป็น `hrscan` และ `chmod 600 .env` ให้ ถ้า `config.ini` ที่คัดลอกมาไม่ใช่ `source.type=device` ให้หยุดพร้อมแจ้ง ไม่เปิด service
5. ลบโฟลเดอร์ชั่วคราวที่มี `.env` ทิ้งหลังติดตั้งเสร็จ (มี service key)
6. ตรวจตามหัวข้อทดสอบ
7. เก็บ PC ไว้ (ไม่ถอนการติดตั้ง) จนกว่า Pi จะทำงานนิ่ง เพื่อย้อนกลับได้

ถ้าไม่ได้คัดลอก `state.json` ไม่เสียหาย: upsert ใช้ `ignoreDuplicates` จึงไม่เกิดแถวซ้ำ แค่ต้องส่งย้อนหลังจาก `start_date` ใหม่ทั้งหมด

## ความเสี่ยงที่ต้องรู้

- **Pi ไม่มีนาฬิกาแบตเตอรี่ (RTC):** บูตตอนไม่มีเน็ต เวลาจะผิดจนกว่า NTP จะ sync — ด่านเดิมใน `deviceClock` (เทียบกับเวลา Supabase ต่างเกิน 60 วินาทีจะไม่ตั้งเครื่องสแกน) กันไว้แล้ว และ unit รอ `time-sync.target` ก่อนเริ่ม
- **SD card สึก:** การเขียนน้อย (log ทุก 5 นาที + `state.json`) แนะนำใช้การ์ดเกรด endurance — ไม่ทำอะไรเพิ่มในโค้ด
- **ตรรกะ update/rollback มีสองชุด** (`.bat` กับ `.sh`) — เมื่อแก้ฝั่งหนึ่งต้องแก้อีกฝั่งด้วย บันทึกไว้ใน README

## การทดสอบ

- `npm test` เดิมต้องผ่านทั้งหมดบน Windows (test Linux ของ lock จะ skip)
- บน Pi: `npm test` ต้องผ่าน รวม test PID 1 ใหม่ (test Windows PID 4 จะ skip)
- สคริปต์ `.sh` ทุกตัวผ่าน `bash -n` และ `shellcheck` โดยไม่มี warning
- ตรวจว่าไฟล์ `.sh` ที่ clone มาเป็น LF (`git ls-files --eol install/linux`)
- ทดสอบบน Pi จริง 1 สาขา:
  1. `install.sh` บน Pi ใหม่จนจบ
  2. เมนูข้อ 4 ทดสอบการเชื่อมต่อเครื่องสแกนและ Supabase ผ่าน
  3. รอ 1 รอบ sync — มีแถวขึ้น Supabase, log ไม่มี ERR, นาฬิกาเครื่องสแกนถูกตั้ง (หรือไม่ต้องตั้ง) ตามเกณฑ์เดิม
  4. เมนูข้อ 5 สั่ง sync-now — service ถูกหยุดและเปิดกลับ
  5. `update.sh` และ `rollback.sh` ไปกลับ 1 รอบ
  6. `sudo reboot` — service ขึ้นเองและ sync ต่อได้
  7. `kill -9` service กลางรอบ — systemd เปิดใหม่ใน 10 วินาที และล็อกไม่ค้าง
