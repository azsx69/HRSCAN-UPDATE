import { test } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import {
  checkPrimary,
  createHeartbeat,
  createStandbyGate,
  describeStandby,
  startStatusServer,
  validateStandby,
} from "../src/standby.mjs";
import { readState } from "../src/state.mjs";

const quiet = () => {
  const lines = [];
  return {
    lines,
    info: (m) => lines.push(`info ${m}`),
    err: (m) => lines.push(`err ${m}`),
    ok: (m) => lines.push(`ok ${m}`),
  };
};
const newStatePath = () => path.join(mkdtempSync(path.join(tmpdir(), "hrscan-standby-")), "state.json");
const MIN = 60_000;

// เปิดเซิร์ฟเวอร์จริงบน loopback ด้วยพอร์ตว่าง แล้วปิดให้เมื่อจบเทสต์
async function listen(t, server) {
  await new Promise((resolve) => (server.listening ? resolve() : server.once("listening", resolve)));
  t.after(() => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); }));
  return server.address().port;
}

function primaryServer(t, { branch = "Store 1", heartbeat = createHeartbeat({ intervalMinutes: 5 }) } = {}) {
  return listen(t, startStatusServer({ branch, heartbeat, logger: quiet(), port: 0, host: "127.0.0.1" }));
}

// ---- สัญญาณชีพของเครื่องหลัก ----

test("เพิ่งเริ่มทำงานถือว่าปกติ แม้ยังไม่จบรอบแรก", () => {
  // ถ้าอิง last_run_at ใน state.json เครื่องที่ปิดไปทั้งคืนจะถูกมองว่าตายตอนเพิ่งบูต แล้วสองเครื่องจะชนกัน
  assert.equal(createHeartbeat({ intervalMinutes: 5 }).isAlive(), true);
});

test("ไม่ขยับเกิน 3 รอบถือว่าค้าง", () => {
  let now = 0;
  const heartbeat = createHeartbeat({ intervalMinutes: 5, now: () => now });
  now = 15 * MIN;
  assert.equal(heartbeat.isAlive(), true);
  now = 15 * MIN + 1;
  assert.equal(heartbeat.isAlive(), false);
});

test("ขยับแล้วกลับมาปกติ", () => {
  let now = 0;
  const heartbeat = createHeartbeat({ intervalMinutes: 5, now: () => now });
  now = 60 * MIN;
  heartbeat.touch();
  assert.equal(heartbeat.isAlive(), true);
});

// ---- เครื่องสำรองถามเครื่องหลักผ่าน HTTP จริง ----

test("เครื่องหลักปกติ → ไม่มีปัญหา", async (t) => {
  const port = await primaryServer(t);
  assert.equal(await checkPrimary({ host: "127.0.0.1", port, branch: "Store 1" }), null);
});

test("ชื่อสาขาที่เขียนต่างกันแค่ตัวพิมพ์หรือช่องว่างถือว่าสาขาเดียวกัน", async (t) => {
  const port = await primaryServer(t, { branch: "store  1" });
  assert.equal(await checkPrimary({ host: "127.0.0.1", port, branch: "Store 1" }), null);
});

test("เครื่องหลักปิดอยู่ → บอกว่าต่อไม่ได้", async (t) => {
  const port = await primaryServer(t);
  const closed = http.createServer().listen(0, "127.0.0.1");
  await new Promise((resolve) => closed.once("listening", resolve));
  const deadPort = closed.address().port;
  await new Promise((resolve) => closed.close(resolve));
  assert.notEqual(deadPort, port);
  assert.match(await checkPrimary({ host: "127.0.0.1", port: deadPort, branch: "Store 1" }), /ต่อไม่ได้/);
});

test("เครื่องหลักรับสายแต่ไม่ตอบ → หมดเวลาแล้วถือว่าต่อไม่ได้", async (t) => {
  const port = await listen(t, http.createServer(() => {}).listen(0, "127.0.0.1"));
  assert.match(await checkPrimary({ host: "127.0.0.1", port, branch: "Store 1", timeoutMs: 100 }), /ต่อไม่ได้/);
});

test("เครื่องหลักค้าง → ถือว่ามีปัญหา", async (t) => {
  const port = await primaryServer(t, { heartbeat: { isAlive: () => false } });
  assert.match(await checkPrimary({ host: "127.0.0.1", port, branch: "Store 1" }), /ค้าง/);
});

test("เครื่องหลักเป็นของสาขาอื่น → ถือว่ามีปัญหาและบอกชื่อสาขา", async (t) => {
  const port = await primaryServer(t, { branch: "Store 3" });
  assert.match(await checkPrimary({ host: "127.0.0.1", port, branch: "Store 1" }), /Store 3/);
});

test("IP ชี้ไปโปรแกรมอื่น → ไม่หลงเชื่อว่าเป็นเครื่องหลัก", async (t) => {
  const other = http.createServer((_, res) => res.end("<html>router</html>")).listen(0, "127.0.0.1");
  const port = await listen(t, other);
  assert.match(await checkPrimary({ host: "127.0.0.1", port, branch: "Store 1" }), /ไม่ใช่ HRSCAN/);
});

test("หน้าสถานะไม่เปิดเผยอะไรเกินที่เครื่องสำรองต้องใช้", async (t) => {
  const port = await primaryServer(t);
  const body = await (await fetch(`http://127.0.0.1:${port}/status`)).json();
  assert.deepEqual(body, { app: "hrscan-update", branch: "Store 1", alive: true });
  assert.equal((await fetch(`http://127.0.0.1:${port}/config.ini`)).status, 404);
  assert.equal((await fetch(`http://127.0.0.1:${port}/status`, { method: "POST" })).status, 404);
});

test("พอร์ตถูกใช้อยู่ → log แล้วทำงานต่อ ไม่ทำให้ service ล้ม", async (t) => {
  const port = await primaryServer(t);
  const logger = quiet();
  const second = startStatusServer({
    branch: "Store 1", heartbeat: { isAlive: () => true }, logger, port, host: "127.0.0.1",
  });
  await new Promise((resolve) => second.once("error", resolve));
  assert.match(logger.lines.join("\n"), /err .*เครื่องสำรอง/);
});

// ---- ตัดสินว่ารอบนี้เครื่องสำรองต้องทำงานไหม ----

// ป้อนผลตรวจทีละรอบ: null = เครื่องหลักปกติ, ข้อความ = มีปัญหา
function gateWith(results, { statePath = newStatePath(), logger = quiet() } = {}) {
  const queue = [...results];
  const shouldRun = createStandbyGate({ statePath, logger, check: async () => queue.shift() });
  return { statePath, logger, run: async () => {
    const out = [];
    while (queue.length) out.push(await shouldRun());
    return out;
  } };
}

test("เครื่องหลักปกติ → เครื่องสำรองไม่ทำงาน", async () => {
  assert.deepEqual(await gateWith([null, null]).run(), [false, false]);
});

test("ติดต่อไม่ได้ครบ 3 รอบติดกันจึงทำงานแทน และทำต่อจนกว่าเครื่องหลักจะกลับมา", async () => {
  const gate = gateWith(["x", "x", "x", "x", null]);
  assert.deepEqual(await gate.run(), [false, false, true, true, false]);
});

test("หลุดไม่ติดกันไม่นับสะสม", async () => {
  // เครื่องหลักรีสตาร์ตตอนอัปเดตหลุดแค่รอบเดียว ต้องไม่ทำให้สลับไปมา
  assert.deepEqual(await gateWith(["x", "x", null, "x", "x"]).run(), [false, false, false, false, false]);
});

test("หลังเครื่องหลักกลับมา ต้องหลุดครบ 3 รอบใหม่จึงทำงานแทนอีก", async () => {
  const gate = gateWith(["x", "x", "x", null, "x", "x", "x"]);
  assert.deepEqual(await gate.run(), [false, false, true, false, false, false, true]);
});

test("log เฉพาะตอนสถานะเปลี่ยน ไม่ซ้ำทุกรอบ", async () => {
  const gate = gateWith([null, null, null, "x", "x", "x", "x", "x", null, null]);
  await gate.run();
  const count = (re) => gate.logger.lines.filter((l) => re.test(l)).length;
  assert.equal(count(/ปกติ/), 2);
  assert.equal(count(/ทำงานแทน/), 1);
  assert.equal(count(/ครั้งที่/), 3);
});

test("จดสถานะลง state.json โดยไม่แตะตัวจำการส่ง", async () => {
  const gate = gateWith(["หมดเวลา", "หมดเวลา", "หมดเวลา"]);
  await gate.run();
  const s = readState(gate.statePath);
  assert.equal(s.standby_state, "active");
  assert.equal(s.standby_error, "หมดเวลา");
  assert.match(s.standby_checked_at, /^\d{4}-\d{2}-\d{2} /);
  assert.equal(s.last_scan_at, null);
  assert.equal(s.last_run_at, null);
});

// ---- ตรวจค่าตั้งก่อนเริ่ม ----

const config = (standby, source = "device") => ({ standby, source: { type: source } });

test("ค่าตั้งที่ถูกต้องผ่าน", () => {
  validateStandby(config({ role: "single", primaryHost: "" }));
  validateStandby(config({ role: "single", primaryHost: "" }, "biotime"));
  validateStandby(config({ role: "primary", primaryHost: "" }));
  validateStandby(config({ role: "backup", primaryHost: "192.168.88.10" }));
});

test("พิมพ์บทบาทผิดต้องดังตั้งแต่เริ่ม ไม่ถอยไปทำงานเงียบ ๆ", () => {
  assert.throws(() => validateStandby(config({ role: "bakcup", primaryHost: "" })), /bakcup/);
});

test("เครื่องสำรองที่ไม่บอก IP เครื่องหลักเริ่มไม่ได้", () => {
  assert.throws(() => validateStandby(config({ role: "backup", primaryHost: "" })), /primary_host/);
});

test("สาขา ZKBioTime ใช้เครื่องสำรองไม่ได้", () => {
  assert.throws(() => validateStandby(config({ role: "backup", primaryHost: "10.0.0.1" }, "biotime")), /ZKBioTime/);
});

// ---- ข้อความในหน้าสถานะ ----

const backup = { role: "backup", primaryHost: "192.168.88.10" };

test("หน้าสถานะบอกบทบาทและสิ่งที่เครื่องสำรองกำลังทำ", () => {
  assert.equal(describeStandby({ role: "single" }, {}), null);
  assert.match(describeStandby({ role: "primary" }, {}), /^เครื่องหลัก/);
  assert.match(describeStandby(backup, {}), /ยังไม่ได้ตรวจ/);
  const at = "2026-12-26 10:00:00";
  assert.match(
    describeStandby(backup, { standby_state: "waiting", standby_checked_at: at, standby_error: null }),
    /กำลังรอ.*192\.168\.88\.10.*2026-12-26 10:00:00/,
  );
  assert.match(
    describeStandby(backup, { standby_state: "waiting", standby_checked_at: at, standby_error: "ต่อไม่ได้" }),
    /กำลังรอ.*ต่อไม่ได้/,
  );
  assert.match(
    describeStandby(backup, { standby_state: "active", standby_checked_at: at, standby_error: "ต่อไม่ได้" }),
    /ทำงานแทน/,
  );
});
