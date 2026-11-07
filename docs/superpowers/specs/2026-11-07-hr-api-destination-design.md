# ส่งรายการสแกนเข้า API ภายนอกแทน Supabase — Design

- วันที่: 2026-11-07
- สถานะ: ผู้ใช้อนุมัติแนวทางแล้ว
- ขอบเขต: ฝั่ง HRSCAN-UPDATE — ฝั่ง API และหน้าออกคีย์บันทึกไว้ใน repo ของระบบหลังบ้าน

## เป้าหมาย

เปลี่ยนเส้นทางรายการสแกนจาก `HRSCAN → Supabase → ระบบ HR ดึงลง` เป็น `HRSCAN → API ภายนอก → ฐานของระบบ HR`

| เรื่อง | ตัดสินใจ |
|---|---|
| งานที่ย้าย | รายการสแกน + เวลาอ้างอิงสำหรับตั้งนาฬิกาเครื่องสแกน |
| งานที่ยังอยู่ Supabase | คิวนำเข้าพนักงาน และ device inventory |
| การสลับ | รายสาขา ด้วย `[destination] type` ใน `config.ini` |
| ค่าเริ่มต้น | `supabase` — อัปเดตโปรแกรมแล้วเส้นทางไม่เปลี่ยนเอง |
| การย้อนกลับ | ตั้งกลับเป็น `supabase` แล้ว restart service |

ไม่อยู่ในขอบเขต: ย้ายคิวพนักงาน/inventory, ย้ายข้อมูลเก่าจาก Supabase, ปิดการดึงจาก Supabase ฝั่งระบบ HR (ปิดเมื่อครบทุกสาขา)

## การตั้งค่า

`config.ini`

```ini
[destination]
; supabase = ส่งขึ้น Supabase แล้วระบบ HR ดึงลงเอง
; api      = ส่งเข้า API ภายนอก ลงฐาน HR ตรง
type = api
```

`.env`

```
HR_API_URL=https://api.jaybononline.com
HR_API_KEY=<คีย์ของสาขานี้>
```

ค่า `type` อื่นนอกจากสองค่านี้ต้อง error ตอนเริ่ม service ห้ามถอยไป `supabase` เงียบ ๆ

## สัญญากับ API

ทุกคำขอส่ง `X-API-Key`, `X-Client-Version` และ `User-Agent` (Cloudflare ปฏิเสธคำขอที่ไม่มี `User-Agent`)

### `POST /v1/hr-scan/scans`

```json
{
  "branch": "Store 1",
  "machine_code": "FP-01",
  "rows": [
    { "employee_code": "901", "scan_date": "2026-11-07", "scan_time": "08:01:02" }
  ]
}
```

- รับไม่เกิน 500 แถวต่อคำขอ — โหมด `api` จำกัด `[sync] batch_size` ไม่ให้เกินค่านี้
- สาขาจริงมาจากคีย์ ค่า `branch` มีไว้ตรวจว่า `config.ini` ไม่ได้ตั้งผิด ถ้าไม่ตรงจะตอบ 403 และไม่เขียนอะไร
- ไม่ส่งชื่อพนักงาน เพราะระบบ HR ไม่ได้ใช้ชื่อจากตารางนี้

คำตอบ:

```json
{
  "ok": true,
  "data": {
    "branch": "Store 1",
    "received": 1,
    "inserted": 1,
    "duplicates": 0,
    "rejected": []
  }
}
```

### `GET /v1/hr-scan/ping`

ใช้กับเมนูทดสอบการเชื่อมต่อ ตอบ `branch`, `server_now`, `last_scan` โดยไม่เขียนข้อมูล

### เวลาอ้างอิง

ใช้ `HEAD /v1/health` แล้วอ่าน header `Date` — เส้นนี้ตอบ 405 แต่ฟังก์ชันไม่สนใจ status เหมือนเส้นเดิมของ Supabase

## การจัดการปัญหา

| เหตุการณ์ | พฤติกรรม |
|---|---|
| เน็ตหลุด, timeout, 5xx | ลองซ้ำครบ 3 ครั้ง แล้ว throw เพื่อไม่ให้ cursor ขยับ |
| 429 | รอตาม `Retry-After` (ไม่เกิน 65 วินาที) แล้วลองซ้ำ |
| 401, 403, 4xx อื่น | throw ทันที ไม่ลองซ้ำ พร้อมสาเหตุจาก API |
| ตอบ 2xx แต่รูปคำตอบผิด หรือ `received` ไม่เท่าที่ส่ง | ถือว่าไม่สำเร็จ cursor ไม่ขยับ |
| API ปฏิเสธบางแถว | แถวอื่นเข้าปกติ, log error และเดินต่อ ข้อมูลยังอยู่ในเครื่อง ส่งซ้ำด้วย `sync-range` ได้ |

แถวขอบที่ถูกส่งซ้ำทุกรอบไม่เกิดแถวซ้ำ เพราะ API ใช้ natural key `(branch, employee_code, scan_date, scan_time)`

## การเปลี่ยนแปลงในโค้ด

| ไฟล์ | สิ่งที่เปลี่ยน |
|---|---|
| `src/hrApi.mjs` (ใหม่) | client ของ API: ส่งรายการสแกน, ping, อ่านเวลา |
| `src/destination.mjs` (ใหม่) | เลือกปลายทางตาม config — `sync.mjs` จึงไม่ต้องรู้ว่าส่งไปไหน |
| `src/config.mjs` | อ่าน `[destination]`, `HR_API_URL`, `HR_API_KEY`, `VERSION` |
| `src/index.mjs`, `src/cli.mjs` | ใช้ปลายทางที่เลือก, เพิ่มคำสั่ง `test-destination`, แสดงปลายทางในหน้าสถานะ |
| `src/deviceClock.mjs` | ข้อความเตือนไม่ผูกกับ Supabase |
| `install/*` | ถามปลายทางตอนตั้งค่า และทดสอบปลายทางที่เลือก ทั้ง Windows และ Linux |

โหมด `api` สร้าง Supabase client เฉพาะเมื่อเปิดคิวพนักงานหรือ inventory ไว้ สาขาที่ปิดทั้งสองอย่างจึงลบ Supabase key ออกจากเครื่องได้

## การทดสอบ

- เทสต์ใน `test/` ใช้ `fetch` ปลอม ครอบทุกแถวในตารางการจัดการปัญหา
- ทดสอบจริงกับ API ในเครื่องและฐานทดสอบ ก่อนสลับสาขาแรก
- ข้อมูลตัวอย่างในเทสต์และเอกสารใช้รหัสสมมติ เพราะ repo นี้เป็น public
