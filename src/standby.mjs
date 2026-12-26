// เครื่องหลัก/เครื่องสำรองของสาขาที่มีเครื่องสแกนตัวเดียว — เครื่อง ZKTeco รับได้ทีละ 1 การเชื่อมต่อ
// จึงเปิดสองเครื่องพร้อมกันไม่ได้ เครื่องสำรองต้องถามเครื่องหลักก่อนทุกรอบว่ายังทำงานอยู่ไหม
//
// ไม่ใช้ ping เพราะบอกได้แค่ว่าคอมเปิดอยู่ ถ้า service ตายแต่คอมยังเปิด จะไม่มีใครส่งข้อมูลเลย
import http from "node:http";
import { canonicalBranch } from "./employeeImport.mjs";
import { writeState } from "./state.mjs";
import { toThaiStamp } from "./thaiTime.mjs";

// ทั้งสองเครื่องและกฎ firewall ใน install-service.bat ต้องใช้เลขเดียวกัน
export const STATUS_PORT = 4371;

const APP = "hrscan-update";
const ROLES = ["single", "primary", "backup"];

// หลุดรอบเดียวเกิดได้ตอนเครื่องหลักอัปเดตหรือรีสตาร์ต ยังไม่ใช่เหตุให้สลับ
// รอนานขึ้นไม่เสียอะไร เพราะรายการสแกนยังอยู่ในเครื่องสแกน
const MISS_LIMIT = 3;

export function validateStandby({ standby: { role, primaryHost }, source }) {
  // พิมพ์ผิดแล้วถอยไปเป็นเครื่องเดียวเงียบ ๆ จะทำให้สองเครื่องแย่งเครื่องสแกนกันตลอด
  if (!ROLES.includes(role)) {
    throw new Error(`[standby] role = "${role}" ไม่รู้จัก — ใช้ได้เฉพาะ ${ROLES.join(", ")}`);
  }
  if (role !== "backup") return;
  if (!primaryHost) throw new Error("เครื่องสำรองต้องตั้ง [standby] primary_host เป็น IP ของเครื่องหลัก");
  if (source.type === "biotime") {
    throw new Error("สาขาที่ใช้ ZKBioTime ใช้เครื่องสำรองไม่ได้ — ข้อมูลสแกนอยู่ในฐานของเครื่องหลักเท่านั้น");
  }
}

// อยู่ในหน่วยความจำ ไม่ใช้ last_run_at ใน state.json: เครื่องที่ปิดไปทั้งคืนจะดูเหมือนตายตอนเพิ่งบูต
// แล้วเครื่องสำรองจะไม่ยอมหยุดทั้งที่เครื่องหลักเริ่มทำรอบแรกแล้ว
export function createHeartbeat({ intervalMinutes, now = Date.now }) {
  let last = now();
  return {
    touch: () => { last = now(); },
    isAlive: () => now() - last <= MISS_LIMIT * Math.max(1, intervalMinutes) * 60_000,
  };
}

// เปิดให้ทั้ง LAN ถามได้ จึงตอบเฉพาะที่ต้องใช้ตัดสิน — ห้ามเพิ่มคีย์ ค่าตั้ง หรือข้อมูลพนักงาน
export function startStatusServer({ branch, heartbeat, logger, port = STATUS_PORT, host }) {
  const server = http.createServer((req, res) => {
    if (req.method !== "GET" || req.url !== "/status") {
      res.writeHead(404).end();
      return;
    }
    res.writeHead(200, { "content-type": "application/json; charset=utf-8" });
    res.end(JSON.stringify({ app: APP, branch, alive: heartbeat.isAlive() }));
  });
  // การส่งข้อมูลสแกนเป็นงานหลัก เปิดพอร์ตไม่ได้ต้องไม่ทำให้ service ล้ม
  server.on("error", (e) => {
    logger.err(`เปิดพอร์ต ${port} ไม่ได้ (${e.message}) — เครื่องสำรองจะเข้าใจว่าเครื่องนี้ดับ`);
  });
  server.listen(port, host);
  return server;
}

// คืน null เมื่อเครื่องหลักทำงานปกติ หรือข้อความบอกปัญหา
export async function checkPrimary({ host, branch, port = STATUS_PORT, timeoutMs = 5000 }) {
  let text;
  try {
    const res = await fetch(`http://${host}:${port}/status`, { signal: AbortSignal.timeout(timeoutMs) });
    text = await res.text();
  } catch (e) {
    return `ต่อไม่ได้: ${e.cause?.code ?? e.message}`;
  }

  let status;
  try {
    status = JSON.parse(text);
  } catch {
    // ไม่ใช่ JSON = โปรแกรมอื่นบน IP นั้น ตกไปที่การเช็คด้านล่าง
  }
  if (status?.app !== APP) return `${host} ไม่ใช่ HRSCAN — ตรวจ IP เครื่องหลัก`;
  if (canonicalBranch(status.branch) !== canonicalBranch(branch)) return `${host} เป็นเครื่องของ ${status.branch}`;
  return status.alive ? null : "โปรแกรมที่เครื่องหลักค้าง";
}

// สร้างครั้งเดียวตอน service เริ่ม แล้วเรียกฟังก์ชันที่คืนมาก่อนทุกรอบ: true = รอบนี้ต้องทำงานแทนเครื่องหลัก
export function createStandbyGate({ statePath, logger, check }) {
  let misses = 0;
  let mode = null;

  return async function shouldRun() {
    const problem = await check();
    misses = problem ? misses + 1 : 0;

    if (!problem) {
      if (mode !== "waiting") logger.info("เครื่องหลักทำงานปกติ — เครื่องสำรองรอ ไม่แตะเครื่องสแกน");
      mode = "waiting";
    } else if (mode !== "active") {
      logger.err(`ติดต่อเครื่องหลักไม่ได้ ครั้งที่ ${misses}/${MISS_LIMIT} (${problem})`);
      if (misses >= MISS_LIMIT) {
        logger.info("เครื่องสำรองเริ่มทำงานแทนเครื่องหลัก");
        mode = "active";
      }
    }

    writeState(statePath, {
      standby_state: mode === "active" ? "active" : "waiting",
      standby_checked_at: toThaiStamp(new Date()),
      standby_error: problem,
    });
    return mode === "active";
  };
}

// บรรทัด "บทบาท" ในหน้าสถานะ — null = เครื่องเดียว ไม่ต้องแสดง
export function describeStandby({ role, primaryHost }, state) {
  if (role === "primary") return `เครื่องหลัก (เครื่องสำรองถามสถานะที่พอร์ต ${STATUS_PORT})`;
  if (role !== "backup") return null;
  if (!state.standby_checked_at) return `เครื่องสำรองของ ${primaryHost} — ยังไม่ได้ตรวจเครื่องหลัก`;

  const doing = state.standby_state === "active" ? "กำลังทำงานแทน" : "กำลังรอ";
  const primary = state.standby_error ?? "ทำงานปกติ";
  return `เครื่องสำรอง ${doing} — เครื่องหลัก ${primaryHost}: ${primary} (ตรวจเมื่อ ${state.standby_checked_at})`;
}
