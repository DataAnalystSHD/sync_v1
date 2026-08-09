import { json, errorResponse } from "./_lib/http.js";
import { getConfig } from "./_lib/config.js";

export default async function handler(req, res){
  try{
    const cfg = getConfig();
    // ไม่ส่ง adminEmails ออกไปแล้ว — เส้นนี้ไม่ต้องล็อกอินก็เรียกได้
    // จึงเท่ากับประกาศรายชื่อแอดมินของบริษัทให้ใครก็อ่านได้
    //
    // ตอนนี้ใครเป็นแอดมินให้ถามที่ /api/auth/sso/me ซึ่งตอบเฉพาะเรื่องของคนที่ถาม
    // และคำตอบมาจากระบบกลาง ไม่ใช่รายชื่อที่ตั้งไว้ใน env
    json(res, 200, {
      historySheetId: cfg.historySheetId,
      allowedDomain:  cfg.allowedDomain,
      maxRowsPerSync: cfg.maxRowsPerSync,
    });
  }catch(e){
    errorResponse(res, e);
  }
}
