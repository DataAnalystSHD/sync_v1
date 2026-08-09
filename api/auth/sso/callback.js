// ระบบกลางเด้งกลับมาที่นี่พร้อม ?code=...&state=...

import { originFromReq } from "../../_lib/http.js";
import {
  exchangeCode, sessionCookie, stateMatches, clearStateCookie,
} from "../../_lib/sso.js";

function page(res, status, cookies, body) {
  res.statusCode = status;
  res.setHeader("set-cookie", cookies);
  res.setHeader("content-type", "text/html; charset=utf-8");
  res.end(`<!doctype html><html lang="th"><head><meta charset="utf-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>เข้าสู่ระบบ</title>
<style>
  body{font-family:system-ui,-apple-system,"Segoe UI",sans-serif;background:#f6f7fb;color:#1a1a2e;
       display:grid;place-items:center;min-height:100vh;margin:0;padding:1.5rem}
  .box{background:#fff;border:1px solid #e3e3ef;border-radius:12px;padding:1.75rem 2rem;max-width:30rem}
  h1{font-size:1.15rem;margin:0 0 .6rem}
  p{margin:.45rem 0;line-height:1.6;color:#55556b}
  a{color:#5b4ee0}
</style></head><body><div class="box">${body}</div></body></html>`);
}

export default async function handler(req, res) {
  const origin = originFromReq(req);
  const secure = origin.startsWith("https://");
  const dropState = clearStateCookie();

  // state ต้องเป็นใบที่เราออกเอง — กันคนหลอกให้เบราว์เซอร์ผู้ใช้ยิงคำขอที่เขาไม่ได้ตั้งใจ
  if (!stateMatches(req, req.query?.state)) {
    return page(res, 400, dropState,
      `<h1>คำขอไม่ถูกต้อง</h1>
       <p>อาจเป็นเพราะทิ้งหน้านี้ไว้นานเกินไป หรือไม่ได้เริ่มจากหน้านี้</p>
       <p><a href="/api/auth/sso/start">ลองเข้าสู่ระบบใหม่</a></p>`);
  }

  const code = req.query?.code;
  if (!code) {
    return page(res, 400, dropState,
      `<h1>ไม่พบรหัสจากระบบกลาง</h1><p><a href="/api/auth/sso/start">ลองใหม่</a></p>`);
  }

  try {
    const user = await exchangeCode(code);
    res.statusCode = 302;
    res.setHeader("set-cookie", [dropState, sessionCookie(user, { secure })]);
    res.setHeader("location", "/");
    res.end();
  } catch (e) {
    // "ยังไม่มีสิทธิ์" กับ "ต่อไม่ติด" คนละปัญหาและคนละทางแก้
    //
    // ระบบกลางจะปล่อยให้คนที่ยังไม่มีสิทธิ์ผ่าน /sso/authorize มาได้ตามปกติ
    // แล้วค่อยปฏิเสธตอนแลก code — คนกลุ่มนี้คือพนักงานจริงที่แค่ยังไม่ได้ขอสิทธิ์
    // ถ้าตอบแค่ "ไม่สำเร็จ" เขาจะไม่รู้ว่าต้องทำอะไรต่อ แล้วไปทักแอดมิน
    if (e.code === "no_access") {
      const central = (process.env.CENTRAL_URL || "https://central-login-jqgw.onrender.com").replace(/\/+$/, "");
      return page(res, 403, dropState,
        `<h1>คุณยังไม่มีสิทธิ์ใช้เครื่องมือนี้</h1>
         <p>เข้าสู่ระบบผ่านแล้ว แต่ยังไม่ได้รับสิทธิ์เข้าใช้ Sync Hub</p>
         <p><a href="${central}/dashboard/me">กดขอสิทธิ์ที่หน้า "ของฉัน" ในระบบกลาง</a></p>`);
    }
    return page(res, 403, dropState,
      `<h1>เข้าสู่ระบบไม่สำเร็จ</h1>
       <p>${String(e.message).replace(/</g, "&lt;")}</p>
       <p><a href="/api/auth/sso/start">ลองใหม่</a></p>`);
  }
}
