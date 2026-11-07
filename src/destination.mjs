// เลือกปลายทางของรายการสแกนตาม [destination] type แล้วผูก client ของปลายทางนั้นไว้ให้เรียบร้อย
// ส่วนที่เหลือของระบบเรียก pushRows(client, rows) รูปเดียวกัน จึงไม่ต้องรู้ว่าส่งไปไหน
import { createHrApiClient, fetchApiTime, pushRows as pushToHrApi } from "./hrApi.mjs";
import { createClient as createSupabaseClient, pushRows as pushToSupabase } from "./supabase.mjs";

export function isHrApi(config) {
  return config.destination.type === "api";
}

// คิวนำเข้าพนักงานกับ inventory ยังอยู่บน Supabase แม้จะส่งสแกนเข้า API แล้ว
export function needsSupabase(config) {
  return !isHrApi(config) || config.employeeImport.enabled || config.deviceInventory.enabled;
}

export function createDestination(config, { logger } = {}) {
  const { type } = config.destination;
  if (type === "supabase") {
    const client = createSupabaseClient(config.supabase);
    return { pushRows: pushToSupabase, client, supabase: client };
  }
  if (type === "api") {
    return {
      pushRows: pushToHrApi,
      client: createHrApiClient({ ...config.hrApi, version: config.version, logger }),
      supabase: needsSupabase(config) ? createSupabaseClient(config.supabase) : null,
    };
  }
  // พิมพ์ผิดต้องดังตั้งแต่เริ่ม ถ้าถอยไป Supabase เงียบ ๆ คนตั้งค่าจะเข้าใจว่าสลับแล้ว
  throw new Error(`[destination] type = "${type}" ไม่รู้จัก — ใช้ได้เฉพาะ supabase หรือ api`);
}

export function describeDestination(config) {
  return isHrApi(config) ? `API ภายนอก ${config.hrApi.url || "(ยังไม่ได้ตั้งค่า)"}` : "Supabase";
}

// ตัวเลือกของ createDeviceClockSync — โหมด api อ่านเวลาอ้างอิงจากปลายทางเดียวกับที่ส่งสแกน
export function clockOptions(config, destination) {
  return isHrApi(config) ? { fetchTime: () => fetchApiTime(destination.client) } : {};
}
