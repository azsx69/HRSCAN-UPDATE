// ส่งรายการสแกนเข้า API ภายนอก แล้ว API บันทึกลงฐานของระบบ HR ให้
// pushRows รับ/คืนรูปเดียวกับ supabase.mjs เพื่อให้ runSync ไม่ต้องรู้ว่าส่งไปปลายทางไหน
import { canonicalBranch } from "./employeeImport.mjs";

const SCANS_PATH = "/v1/hr-scan/scans";
const PING_PATH = "/v1/hr-scan/ping";
const HEALTH_PATH = "/v1/health";
const DEFAULT_DELAYS = [1000, 4000, 9000];
const REQUEST_TIMEOUT_MS = 30_000;
const TIME_TIMEOUT_MS = 10_000;
// API นับโควตาเป็นหน้าต่างรายนาที — ไม่บอก Retry-After ก็ต้องรอให้พ้นหน้าต่างนั้น
const DEFAULT_RETRY_AFTER_MS = 60_000;
const MAX_RETRY_AFTER_MS = 65_000;
const MAX_REJECTED_IN_LOG = 5;

const defaultSleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

export function createHrApiClient({ url, key, version = "", logger, fetch = globalThis.fetch }) {
  if (!url || !key) {
    throw new Error("ยังไม่ได้ตั้งค่า API — ใส่ HR_API_URL และ HR_API_KEY ใน .env ก่อน");
  }
  return { url: String(url).replace(/\/+$/, ""), key, version, logger, fetch };
}

// Cloudflare ปฏิเสธคำขอที่ไม่มี User-Agent ตั้งแต่ก่อนถึง service
function userAgent(client) {
  return `hrscan-update/${client.version}`;
}

function retryAfterMs(res) {
  const seconds = Number(res.headers.get("retry-after"));
  if (!Number.isFinite(seconds) || seconds <= 0) return DEFAULT_RETRY_AFTER_MS;
  return Math.min(seconds * 1000, MAX_RETRY_AFTER_MS);
}

function apiError(res, payload) {
  const code = payload?.error?.code;
  const message = payload?.error?.message ?? "รูปแบบคำตอบไม่ถูกต้อง";
  const error = new Error(`API ตอบ ${res.status}${code ? ` (${code})` : ""}: ${message}`);
  // 4xx คือคำขอหรือคีย์ผิด ลองซ้ำกี่ครั้งก็ได้ผลเดิม ส่วน 429 ต้องรอแล้วลองใหม่
  if (res.status === 429) error.retryAfterMs = retryAfterMs(res);
  else error.fatal = res.status >= 400 && res.status < 500;
  return error;
}

async function requestJson(client, path, { method = "GET", body } = {}) {
  let res;
  try {
    res = await client.fetch(`${client.url}${path}`, {
      method,
      headers: {
        "Content-Type": "application/json",
        "User-Agent": userAgent(client),
        "X-API-Key": client.key,
        "X-Client-Version": client.version,
      },
      body,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    throw new Error(`ต่อ API ไม่ได้: ${e.message}`);
  }
  const payload = await res.json().catch(() => null);
  if (res.ok && payload?.ok === true && payload.data) return payload.data;
  throw apiError(res, payload);
}

// สาขาจริงมาจากคีย์ ค่า branch ส่งไปให้ API จับเครื่องที่ตั้ง config ผิด
// ไม่ส่งชื่อพนักงาน เพราะระบบ HR ไม่ได้ใช้ชื่อจากตารางนี้
function toRequestBody(rows) {
  return {
    branch: canonicalBranch(rows[0].branch),
    machine_code: rows[0].source_machine ?? "",
    rows: rows.map(({ employee_code, scan_date, scan_time }) => ({ employee_code, scan_date, scan_time })),
  };
}

function logRejected(client, rows, rejected) {
  const sample = rejected
    .slice(0, MAX_REJECTED_IN_LOG)
    .map(({ index, reason }) => `${rows[index]?.employee_code} ${rows[index]?.scan_date} ${rows[index]?.scan_time} ${reason}`)
    .join(", ");
  client.logger?.err(
    `API ปฏิเสธ ${rejected.length} แถว (${sample}) — ข้อมูลยังอยู่ในเครื่องสแกน แก้แล้วส่งซ้ำด้วยการดึงย้อนหลัง`,
  );
}

function confirmSaved(client, data, rows) {
  // 2xx ที่ตัวเลขไม่ตรงต้องไม่ถูกนับว่าสำเร็จ ไม่งั้น cursor จะขยับข้ามแถวที่ไม่ได้บันทึก
  if (data.received !== rows.length) {
    throw new Error(`API รับไป ${data.received} แถว จากที่ส่ง ${rows.length} แถว`);
  }
  const rejected = data.rejected ?? [];
  if (rejected.length > 0) logRejected(client, rows, rejected);
  return { pushed: rows.length, inserted: data.inserted, duplicates: data.duplicates, rejected: rejected.length };
}

export async function pushRows(client, rows, { delays = DEFAULT_DELAYS, sleep = defaultSleep } = {}) {
  if (rows.length === 0) return { pushed: 0, inserted: 0, duplicates: 0, rejected: 0 };

  const body = JSON.stringify(toRequestBody(rows));
  let lastError;
  let wait = 0;
  for (let attempt = 0; attempt < delays.length; attempt++) {
    if (attempt > 0) await sleep(wait);
    wait = delays[attempt];
    try {
      return confirmSaved(client, await requestJson(client, SCANS_PATH, { method: "POST", body }), rows);
    } catch (e) {
      if (e.fatal) throw e;
      lastError = e;
      wait = e.retryAfterMs ?? wait;
    }
  }
  // ล้มครบทุกครั้งแล้วต้อง throw เพื่อให้ runSync ไม่ขยับ cursor
  throw lastError;
}

export async function pingApi(client) {
  const data = await requestJson(client, PING_PATH);
  return { branch: data.branch, serverNow: data.server_now, lastScan: data.last_scan };
}

// ต้องการแค่ Date header จึงใช้ HEAD และไม่สนใจ HTTP status (เส้นนี้ตอบ 405 กับ HEAD)
export async function fetchApiTime(client) {
  try {
    const res = await client.fetch(`${client.url}${HEALTH_PATH}`, {
      method: "HEAD",
      headers: { "User-Agent": userAgent(client) },
      signal: AbortSignal.timeout(TIME_TIMEOUT_MS),
    });
    const header = res.headers.get("date");
    const date = header ? new Date(header) : null;
    return date && !Number.isNaN(date.getTime()) ? date : null;
  } catch {
    return null;
  }
}
