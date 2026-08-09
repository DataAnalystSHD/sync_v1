// หน้าเว็บถามว่า "ตอนนี้ฉันเป็นใคร และทำอะไรได้บ้าง"
//
// เส้นนี้ทำหน้าที่ "ออกที่เดียวหลุดทุกเว็บ" ด้วย — หน้าเว็บเรียกซ้ำเป็นระยะ
// แล้วเราถามระบบกลางต่อว่าเซสชันยังใช้ได้ไหม ถ้าแอดมินเตะออกไปแล้วก็ล้าง cookie ทิ้ง
//
// เอาการถามระบบกลางมาไว้ที่เส้นนี้เส้นเดียว ไม่ใส่ในทุก endpoint
// เพราะทุก endpoint จะกลายเป็นต้องรอระบบกลางตอบก่อนเสมอ ซึ่งช้าและเปราะ

import { json, methodNotAllowed, errorResponse } from "../../_lib/http.js";
import { readSession, stillActiveAtCentral, clearCookie, isAdmin } from "../../_lib/sso.js";

export default async function handler(req, res) {
  if (req.method !== "GET") return methodNotAllowed(res);
  try {
    const sess = readSession(req);
    if (!sess) return json(res, 200, { ok: true, authed: false });

    if (!(await stillActiveAtCentral(sess))) {
      res.setHeader("set-cookie", clearCookie());
      return json(res, 200, { ok: true, authed: false, reason: "เซสชันถูกยกเลิกที่ระบบกลาง" });
    }

    return json(res, 200, {
      ok: true,
      authed: true,
      email: sess.email,
      name: sess.name,
      level: sess.level,
      capabilities: sess.caps,
      isAdmin: isAdmin(sess),
    });
  } catch (e) {
    errorResponse(res, e);
  }
}
