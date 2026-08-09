// พาผู้ใช้ไปล็อกอินที่ระบบกลาง
//
// ตั้งใจใช้ "เปลี่ยนหน้าทั้งหน้า" ไม่ใช่ popup แบบ Google OAuth ที่มีอยู่เดิม
// เพราะถ้าผู้ใช้ล็อกอินระบบกลางค้างไว้อยู่แล้ว จะเด้งกลับมาทันทีโดยไม่เห็นอะไรเลย
// (นี่คือหัวใจของ SSO — ล็อกอินครั้งเดียวใช้ได้ทุกเว็บ) ซึ่ง popup จะกะพริบน่ารำคาญ

import { errorResponse, originFromReq } from "../../_lib/http.js";
import { authorizeUrl, newState, stateCookie } from "../../_lib/sso.js";

export default async function handler(req, res) {
  try {
    const origin = originFromReq(req);
    const state = newState();
    const secure = origin.startsWith("https://");

    res.statusCode = 302;
    res.setHeader("set-cookie", stateCookie(state, { secure }));
    res.setHeader("location", authorizeUrl({ origin, state }));
    res.end();
  } catch (e) {
    errorResponse(res, e);
  }
}
