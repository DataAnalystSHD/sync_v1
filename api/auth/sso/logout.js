// ออกจากระบบเฉพาะเครื่องมือนี้
//
// ไม่ได้ออกจากระบบกลางด้วย — กดเข้าใหม่แล้วจะเข้าได้ทันทีโดยไม่ต้องกรอกอะไร
// ถ้าอยากออกทุกเว็บพร้อมกัน ต้องไปกดออกที่ระบบกลาง

import { json, methodNotAllowed } from "../../_lib/http.js";
import { clearCookie } from "../../_lib/sso.js";

export default async function handler(req, res) {
  if (req.method !== "POST") return methodNotAllowed(res);
  res.setHeader("set-cookie", clearCookie());
  json(res, 200, { ok: true });
}
