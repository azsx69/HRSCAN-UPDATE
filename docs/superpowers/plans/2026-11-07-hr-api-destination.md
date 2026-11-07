# ส่งรายการสแกนเข้า API ภายนอก — Implementation Plan

> **For agentic workers:** Implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** ให้ HRSCAN-UPDATE เลือกส่งรายการสแกนเข้า API ภายนอกได้เป็นรายสาขา และตั้งนาฬิกาอิงเวลาจาก API

**Architecture:** เพิ่ม `src/hrApi.mjs` ที่มี `pushRows(client, rows)` รูปเดียวกับ `src/supabase.mjs` แล้วเลือกตัวที่ใช้ใน `src/destination.mjs` — `runSync` และ `runRange` จึงไม่ต้องเปลี่ยน

**Tech Stack:** Node.js 22+ (`fetch` ในตัว), node:test

Design: [2026-11-07-hr-api-destination-design.md](../specs/2026-11-07-hr-api-destination-design.md)

## Global Constraints

- ค่าเริ่มต้นของ `[destination] type` คือ `supabase` · ค่าอื่นนอกจาก `supabase`/`api` ต้อง error
- ไม่เกิน 500 แถวต่อคำขอ · ทุกคำขอต้องมี `User-Agent`
- repo นี้เป็น public: ห้ามใส่คีย์จริง ชื่อหรือรหัสพนักงานจริง
- ตรรกะติดตั้งมีสองชุด (`install/*.bat` กับ `install/linux/*.sh`) แก้ต้องแก้คู่กัน
- commit บน branch `feat/hr-api-destination` เท่านั้น ไม่ push ไม่ release

---

### Task 1: client ของ API

**Files:**
- Create: `src/hrApi.mjs`
- Test: `test/hrApi.test.mjs`

**Interfaces:**
- Produces: `createHrApiClient({ url, key, version, logger, fetch })`, `pushRows(client, rows, { delays, sleep })` คืน `{ pushed, inserted, duplicates, rejected }`, `pingApi(client)` คืน `{ branch, serverNow, lastScan }`, `fetchApiTime({ url }, { fetch })` คืน `Date | null`, `MAX_ROWS_PER_REQUEST = 500`

- [ ] **Step 1: เขียนเทสต์ที่ล้ม** ครอบ: header ครบ · body ไม่มีชื่อพนักงาน · branch ถูกปรับรูป · ไม่มีแถว = ไม่ยิง · 5xx/เน็ตหลุด ลองครบ 3 ครั้งแล้ว throw · 429 รอตาม `Retry-After` · 401/403 throw ทันทีพร้อมข้อความจาก API · 2xx รูปผิด = throw · `received` ไม่ตรง = throw · แถวถูกปฏิเสธ log แล้วไม่ throw · ไม่ได้ตั้งค่า = throw
- [ ] **Step 2: รัน** `node --test test/hrApi.test.mjs` — ต้อง FAIL
- [ ] **Step 3: เขียน `src/hrApi.mjs`**
- [ ] **Step 4: รันให้ผ่าน แล้ว commit**

### Task 2: เลือกปลายทางและต่อเข้า service

**Files:**
- Create: `src/destination.mjs`
- Modify: `src/config.mjs`, `src/index.mjs`, `src/cli.mjs`, `src/deviceClock.mjs`
- Test: `test/destination.test.mjs`, `test/config.test.mjs`

**Interfaces:**
- Consumes: `createHrApiClient`, `pushRows`, `fetchApiTime` จาก Task 1
- Produces: `isHrApi(config)`, `createDestination(config, { logger })` คืน `{ pushRows, client }`, `needsSupabase(config)`, `describeDestination(config)`, `clockOptions(config)`

- [ ] **Step 1: เขียนเทสต์ที่ล้ม** ครอบ: ไม่ตั้ง = `supabase` · `api` จำกัด `batchSize` ไม่เกิน 500 · type ผิด = throw · `needsSupabase` ตามคิว/inventory · อ่าน `VERSION`
- [ ] **Step 2: รัน `npm test` — ต้อง FAIL**
- [ ] **Step 3: แก้โค้ด เพิ่มคำสั่ง `test-destination` และบรรทัดปลายทางในหน้าสถานะ**
- [ ] **Step 4: รัน `npm test` ให้ผ่าน แล้ว commit**

### Task 3: ชุดติดตั้งและเอกสาร

**Files:**
- Modify: `install/bootstrap.bat`, `install/test-connection.bat`, `install/menu.bat`, `install/linux/setup.sh`, `install/linux/common.sh`, `install/linux/menu.sh`, `config.example.ini`, `.env.example`, `README.md`

- [ ] **Step 1: เพิ่มคำถามปลายทางใน `bootstrap.bat` และ `setup.sh`** พร้อมกัน `CUR_SOURCE` ไม่ให้อ่าน `type` ของ `[destination]`
- [ ] **Step 2: ให้ทดสอบการเชื่อมต่อเรียก `test-destination`**
- [ ] **Step 3: อัปเดต `config.example.ini`, `.env.example`, `README.md`**
- [ ] **Step 4: ตรวจไวยากรณ์ `bash -n` แล้ว commit**
