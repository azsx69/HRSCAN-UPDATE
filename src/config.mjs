// อ่าน config.ini (ค่าตั้งต่อสาขา) + .env (ความลับ) — รูปแบบเดียวกับที่ใช้ในระบบ HR
// อ่าน .env เองแทนที่จะพึ่ง --env-file เพราะ NSSM เรียก node.exe ตรง ๆ ส่งแฟล็กเพิ่มไม่ได้สะดวก
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

// API รับได้ไม่เกินเท่านี้ต่อคำขอ — สาขาที่ตั้ง batch_size สูงกว่าต้องไม่ถูกปฏิเสธทุกรอบ
const HR_API_MAX_BATCH = 500;

function parseIni(content) {
  const data = {};
  let section = "";
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith(";") || line.startsWith("#")) continue;
    const sectionMatch = line.match(/^\[(.+)]$/);
    if (sectionMatch) {
      section = sectionMatch[1].trim();
      data[section] ??= {};
      continue;
    }
    const i = line.indexOf("=");
    if (i === -1 || !section) continue;
    data[section][line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return data;
}

function parseEnv(content) {
  const data = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const i = line.indexOf("=");
    if (i === -1) continue;
    // ตัดที่ = ตัวแรกเท่านั้น — service key มี = อยู่ข้างในได้
    data[line.slice(0, i).trim()] = line.slice(i + 1).trim();
  }
  return data;
}

function readIfExists(file, parse) {
  return existsSync(file) ? parse(readFileSync(file, "utf8")) : {};
}

function readVersion(root) {
  const file = path.join(root, "VERSION");
  return (existsSync(file) && readFileSync(file, "utf8").trim()) || "unknown";
}

export function loadConfig(root = process.cwd()) {
  const ini = readIfExists(path.join(root, "config.ini"), parseIni);
  const env = readIfExists(path.join(root, ".env"), parseEnv);

  const cfg = (section, key, fallback = "") => ini[section]?.[key] ?? fallback;
  const num = (section, key, fallback) => Number(cfg(section, key, "")) || fallback;
  const branchCode = cfg("branch", "code", "Store 1");
  const isStore2 = branchCode.trim().toLowerCase() === "store 2";
  const destinationType = cfg("destination", "type", "supabase").toLowerCase();
  const batchSize = num("sync", "batch_size", 500);

  return {
    root,
    version: readVersion(root),
    branch: {
      code: branchCode,
      machineCode: cfg("branch", "machine_code", ""),
    },
    // แหล่งข้อมูลสแกน: "device" = ต่อเครื่อง ZKTeco ตรง, "biotime" = อ่านจากฐานของ ZKBioTime ในเครื่อง
    // ไม่ระบุ = device เพื่อให้สาขาที่ติดตั้งไปแล้วทำงานต่อได้โดยไม่ต้องแก้ config.ini
    // Store 2 ใช้ MB40-VL โดยตรงเสมอ; config เก่าที่เคยตั้ง biotime จะถูก override เฉพาะสาขานี้
    source: {
      type: isStore2 ? "device" : cfg("source", "type", "device").toLowerCase(),
    },
    device: {
      // Store 2 ติดตั้ง Jaybon02 ที่ IP นี้; override config เก่าที่มาจาก template ของ Store 1
      ip: isStore2 ? "192.168.1.69" : cfg("device", "ip", "192.168.88.175"),
      port: num("device", "port", 4370),
      timeoutMs: isStore2 ? 120000 : num("device", "timeout_ms", 10000),
      udpLocalPort: num("device", "udp_local_port", 4000),
      attendancePacketSize: isStore2 ? 49 : undefined,
    },
    biotime: {
      psqlPath: cfg("biotime", "psql_path", "C:\\ZKBioTime\\pgsql\\bin\\psql.exe"),
      host: cfg("biotime", "host", "127.0.0.1"),
      port: num("biotime", "port", 7496),
      database: cfg("biotime", "database", "biotime"),
      user: cfg("biotime", "user", "postgres"),
      timeoutMs: num("biotime", "timeout_ms", 30000),
      // ปกติ ZKBioTime ตั้งให้ต่อจากในเครื่องได้โดยไม่ต้องใช้รหัสผ่าน — ใส่เฉพาะเครื่องที่ตั้งไว้ต่างไป
      password: env.BIOTIME_PASSWORD ?? "",
    },
    sync: {
      intervalMinutes: num("sync", "interval_minutes", 5),
      startDate: cfg("sync", "start_date", ""),
      batchSize: destinationType === "api" ? Math.min(batchSize, HR_API_MAX_BATCH) : batchSize,
    },
    // ปลายทางรายการสแกน: "supabase" = ขึ้น Supabase แล้วระบบ HR ดึงลงเอง, "api" = ส่งเข้า API ลงฐาน HR ตรง
    // ไม่ระบุ = supabase เพื่อให้สาขาที่อัปเดตโปรแกรมแล้วยังไม่สลับ ทำงานเหมือนเดิม
    destination: {
      type: destinationType,
    },
    employeeImport: {
      // ปิดไว้จนกว่าจะติดตั้ง SQL migration ใน Supabase แล้วจึงเปิดเป็นรายสาขา (Store 1-5)
      enabled: cfg("employee_import", "enabled", "false").toLowerCase() === "true",
      batchSize: num("employee_import", "batch_size", 10),
      workerId: cfg("employee_import", "worker_id", cfg("branch", "machine_code", branchCode)),
    },
    deviceInventory: {
      // ปิดจนกว่าจะติดตั้ง migration; รองรับเฉพาะสาขาที่ต่อเครื่องโดยตรง
      enabled: cfg("device_inventory", "enabled", "false").toLowerCase() === "true",
      intervalMinutes: num("device_inventory", "interval_minutes", 60),
    },
    // สาขาที่มีเครื่องสแกนตัวเดียวแต่ลงโปรแกรมไว้สองเครื่อง — ไม่ระบุ = เครื่องเดียว ทำงานเหมือนเดิม
    standby: {
      role: cfg("standby", "role", "single").toLowerCase(),
      primaryHost: cfg("standby", "primary_host", ""),
    },
    log: {
      keepDays: num("log", "keep_days", 30),
    },
    supabase: {
      url: env.SUPABASE_URL ?? "",
      serviceKey: env.SUPABASE_SERVICE_KEY ?? "",
    },
    hrApi: {
      url: env.HR_API_URL ?? "",
      key: env.HR_API_KEY ?? "",
    },
  };
}
