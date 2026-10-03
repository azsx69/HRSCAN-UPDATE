# ตัดชื่อพนักงานเหลือ 17 ไบต์ Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** งานนำเข้าพนักงานที่ชื่อยาวเกิน 17 ไบต์ต้องจบเป็น `completed` แทน `failed` โดยตัดชื่อเหลือเท่าที่เครื่องเก็บได้ก่อนเขียน

**Architecture:** เพิ่มฟังก์ชันบริสุทธิ์ `truncateDeviceName` ใน `src/deviceUsers.mjs` แล้วเรียกใน `normalizeEmployee` หลังตรวจ cp874 — `plan.employeeName` จึงเป็นชื่อที่ตัดแล้ว ทั้งตอนเขียน packet และตอนเทียบ read-back

**Tech Stack:** Node.js ESM, `iconv-lite` (cp874), `node:test`

Spec: `docs/superpowers/specs/2026-10-04-device-name-17-bytes-design.md`

## Global Constraints

- ขีดจำกัดชื่อ = 17 ไบต์ cp874 เป็นค่าคงที่ ใช้ทุกสาขา ไม่มีค่าใน `config.ini`
- ชื่อที่มีอักขระ cp874 ไม่รองรับยังต้อง throw (ตรวจก่อนตัด)
- comment ภาษาไทย ชื่อตัวแปร/ฟังก์ชันภาษาอังกฤษ ตามสไตล์เดิมของไฟล์
- baseline ก่อนเริ่ม: `npm test` ผ่าน 187/187

---

### Task 1: ตัดชื่อเหลือ 17 ไบต์ก่อนเขียนลงเครื่อง

**Files:**
- Modify: `src/deviceUsers.mjs:31-42` (`normalizeEmployee`) และเพิ่มค่าคงที่/ฟังก์ชันใหม่ต่อจาก `employeeFirstNameForDevice` (บรรทัด 29)
- Modify: `README.md` หัวข้อ "ข้อควรรู้ของการเขียนลงเครื่อง"
- Test: `test/deviceUsers.test.mjs`

**Interfaces:**
- Produces: `export const DEVICE_NAME_MAX_BYTES = 17` และ `export function truncateDeviceName(name: string): string`

- [ ] **Step 1: เขียน test ที่ต้อง fail**

แก้ import บรรทัด 4-10 ของ `test/deviceUsers.test.mjs`:

```js
import {
  employeeFirstNameForDevice,
  encodeUserPacket,
  importEmployeeToDevice,
  planEmployeeUpsert,
  truncateDeviceName,
  writeEmployeeToConnectedDevice,
} from "../src/deviceUsers.mjs";
```

เพิ่มต่อจาก test "ชื่อที่ไม่มีตัวคั่นนามสกุลต้องคงเดิม" (บรรทัด 60-62):

```js
test("ตัดชื่อที่ยาวเกิน 17 ไบต์ให้เท่าที่เครื่องเก็บได้จริง", () => {
  assert.equal(truncateDeviceName("สมหญิง(แอน)ทดสอบดี"), "สมหญิง(แอน)ทดสอบด");
  assert.equal(truncateDeviceName("สมศรีสุข .ทดลองดี"), "สมศรีสุข .ทดลองดี", "17 ไบต์พอดีต้องไม่ถูกตัด");
  // read-back ถูก trim — ตัดแล้วเหลือช่องว่างท้ายจะเทียบไม่ตรง แล้วงาน failed เหมือนเดิม
  assert.equal(truncateDeviceName("Somchai Jaideeee Xyz"), "Somchai Jaideeee");
});

test("ชื่อที่ไม่มีตัวคั่นและยาวเกิน 17 ไบต์ ต้องวางแผนด้วยชื่อที่ตัดแล้ว", () => {
  const plan = planEmployeeUpsert([], { employee_code: "901", employee_name: "สมหญิง(แอน)ทดสอบดี" });
  assert.equal(plan.employeeName, "สมหญิง(แอน)ทดสอบด");
});

test("ชื่อยาวเกิน 24 ไบต์ต้องตัดเหลือ 17 ไม่ปฏิเสธทั้งงาน", () => {
  const plan = planEmployeeUpsert([], { employee_code: "902", employee_name: "สมชาย ทดลองระบบ (ชายชาตรี)" });
  assert.equal(plan.employeeName, "สมชาย ทดลองระบบ (");
});
```

เพิ่มต่อจาก test "เครื่องที่เก็บรหัสแบบตัดศูนย์นำหน้า..." (จบบรรทัด 208):

```js
test("เครื่องคืนชื่อที่ตัดเหลือ 17 ไบต์ ต้องยืนยันผ่าน", async () => {
  // กรณีที่เกิดจริงที่ Store 4: เขียนเข้าเครื่องแล้ว แต่ read-back ไม่ตรงจนงาน failed 3/3
  let reads = 0;
  const zk = { connectionType: "tcp", executeCmd: async () => {}, disableDevice: async () => {}, enableDevice: async () => {} };
  const result = await writeEmployeeToConnectedDevice(
    zk,
    { employee_code: "901", employee_name: "สมหญิง(แอน)ทดสอบดี" },
    { readUsers: async () => (++reads === 1 ? [] : [decoded(rawUser({ uid: 1, code: "901", name: "สมหญิง(แอน)ทดสอบด" }))]) },
  );
  assert.deepEqual(result, { deviceUid: 1, created: true, verifiedName: "สมหญิง(แอน)ทดสอบด" });
});
```

- [ ] **Step 2: รัน test ให้เห็นว่า fail**

Run: `node --test test/deviceUsers.test.mjs`
Expected: FAIL — `SyntaxError: The requested module '../src/deviceUsers.mjs' does not provide an export named 'truncateDeviceName'`

- [ ] **Step 3: เขียนโค้ดให้ผ่าน**

ใน `src/deviceUsers.mjs` เพิ่มต่อจาก `employeeFirstNameForDevice` (หลังบรรทัด 29):

```js
// เครื่องเก็บชื่อได้จริงแค่ 17 ไบต์ cp874 แม้ช่องใน packet จะมี 24 ไบต์
// ตรวจจากชื่อที่เครื่องส่งขึ้นมา (2026-10-03): K50/ID ของ Store 1 และ MB10-VL ของ Store 3/4/5 ตัดที่ 17 ไบต์ทั้งหมด
// รวมชื่อที่พิมพ์หน้าเครื่องเอง — ส่งยาวกว่านี้เครื่องจะตัดเอง แล้ว read-back ไม่ตรงจนงาน failed ทั้งที่ผู้ใช้เข้าเครื่องแล้ว
export const DEVICE_NAME_MAX_BYTES = 17;

// cp874 ใช้ 1 ไบต์ต่ออักขระ ตัดตรงไหนก็ไม่ได้อักขระขาดครึ่ง
// ต้องตัดช่องว่างท้ายด้วย เพราะชื่อที่อ่านกลับจากเครื่องถูก trim ก่อนเทียบ
export function truncateDeviceName(name) {
  const text = String(name ?? "");
  const bytes = iconv.encode(text, "cp874");
  if (bytes.length <= DEVICE_NAME_MAX_BYTES) return text;
  return iconv.decode(bytes.subarray(0, DEVICE_NAME_MAX_BYTES), "cp874").trimEnd();
}
```

แทนที่ส่วนต้นของ `normalizeEmployee` (เดิม):

```js
function normalizeEmployee(row) {
  const employeeCode = String(row?.employee_code ?? "").trim();
  const employeeName = employeeFirstNameForDevice(row?.employee_name);
  if (!/^[A-Za-z0-9_-]{1,24}$/.test(employeeCode)) {
    throw new Error("รหัสพนักงานต้องมี 1-24 ตัว และใช้ได้เฉพาะ A-Z, a-z, 0-9, _ หรือ -");
  }
  const nameBytes = iconv.encode(employeeName, "cp874");
  if (nameBytes.length > 24) throw new Error("ชื่อพนักงานยาวเกิน 24 ไบต์สำหรับเครื่อง ZKTeco");
  if (iconv.decode(nameBytes, "cp874") !== employeeName) {
    throw new Error("ชื่อพนักงานมีอักขระที่ CP874 ไม่รองรับ");
  }
```

ด้วย:

```js
function normalizeEmployee(row) {
  const employeeCode = String(row?.employee_code ?? "").trim();
  const firstName = employeeFirstNameForDevice(row?.employee_name);
  if (!/^[A-Za-z0-9_-]{1,24}$/.test(employeeCode)) {
    throw new Error("รหัสพนักงานต้องมี 1-24 ตัว และใช้ได้เฉพาะ A-Z, a-z, 0-9, _ หรือ -");
  }
  // ตรวจอักขระก่อนตัด — ตัดก่อนอาจทำให้อักขระที่ไม่รองรับหลุดไปอยู่ส่วนที่ถูกทิ้งแล้วผ่านเงียบ ๆ
  if (iconv.decode(iconv.encode(firstName, "cp874"), "cp874") !== firstName) {
    throw new Error("ชื่อพนักงานมีอักขระที่ CP874 ไม่รองรับ");
  }
  const employeeName = truncateDeviceName(firstName);
```

ส่วนที่เหลือของ `normalizeEmployee` (card_number และ `return { employeeCode, employeeName, cardNumber }`) ไม่เปลี่ยน

- [ ] **Step 4: รัน test ให้ผ่าน**

Run: `node --test test/deviceUsers.test.mjs`
Expected: PASS ทุกตัว รวม 4 ตัวใหม่ และ "ปฏิเสธชื่อที่ CP874 เข้ารหัสแบบ lossless ไม่ได้" ยังผ่าน

Run: `npm test`
Expected: pass 191, fail 0

- [ ] **Step 5: อัปเดต README**

ใน `README.md` หัวข้อ "### ข้อควรรู้ของการเขียนลงเครื่อง" เพิ่มข้อนี้ต่อจากข้อ "พนักงานใหม่ได้ UID ถัดจากตัวสูงสุด":

```markdown
- **ชื่อบนเครื่องยาวได้ไม่เกิน 17 ไบต์** (ตัวอักษรไทย/อังกฤษ สระ และวรรณยุกต์ นับตัวละ 1 ไบต์) ชื่อที่ยาวกว่านั้นจะถูกตัดก่อนเขียน — เครื่องทุกรุ่นที่ตรวจแล้วเก็บได้เท่านี้ แม้แต่ชื่อที่พิมพ์หน้าเครื่อง
```

- [ ] **Step 6: Commit**

```bash
git add src/deviceUsers.mjs test/deviceUsers.test.mjs README.md
git commit -m "fix(import): truncate employee names to the 17 bytes scanners keep"
```
