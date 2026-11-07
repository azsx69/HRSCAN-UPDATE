import { test } from "node:test";
import assert from "node:assert/strict";
import { clockOptions, createDestination, describeDestination, needsSupabase } from "../src/destination.mjs";
import { pushRows as pushToHrApi } from "../src/hrApi.mjs";
import { pushRows as pushToSupabase } from "../src/supabase.mjs";

function makeConfig({ type = "supabase", queue = false, inventory = false, supabase = true, api = true } = {}) {
  return {
    version: "v0.8.0",
    destination: { type },
    hrApi: api ? { url: "https://api.example.test", key: "jbk_test" } : { url: "", key: "" },
    supabase: supabase ? { url: "https://x.supabase.co", serviceKey: "service" } : { url: "", serviceKey: "" },
    employeeImport: { enabled: queue },
    deviceInventory: { enabled: inventory },
  };
}

test("ค่าเดิมส่งขึ้น Supabase และใช้ client เดียวกับคิวพนักงาน", () => {
  const destination = createDestination(makeConfig());
  assert.equal(destination.pushRows, pushToSupabase);
  assert.equal(destination.supabase, destination.client);
});

test("โหมด api ส่งเข้า API ด้วยคีย์ของสาขา", () => {
  const destination = createDestination(makeConfig({ type: "api" }));
  assert.equal(destination.pushRows, pushToHrApi);
  assert.equal(destination.client.key, "jbk_test");
  assert.equal(destination.client.version, "v0.8.0");
});

test("โหมด api ที่ปิดคิวและ inventory ไม่ต้องมี Supabase เลย", () => {
  const destination = createDestination(makeConfig({ type: "api", supabase: false }));
  assert.equal(destination.supabase, null);
});

test("โหมด api ที่เปิดคิวพนักงานยังต้องใช้ Supabase", () => {
  const destination = createDestination(makeConfig({ type: "api", queue: true }));
  assert.notEqual(destination.supabase, null);
  assert.notEqual(destination.supabase, destination.client);
});

test("โหมด api ที่เปิด inventory ยังต้องใช้ Supabase", () => {
  assert.equal(needsSupabase(makeConfig({ type: "api", inventory: true })), true);
});

test("โหมด api ที่เปิดคิวแต่ไม่ได้ตั้ง Supabase ต้องบอกตั้งแต่เริ่ม", () => {
  assert.throws(() => createDestination(makeConfig({ type: "api", queue: true, supabase: false })), /SUPABASE_URL/);
});

test("โหมด api ที่ไม่ได้ตั้งคีย์ต้องบอกตั้งแต่เริ่ม", () => {
  assert.throws(() => createDestination(makeConfig({ type: "api", api: false })), /HR_API_KEY/);
});

test("ปลายทางพิมพ์ผิดต้อง error ห้ามถอยไป Supabase เงียบ ๆ", () => {
  assert.throws(() => createDestination(makeConfig({ type: "apii" })), /apii/);
});

test("คำอธิบายปลายทางสำหรับ log และหน้าสถานะ", () => {
  assert.equal(describeDestination(makeConfig()), "Supabase");
  assert.equal(describeDestination(makeConfig({ type: "api" })), "API ภายนอก https://api.example.test");
  assert.equal(describeDestination(makeConfig({ type: "api", api: false })), "API ภายนอก (ยังไม่ได้ตั้งค่า)");
});

test("โหมด api อ่านเวลาอ้างอิงจาก API ส่วนโหมดเดิมใช้ค่าปกติของนาฬิกา", async () => {
  const config = makeConfig({ type: "api" });
  const destination = createDestination(config);
  destination.client.fetch = async () => new Response(null, { status: 405, headers: { Date: "Sat, 07 Nov 2026 03:27:25 GMT" } });
  const options = clockOptions(config, destination);
  assert.equal((await options.fetchTime()).toISOString(), "2026-11-07T03:27:25.000Z");
  assert.deepEqual(clockOptions(makeConfig(), createDestination(makeConfig())), {});
});
