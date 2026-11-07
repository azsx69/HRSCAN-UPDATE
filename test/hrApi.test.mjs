import { test } from "node:test";
import assert from "node:assert/strict";
import { createHrApiClient, fetchApiTime, pingApi, pushRows } from "../src/hrApi.mjs";
import { toPayload } from "../src/supabase.mjs";

const branch = { code: "Store 1", machineCode: "FP-01" };
const record = {
  employeeCode: "901",
  employeeName: "ทดสอบ ระบบ",
  scannedAt: new Date(2026, 10, 7, 8, 1, 2),
};
const rows = toPayload([record], branch);
const noWait = { delays: [0, 0, 0], sleep: async () => {} };

function json(status, body, headers = {}) {
  return new Response(JSON.stringify(body), { status, headers });
}

const saved = (received = 1, extra = {}) =>
  json(200, {
    ok: true,
    data: { branch: "Store 1", received, inserted: received, duplicates: 0, rejected: [], ...extra },
  });

const refused = (status, code, message, headers) =>
  json(status, { ok: false, error: { code, message } }, headers);

// fetch ปลอมที่บันทึกว่าถูกเรียกด้วยอะไรบ้าง
function fakeFetch(respond) {
  const calls = [];
  const fetch = async (url, init) => {
    calls.push({ url, init });
    return respond(calls.length);
  };
  return Object.assign(fetch, { calls });
}

function makeClient(fetch, options = {}) {
  return createHrApiClient({ url: "https://api.example.test", key: "jbk_test", version: "v0.8.0", fetch, ...options });
}

function fakeLogger() {
  const errors = [];
  return { errors, err: (message) => errors.push(message) };
}

test("ส่งคีย์ รุ่นโปรแกรม และ User-Agent ไปกับทุกคำขอ", async () => {
  const fetch = fakeFetch(() => saved());
  await pushRows(makeClient(fetch), rows, noWait);
  const { url, init } = fetch.calls[0];
  assert.equal(url, "https://api.example.test/v1/hr-scan/scans");
  assert.equal(init.method, "POST");
  assert.equal(init.headers["X-API-Key"], "jbk_test");
  assert.equal(init.headers["X-Client-Version"], "v0.8.0");
  // Cloudflare ปฏิเสธคำขอที่ไม่มี User-Agent ตั้งแต่ก่อนถึง service
  assert.equal(init.headers["User-Agent"], "hrscan-update/v0.8.0");
  assert.equal(init.headers["Content-Type"], "application/json");
});

test("body ส่งแค่ที่ฐาน HR ใช้ ไม่ส่งชื่อพนักงาน", async () => {
  const fetch = fakeFetch(() => saved());
  await pushRows(makeClient(fetch), rows, noWait);
  assert.deepEqual(JSON.parse(fetch.calls[0].init.body), {
    branch: "Store 1",
    machine_code: "FP-01",
    rows: [{ employee_code: "901", scan_date: "2026-11-07", scan_time: "08:01:02" }],
  });
});

test("สาขาที่พิมพ์ใน config ต่างรูปถูกปรับให้ตรงกับรูปที่ API ใช้", async () => {
  const fetch = fakeFetch(() => saved());
  await pushRows(makeClient(fetch), toPayload([record], { code: "store  2", machineCode: "" }), noWait);
  const body = JSON.parse(fetch.calls[0].init.body);
  assert.equal(body.branch, "Store 2");
  assert.equal(body.machine_code, "");
});

test("URL ที่ลงท้ายด้วย / ไม่ทำให้ path เพี้ยน", async () => {
  const fetch = fakeFetch(() => saved());
  await pushRows(makeClient(fetch, { url: "https://api.example.test//" }), rows, noWait);
  assert.equal(fetch.calls[0].url, "https://api.example.test/v1/hr-scan/scans");
});

test("ไม่มีแถวให้ส่ง → ไม่เรียก API เลย", async () => {
  const fetch = fakeFetch(() => saved());
  const res = await pushRows(makeClient(fetch), [], noWait);
  assert.equal(res.pushed, 0);
  assert.equal(fetch.calls.length, 0);
});

test("คืนจำนวนที่ API บันทึกจริง", async () => {
  const fetch = fakeFetch(() => saved(1, { inserted: 0, duplicates: 1 }));
  const res = await pushRows(makeClient(fetch), rows, noWait);
  assert.deepEqual(res, { pushed: 1, inserted: 0, duplicates: 1, rejected: 0 });
});

test("5xx แล้วลองซ้ำจนสำเร็จในครั้งที่ 3", async () => {
  const fetch = fakeFetch((n) => (n < 3 ? refused(503, "hr_scan_unavailable", "ยังไม่พร้อม") : saved()));
  const res = await pushRows(makeClient(fetch), rows, noWait);
  assert.equal(fetch.calls.length, 3);
  assert.equal(res.pushed, 1);
});

test("เน็ตหลุดแล้วลองซ้ำ", async () => {
  const fetch = fakeFetch((n) => {
    if (n === 1) throw new Error("fetch failed");
    return saved();
  });
  await pushRows(makeClient(fetch), rows, noWait);
  assert.equal(fetch.calls.length, 2);
});

test("ล้มครบ 3 ครั้ง → throw เพื่อให้ cursor ไม่ขยับ", async () => {
  const fetch = fakeFetch(() => refused(503, "hr_scan_unavailable", "ระบบรับสแกนยังไม่พร้อม"));
  await assert.rejects(() => pushRows(makeClient(fetch), rows, noWait), /503.*ระบบรับสแกนยังไม่พร้อม/);
  assert.equal(fetch.calls.length, 3);
});

test("รอระหว่างครั้งตาม delays", async () => {
  const waits = [];
  const fetch = fakeFetch(() => refused(503, "x", "ล่ม"));
  const options = { delays: [10, 20, 30], sleep: async (ms) => waits.push(ms) };
  await assert.rejects(() => pushRows(makeClient(fetch), rows, options));
  assert.deepEqual(waits, [10, 20]);
});

test("429 รอตาม Retry-After แล้วลองซ้ำ", async () => {
  const waits = [];
  const fetch = fakeFetch((n) => (n === 1 ? refused(429, "rate_limited", "เรียกถี่เกินไป", { "Retry-After": "7" }) : saved()));
  await pushRows(makeClient(fetch), rows, { delays: [1, 1, 1], sleep: async (ms) => waits.push(ms) });
  assert.deepEqual(waits, [7000]);
});

test("Retry-After ที่นานเกินถูกจำกัด ไม่ให้รอบค้าง", async () => {
  const waits = [];
  const fetch = fakeFetch((n) => (n === 1 ? refused(429, "rate_limited", "ถี่", { "Retry-After": "86400" }) : saved()));
  await pushRows(makeClient(fetch), rows, { delays: [1, 1, 1], sleep: async (ms) => waits.push(ms) });
  assert.deepEqual(waits, [65_000]);
});

test("429 ที่ไม่บอก Retry-After รอหนึ่งนาทีตามหน้าต่างของ API", async () => {
  const waits = [];
  const fetch = fakeFetch((n) => (n === 1 ? refused(429, "rate_limited", "ถี่") : saved()));
  await pushRows(makeClient(fetch), rows, { delays: [1, 1, 1], sleep: async (ms) => waits.push(ms) });
  assert.deepEqual(waits, [60_000]);
});

test("คีย์ใช้ไม่ได้ → throw ทันที ไม่ลองซ้ำ พร้อมสาเหตุจาก API", async () => {
  const fetch = fakeFetch(() => refused(401, "revoked_key", "คีย์นี้ถูกเพิกถอนแล้ว"));
  await assert.rejects(() => pushRows(makeClient(fetch), rows, noWait), /401.*revoked_key.*คีย์นี้ถูกเพิกถอนแล้ว/);
  assert.equal(fetch.calls.length, 1);
});

test("สาขาใน config ไม่ตรงคีย์ → throw ทันที ไม่ลองซ้ำ", async () => {
  const fetch = fakeFetch(() => refused(403, "branch_mismatch", "คีย์นี้เป็นของ Store 2"));
  await assert.rejects(() => pushRows(makeClient(fetch), rows, noWait), /branch_mismatch/);
  assert.equal(fetch.calls.length, 1);
});

test("คำขอถูกปฏิเสธเพราะรูปผิด → ไม่ลองซ้ำ", async () => {
  const fetch = fakeFetch(() => refused(422, "invalid_request", "พารามิเตอร์ไม่ถูกต้อง"));
  await assert.rejects(() => pushRows(makeClient(fetch), rows, noWait), /422/);
  assert.equal(fetch.calls.length, 1);
});

test("ตอบ 200 แต่ไม่ใช่ JSON ของ API → ไม่นับว่าสำเร็จ", async () => {
  const fetch = fakeFetch(() => new Response("<html>หน้าคั่นกลาง</html>", { status: 200 }));
  await assert.rejects(() => pushRows(makeClient(fetch), rows, noWait), /รูปแบบคำตอบ/);
  assert.equal(fetch.calls.length, 3);
});

test("API รับไม่ครบเท่าที่ส่ง → ไม่นับว่าสำเร็จ", async () => {
  const fetch = fakeFetch(() => saved(0));
  await assert.rejects(() => pushRows(makeClient(fetch), rows, noWait), /รับไป 0 แถว จากที่ส่ง 1 แถว/);
});

test("แถวที่ API ปฏิเสธถูก log แล้วเดินต่อ ไม่ทำให้ทั้งสาขาค้าง", async () => {
  const logger = fakeLogger();
  const fetch = fakeFetch(() => saved(2, { inserted: 1, rejected: [{ index: 1, reason: "invalid_scan_date" }] }));
  const pair = [...rows, { ...rows[0], employee_code: "902", scan_date: "2026-02-30" }];
  const res = await pushRows(makeClient(fetch, { logger }), pair, noWait);
  assert.equal(res.rejected, 1);
  assert.equal(res.pushed, 2);
  assert.equal(logger.errors.length, 1);
  assert.match(logger.errors[0], /ปฏิเสธ 1 แถว/);
  assert.match(logger.errors[0], /902 2026-02-30 08:01:02 invalid_scan_date/);
});

test("log แถวที่ถูกปฏิเสธไม่เกิน 5 แถวต่อครั้ง", async () => {
  const logger = fakeLogger();
  const many = Array.from({ length: 8 }, (_, i) => ({ ...rows[0], employee_code: `9${i}` }));
  const rejected = many.map((_, index) => ({ index, reason: "invalid_employee_code" }));
  const fetch = fakeFetch(() => saved(8, { inserted: 0, rejected }));
  await pushRows(makeClient(fetch, { logger }), many, noWait);
  assert.match(logger.errors[0], /ปฏิเสธ 8 แถว/);
  assert.equal(logger.errors[0].match(/invalid_employee_code/g).length, 5);
});

test("ยังไม่ได้ตั้งค่า → บอกให้ตั้งค่า", () => {
  assert.throws(() => createHrApiClient({ url: "", key: "jbk_test" }), /HR_API_URL/);
  assert.throws(() => createHrApiClient({ url: "https://api.example.test", key: "" }), /HR_API_KEY/);
});

test("ping คืนสาขาของคีย์และสแกนล่าสุด", async () => {
  const fetch = fakeFetch(() =>
    json(200, {
      ok: true,
      data: { branch: "Store 1", server_now: "2026-11-07T10:15:30", last_scan: "2026-11-07T08:01:02" },
    }),
  );
  const res = await pingApi(makeClient(fetch));
  assert.deepEqual(res, { branch: "Store 1", serverNow: "2026-11-07T10:15:30", lastScan: "2026-11-07T08:01:02" });
  assert.equal(fetch.calls[0].url, "https://api.example.test/v1/hr-scan/ping");
  assert.equal(fetch.calls[0].init.method, "GET");
});

test("ping ที่คีย์ใช้ไม่ได้ส่งสาเหตุจาก API ขึ้นมา", async () => {
  const fetch = fakeFetch(() => refused(401, "invalid_api_key", "คีย์ไม่ถูกต้อง"));
  await assert.rejects(() => pingApi(makeClient(fetch)), /คีย์ไม่ถูกต้อง/);
});

test("เวลาเซิร์ฟเวอร์อ่านจาก header Date แม้ HEAD ตอบ 405", async () => {
  const fetch = fakeFetch(() => new Response(null, { status: 405, headers: { Date: "Sat, 07 Nov 2026 03:27:25 GMT" } }));
  const at = await fetchApiTime(makeClient(fetch));
  assert.equal(at.toISOString(), "2026-11-07T03:27:25.000Z");
  assert.equal(fetch.calls[0].url, "https://api.example.test/v1/health");
  assert.equal(fetch.calls[0].init.method, "HEAD");
  assert.equal(fetch.calls[0].init.headers["User-Agent"], "hrscan-update/v0.8.0");
});

test("เวลาเซิร์ฟเวอร์อ่านไม่ได้ → null ไม่ throw", async () => {
  const down = fakeFetch(() => {
    throw new Error("fetch failed");
  });
  assert.equal(await fetchApiTime(makeClient(down)), null);
  const noHeader = fakeFetch(() => new Response(null, { status: 200 }));
  assert.equal(await fetchApiTime(makeClient(noHeader)), null);
  const badHeader = fakeFetch(() => new Response(null, { status: 200, headers: { Date: "ไม่ใช่เวลา" } }));
  assert.equal(await fetchApiTime(makeClient(badHeader)), null);
});
