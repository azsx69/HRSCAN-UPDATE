// คำสั่งที่สคริปต์ .bat ในเมนูเรียกใช้
//   node src\cli.mjs status         แสดงสถานะจาก state.json
//   node src\cli.mjs test-source    ทดสอบต่อแหล่งข้อมูลสแกน (เครื่อง ZKTeco หรือฐาน ZKBioTime)
//   node src\cli.mjs test-supabase  ทดสอบต่อ Supabase
//   node src\cli.mjs test-destination  ทดสอบปลายทางตาม [destination] type
//   node src\cli.mjs test-primary   เครื่องสำรอง: ถามว่าเครื่องหลักยังทำงานไหม (บทบาทอื่นไม่ทำอะไร)
//   node src\cli.mjs role           พิมพ์บทบาทของเครื่องนี้ ให้ install-service.bat เปิด firewall ได้ถูก
//   node src\cli.mjs sync-now       สั่ง sync 1 รอบแบบเห็นผลบนจอ
//   node src\cli.mjs sync-range <ตั้งแต่> <ถึง>   ดึงย้อนหลังตามช่วงวันที่ โดยไม่แตะตัวจำของ service
//   node src\cli.mjs sync-inventory-now   อ่านรายชื่อผู้ใช้ทั้งเครื่องขึ้น Supabase
// ทุกคำสั่งคืน exit code 0 = สำเร็จ, 1 = ไม่สำเร็จ ให้ .bat เช็คได้
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { loadConfig } from "./config.mjs";
import { createLogger } from "./logger.mjs";
import { createReader, createTester, describeSource, isBiotime } from "./source.mjs";
import { createClient } from "./supabase.mjs";
import { createDestination, describeDestination, isHrApi, needsSupabase } from "./destination.mjs";
import { createHrApiClient, pingApi } from "./hrApi.mjs";
import { runRange, runSync } from "./sync.mjs";
import { canonicalBranch, runEmployeeImportQueue } from "./employeeImport.mjs";
import { syncDeviceInventory } from "./deviceInventory.mjs";
import { acquireDeviceLock } from "./lock.mjs";
import { describeDrift, measureDeviceClockDrift } from "./deviceClock.mjs";
import { checkPrimary, describeStandby, validateStandby } from "./standby.mjs";
import { readState, writeState } from "./state.mjs";
import { parseThaiStamp, toThaiStamp } from "./thaiTime.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const statePath = path.join(root, "state.json");

function version() {
  const file = path.join(root, "VERSION");
  return existsSync(file) ? readFileSync(file, "utf8").trim() : "(ไม่ทราบ)";
}

function isConfigured() {
  return existsSync(path.join(root, "config.ini"));
}

function showStatus(config) {
  const s = readState(statePath);
  console.log(`เวอร์ชัน       : ${version()}`);
  console.log(`สาขา          : ${config.branch.code}${isConfigured() ? "" : "  (ยังไม่ได้ตั้งค่า)"}`);
  const standby = describeStandby(config.standby, s);
  if (standby) console.log(`บทบาท         : ${standby}`);
  console.log(`แหล่งข้อมูล     : ${describeSource(config)}`);
  console.log(`ปลายทาง       : ${describeDestination(config)}`);
  console.log(`ความถี่        : ทุก ${config.sync.intervalMinutes} นาที`);
  console.log(`คิวนำเข้าพนักงาน: ${config.employeeImport.enabled ? `เปิด (ครั้งละ ${config.employeeImport.batchSize})` : "ปิด"}`);
  console.log(
    `inventory เครื่อง : ${config.deviceInventory.enabled ? `เปิด (ทุก ${config.deviceInventory.intervalMinutes} นาที)` : "ปิด"}`,
  );
  console.log(`เริ่มดึงตั้งแต่   : ${config.sync.startDate || "(ไม่กำหนด)"}`);
  console.log(`สแกนถึง        : ${s.last_scan_at ?? "ยังไม่เคยส่ง"}`);
  console.log(`รันล่าสุด       : ${s.last_run_at ?? "-"}  (${s.last_result ?? "-"})`);
  console.log(`ส่งสะสม        : ${s.pushed_total.toLocaleString()} แถว`);
  if (config.deviceInventory.enabled) {
    console.log(
      `inventory ล่าสุด : ${s.last_inventory_sync_at ?? "ยังไม่เคยส่ง"}  ` +
        `(${s.last_inventory_result ?? "-"}, ${s.last_inventory_count.toLocaleString()} คน)`,
    );
    if (s.last_inventory_error) console.log(`inventory error  : ${s.last_inventory_error}`);
  }
  if (s.last_error) console.log(`ข้อผิดพลาดล่าสุด : ${s.last_error}`);
  return 0;
}

async function checkSource(config) {
  console.log(`กำลังเชื่อมต่อ ${describeSource(config)} ...`);
  try {
    const r = await createTester(config)();
    console.log(`[OK] อ่าน log ได้ ${r.total.toLocaleString()} แถว`);
    if (r.latest) console.log(`     สแกนล่าสุดที่บันทึกไว้: ${toThaiStamp(r.latest)}`);
    // ให้คนหน้างานยืนยันด้วยตาว่าชื่อไทยไม่เพี้ยน — เป็นอาการที่ test อัตโนมัติจับไม่ได้
    if (r.sampleName) console.log(`     ตัวอย่างชื่อพนักงาน: ${r.sampleName}  <- ถ้าอ่านไม่ออกแปลว่า encoding เพี้ยน`);
    if (!isBiotime(config)) {
      // ดูอย่างเดียว — service เป็นคนตั้งเวลาให้ทุกรอบ
      try {
        console.log(`     นาฬิกาเครื่องสแกน: ${describeDrift(await measureDeviceClockDrift(config.device))}`);
      } catch (e) {
        console.log(`     อ่านนาฬิกาเครื่องสแกนไม่ได้: ${e.message}`);
      }
    }
    return 0;
  } catch (e) {
    console.log(`[ไม่สำเร็จ] ${e.message}`);
    console.log(
      isBiotime(config)
        ? "     ตรวจว่า ZKBioTime เปิดอยู่ และค่า [biotime] psql_path/port/database ถูกต้อง"
        : "     ตรวจ IP/พอร์ต ในการตั้งค่า และตรวจว่าเครื่องสแกนเปิดอยู่และอยู่วง LAN เดียวกัน",
    );
    return 1;
  }
}

async function checkSupabase(config) {
  console.log(`กำลังต่อ Supabase ${config.supabase.url || "(ยังไม่ได้ตั้งค่า)"} ...`);
  try {
    const client = createClient(config.supabase);
    // ขอแถวเดียวพอให้รู้ว่าคีย์ใช้ได้และตารางมีจริง — เลี่ยงการดึงข้อมูลโดยไม่จำเป็น
    const { error } = await client.from("fingerprint_attendance").select("id").limit(1);
    if (error) throw new Error(error.message);
    console.log("[OK] เชื่อมต่อได้ และเห็นตาราง fingerprint_attendance");
    return 0;
  } catch (e) {
    console.log(`[ไม่สำเร็จ] ${e.message}`);
    console.log("     ตรวจ SUPABASE_URL และ SUPABASE_SERVICE_KEY ในการตั้งค่า");
    return 1;
  }
}

async function checkHrApi(config) {
  console.log(`กำลังต่อ ${describeDestination(config)} ...`);
  try {
    const r = await pingApi(createHrApiClient({ ...config.hrApi, version: config.version }));
    const expected = canonicalBranch(config.branch.code);
    if (r.branch !== expected) {
      console.log(`[ไม่สำเร็จ] คีย์นี้เป็นของ ${r.branch} แต่ config.ini ตั้งสาขาเป็น ${expected}`);
      console.log("     ตรวจ [branch] code หรือขอคีย์ของสาขานี้จากผู้ดูแล");
      return 1;
    }
    console.log(`[OK] คีย์ใช้ได้ สาขา ${r.branch} · เวลาเซิร์ฟเวอร์ ${r.serverNow}`);
    console.log(`     สแกนล่าสุดในฐาน HR: ${r.lastScan ?? "ยังไม่มี"}`);
    return 0;
  } catch (e) {
    console.log(`[ไม่สำเร็จ] ${e.message}`);
    console.log("     ตรวจ HR_API_URL และ HR_API_KEY ในการตั้งค่า");
    return 1;
  }
}

async function checkDestination(config) {
  if (!isHrApi(config)) return checkSupabase(config);
  const code = await checkHrApi(config);
  if (!needsSupabase(config)) return code;
  // คิวนำเข้าพนักงานกับ inventory ยังอยู่บน Supabase ต้องทดสอบด้วย
  return (await checkSupabase(config)) || code;
}

function askPrimary(config) {
  return checkPrimary({ host: config.standby.primaryHost, branch: config.branch.code });
}

async function testPrimary(config) {
  try {
    validateStandby(config);
  } catch (e) {
    console.log(`[ไม่สำเร็จ] ${e.message}`);
    return 1;
  }
  if (config.standby.role !== "backup") return 0;

  const { primaryHost } = config.standby;
  console.log(`--- เครื่องหลัก ${primaryHost} ---`);
  const problem = await askPrimary(config);
  if (!problem) {
    console.log("[OK] เครื่องหลักทำงานปกติ");
    return 0;
  }
  console.log(`[ไม่สำเร็จ] ${problem}`);
  console.log("     ตรวจ IP เครื่องหลัก และตรวจว่าเครื่องหลักตั้งบทบาทเป็นเครื่องหลักแล้วติดตั้ง service ใหม่ (เมนูข้อ 10)");
  return 1;
}

// เครื่องสแกนรับได้ทีละ 1 การเชื่อมต่อ คำสั่งบนเครื่องสำรองจึงไปขัดรอบของเครื่องหลักได้
// การทดสอบยอมให้ทำ เพราะตอนติดตั้งต้องรู้ว่าเครื่องสำรองต่อเครื่องสแกนถึง ส่วนคำสั่งอื่นสั่งที่เครื่องหลักได้ผลเท่ากัน
async function primaryIsUsingDevice(config, command) {
  if (config.standby.role !== "backup" || (await askPrimary(config))) return false;
  if (command === "test-source" || command === "test-device") {
    console.log("หมายเหตุ: เครื่องหลักกำลังใช้เครื่องสแกนอยู่ ถ้าต่อไม่ติดให้รอสักครู่แล้วทดสอบใหม่");
    return false;
  }
  console.log(`  [x] เครื่องหลัก ${config.standby.primaryHost} ทำงานอยู่ — ให้สั่งที่เครื่องหลักแทน`);
  return true;
}

async function syncNow(config) {
  const logger = createLogger({ dir: path.join(root, "logs"), keepDays: config.log.keepDays });
  try {
    const { pushRows, client } = createDestination(config, { logger });
    const readAttendance = createReader(config);
    const res = await runSync({ config, logger, statePath, readAttendance, pushRows, client });
    return res.ok ? 0 : 1;
  } catch (e) {
    logger.err(`ไม่สำเร็จ: ${e.message}`);
    return 1;
  }
}

// ค่ามาจากคนพิมพ์สด ๆ จึงต้องเข้มกว่าที่ parseThaiStamp ให้: Date จะ normalize วันที่เกินช่วง
// ให้เงียบ ๆ (2026-13-45 กลายเป็น 2027-02-14) ถ้าปล่อยผ่าน คนพิมพ์ผิดจะได้ข้อมูลคนละช่วงโดยไม่รู้ตัว
//
// endOfDay: ขอบบนที่เป็นวันที่ล้วนหมายถึง "ทั้งวันนั้น" ไม่ใช่เที่ยงคืนตรงซึ่งจะได้แค่วินาทีเดียว
function parseRangeArg(text, { endOfDay = false } = {}) {
  const at = parseThaiStamp(text);
  if (!at) return null;
  const raw = String(text).trim().replace("T", " ");
  if (toThaiStamp(at).slice(0, raw.length) !== raw) return null;
  if (endOfDay && raw.length === 10) at.setHours(23, 59, 59);
  return at;
}

async function syncRange(config, fromText, toText) {
  const from = parseRangeArg(fromText);
  const until = parseRangeArg(toText, { endOfDay: true });

  if (!from || !until) {
    console.log("ใช้: node src\\cli.mjs sync-range <ตั้งแต่> <ถึง>");
    console.log("     เช่น node src\\cli.mjs sync-range 2026-07-01 2026-07-31   (รวมข้อมูลทั้งวันที่ 31)");
    return 1;
  }
  if (from > until) {
    console.log("วันที่เริ่มต้องไม่อยู่หลังวันที่สิ้นสุด");
    return 1;
  }
  if (!isBiotime(config)) {
    console.log("หมายเหตุ: แหล่งเป็นเครื่องสแกน ต้องหยุด service ก่อน ไม่งั้นต่อเครื่องไม่ติด (เมนูข้อ 5 หยุดให้เอง)");
  }

  const logger = createLogger({ dir: path.join(root, "logs"), keepDays: config.log.keepDays });
  try {
    const { pushRows, client } = createDestination(config, { logger });
    const readAttendance = createReader(config);
    const res = await runRange({
      config,
      logger,
      client,
      pushRows,
      readAttendance,
      from: toThaiStamp(from),
      until: toThaiStamp(until),
    });
    return res.ok ? 0 : 1;
  } catch (e) {
    logger.err(`ไม่สำเร็จ: ${e.message}`);
    return 1;
  }
}

async function importUsersNow(config) {
  if (!config.employeeImport.enabled) {
    console.log("คิวนำเข้าพนักงานยังไม่เปิด — ตั้ง [employee_import] enabled = true ใน config.ini ของสาขานี้");
    return 1;
  }
  const logger = createLogger({ dir: path.join(root, "logs"), keepDays: config.log.keepDays });
  try {
    const client = createClient(config.supabase);
    const result = await runEmployeeImportQueue({
      client,
      branch: config.branch.code,
      workerId: config.employeeImport.workerId,
      limit: config.employeeImport.batchSize,
      device: config.device,
      logger,
    });
    console.log(`คิวนำเข้า: รับ ${result.claimed} · สำเร็จ ${result.completed} · ไม่สำเร็จ ${result.failed}`);
    return result.failed === 0 ? 0 : 1;
  } catch (e) {
    logger.err(`นำเข้าพนักงานไม่สำเร็จ: ${e.message}`);
    return 1;
  }
}

async function syncInventoryNow(config) {
  if (isBiotime(config)) {
    console.log("inventory รองรับเฉพาะ source = device — ห้ามต่อตรงเมื่อ ZKBioTime ยึดเครื่องอยู่");
    return 1;
  }
  const logger = createLogger({ dir: path.join(root, "logs"), keepDays: config.log.keepDays });
  const attemptedAt = new Date();
  writeState(statePath, { last_inventory_attempt_at: toThaiStamp(attemptedAt) });
  try {
    const client = createClient(config.supabase);
    const result = await syncDeviceInventory({
      client,
      branch: config.branch.code,
      machineCode: config.branch.machineCode,
      device: config.device,
      logger,
    });
    writeState(statePath, {
      last_inventory_sync_at: toThaiStamp(new Date()),
      last_inventory_result: "ok",
      last_inventory_error: null,
      last_inventory_count: result.present,
    });
    console.log(`inventory: พบในเครื่อง ${result.present} · ไม่อยู่ในเครื่อง ${result.missing}`);
    return 0;
  } catch (e) {
    writeState(statePath, { last_inventory_result: "error", last_inventory_error: e.message });
    logger.err(`ส่ง inventory เครื่องไม่สำเร็จ: ${e.message}`);
    return 1;
  }
}

async function main() {
  const command = process.argv[2] ?? "status";
  const config = loadConfig(root);

  if (command === "status") return showStatus(config);

  if (!isConfigured()) {
    console.log("ยังไม่ได้ตั้งค่า — รัน install\\bootstrap.bat ก่อน");
    return 1;
  }

  if (command === "test-supabase") return checkSupabase(config);
  if (command === "test-destination") return checkDestination(config);
  if (command === "test-primary") return testPrimary(config);
  if (command === "role") {
    console.log(config.standby.role);
    return 0;
  }

  // คำสั่งที่ต้องคุยกับเครื่องสแกน ต้องถือล็อกก่อน ไม่งั้นชนกับรอบของ service แล้วต่อไม่ติดทั้งคู่
  // (เมนูหยุด service ให้อยู่แล้ว ล็อกนี้ไว้กันคนที่พิมพ์คำสั่งเองจาก CMD)
  const deviceCommands = {
    "test-device": () => checkSource(config),
    "test-source": () => checkSource(config),
    "sync-now": () => syncNow(config),
    "sync-range": () => syncRange(config, process.argv[3], process.argv[4]),
    "import-users-now": () => importUsersNow(config),
    "sync-inventory-now": () => syncInventoryNow(config),
  };
  if (deviceCommands[command]) {
    if (await primaryIsUsingDevice(config, command)) return 1;
    let release;
    try {
      release = acquireDeviceLock(path.join(root, ".sync.lock"), { owner: `cli ${command}` });
    } catch (e) {
      // แยกจาก error ของตัวคำสั่งเอง เพื่อไม่ให้ "ต่อเครื่องไม่ได้" ถูกรายงานว่าเป็นเรื่องล็อก
      console.log(`  [x] ${e.message}`);
      return 1;
    }
    try {
      return await deviceCommands[command]();
    } finally {
      release();
    }
  }

  console.log(
    `ไม่รู้จักคำสั่ง "${command}" — ใช้ได้: status | test-source | test-supabase | test-destination | test-primary | role | sync-now | sync-range | import-users-now | sync-inventory-now`,
  );
  return 1;
}

const code = await main();

// ตั้ง exitCode แทนการเรียก process.exit() ทันที
// supabase-js/undici ยังถือ handle ค้างอยู่หลัง await เสร็จ การสั่ง exit กลางคันทำให้ libuv
// ยิง assertion (UV_HANDLE_CLOSING) แล้ว exit code กลายเป็นค่าติดลบ ซึ่ง .bat จะอ่านว่าล้มเหลว
// ทั้งที่คำสั่งสำเร็จ — ปล่อยให้ Node จบเองหลัง event loop ว่างจึงถูกต้องกว่า
process.exitCode = code;

// กันกรณี handle บางตัวไม่ยอมปล่อย: บังคับจบหลัง 3 วินาที โดยคง exit code เดิมไว้
const guard = setTimeout(() => process.exit(code), 3000);
guard.unref();
