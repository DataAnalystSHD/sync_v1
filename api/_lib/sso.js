// เชื่อมกับ Central Login (ระบบกลาง) — ดู CONNECT.md ในโปรเจกต์ระบบกลาง
//
// แบ่งหน้าที่กับ Google OAuth ที่มีอยู่เดิมให้ชัด อย่าสับสนสองอันนี้:
//
//   ระบบกลาง  → "คนนี้เป็นใคร และมีสิทธิ์ทำอะไรในเครื่องมือนี้"
//   Google    → "ขอสิทธิ์เข้า Google Sheets แทนคนนี้"  (scope spreadsheets)
//
// ระบบกลางแทน Google OAuth ไม่ได้ เพราะมันไม่ได้ออก token ให้เข้า Sheets
// และ Google OAuth ก็แทนระบบกลางไม่ได้ เพราะมันบอกได้แค่ว่าใครอยู่โดเมนไหน
// ไม่ได้บอกว่าคนนั้นควรใช้เครื่องมือนี้ได้หรือเปล่า

import crypto from "crypto";
import { mustEnv } from "./config.js";
import { signState, verifyState } from "./crypto.js";
import { json } from "./http.js";

export const SESSION_COOKIE = "sync_sso";
const SESSION_MAX_AGE = 60 * 60 * 8; // 8 ชั่วโมง — เท่ากับเซสชันฝั่งระบบกลาง

/** บันไดระดับสิทธิ์ของระบบกลาง — เรียงจากน้อยไปมาก */
const LADDER = ["none", "view", "edit", "manage"];

/** ระดับที่มีอยู่ ถึงขั้นที่ต้องการไหม */
export function atLeast(level, need) {
  const a = LADDER.indexOf(level || "none");
  const b = LADDER.indexOf(need);
  return a >= 0 && b >= 0 && a >= b;
}

export function centralUrl() {
  return (process.env.CENTRAL_URL || "https://central-login-jqgw.onrender.com").replace(/\/+$/, "");
}

export function callbackUrl(origin) {
  return process.env.SSO_REDIRECT_URI || `${origin}/api/auth/sso/callback`;
}

/** URL ที่พาผู้ใช้ไปล็อกอินที่ระบบกลาง */
export function authorizeUrl({ origin, state }) {
  const u = new URL(`${centralUrl()}/api/v1/sso/authorize`);
  u.searchParams.set("client_id", mustEnv("SSO_CLIENT_ID"));
  u.searchParams.set("redirect_uri", callbackUrl(origin));
  u.searchParams.set("state", state);
  return u.toString();
}

/**
 * แลก code เป็นตัวตน — เซิร์ฟเวอร์ถึงเซิร์ฟเวอร์เท่านั้น เพราะต้องส่ง client_secret
 *
 * โยน Error ที่มี .code = "no_access" ถ้าระบบกลางบอกว่าคนนี้ไม่มีสิทธิ์ใช้แอปนี้
 * (แยกออกมาเพราะเป็นคนละปัญหากับ "ต่อไม่ติด" — คนกลุ่มนี้แค่ยังไม่ได้ขอสิทธิ์)
 */
export async function exchangeCode(code) {
  const r = await fetch(`${centralUrl()}/api/v1/sso/verify`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      code,
      client_id: mustEnv("SSO_CLIENT_ID"),
      client_secret: mustEnv("SSO_CLIENT_SECRET"),
    }),
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) {
    const e = new Error(data.error || `verify ตอบ ${r.status}`);
    if (data.error === "no access to this app") e.code = "no_access";
    throw e;
  }
  return data;
}

/**
 * ถามระบบกลางว่าเซสชันของคนนี้ยังใช้ได้ไหม (แอดมินอาจเตะออกไปแล้ว)
 *
 * ระบบกลางล่มหรือตอบไม่ได้ → คืน true ไม่ใช่ false
 * ถ้าคืน false ตอนระบบกลางสะดุด คนทั้งบริษัทจะหลุดพร้อมกัน ซึ่งแย่กว่า
 * การที่คนถูกเตะออกยังใช้ได้อีกครู่หนึ่ง
 */
export async function stillActiveAtCentral(sess) {
  try {
    const r = await fetch(`${centralUrl()}/api/v1/sso/session`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: mustEnv("SSO_CLIENT_ID"),
        client_secret: mustEnv("SSO_CLIENT_SECRET"),
        sub: sess.sub,
        iat: sess.iat,
      }),
    });
    if (!r.ok) return true;
    const { active } = await r.json();
    return active !== false;
  } catch {
    return true;
  }
}

// ── เซสชันฝั่งเรา ──────────────────────────────────────────
//
// เก็บเป็น cookie ที่เซ็นด้วย SYNC_SECRET ไม่ใช่เก็บในหน่วยความจำ
// เพราะบน Vercel แต่ละคำขออาจตกไปคนละ instance — ของในหน่วยความจำหายได้ตลอด

/** สิ่งที่เราเก็บจากคำตอบของระบบกลาง — เอาเท่าที่ใช้ ไม่ต้องยัดทั้งก้อน */
function shrink(user) {
  return {
    sub: String(user.sub),
    email: String(user.email || "").toLowerCase(),
    name: user.name || "",
    level: user.app?.base_level || "none",
    caps: user.app?.capabilities || [],
    iat: user.iat,
    exp: Math.floor(Date.now() / 1000) + SESSION_MAX_AGE,
  };
}

export function sessionCookie(user, { secure = true } = {}) {
  const value = signState(shrink(user), mustEnv("SYNC_SECRET"));
  return [
    `${SESSION_COOKIE}=${value}`,
    "HttpOnly",                     // JS ในหน้าเว็บอ่านไม่ได้ — ต่างจาก refresh_token เดิมที่อยู่ localStorage
    "Path=/",
    "SameSite=Lax",                 // ยอมให้ redirect กลับจากระบบกลางพา cookie มาด้วยได้
    `Max-Age=${SESSION_MAX_AGE}`,
    secure ? "Secure" : "",
  ].filter(Boolean).join("; ");
}

export function clearCookie() {
  return `${SESSION_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
}

function cookieFrom(req, name) {
  const raw = req.headers?.cookie || "";
  for (const part of raw.split(";")) {
    const i = part.indexOf("=");
    if (i < 0) continue;
    if (part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}

/** อ่านเซสชันจาก cookie — คืน null ถ้าไม่มี ลายเซ็นไม่ผ่าน หรือหมดอายุ */
export function readSession(req) {
  const raw = cookieFrom(req, SESSION_COOKIE);
  if (!raw) return null;
  const s = verifyState(raw, mustEnv("SYNC_SECRET"));
  if (!s || !s.sub) return null;
  if (!s.exp || s.exp < Math.floor(Date.now() / 1000)) return null;
  return s;
}

// ── state กัน CSRF ตอนล็อกอิน ────────────────────────────
//
// ใช้ cookie แทนหน่วยความจำ ด้วยเหตุผลเดียวกับเซสชัน — คำขอที่ออกไป
// กับคำขอที่กลับมาอาจไม่ได้ตกที่ instance เดียวกันบน Vercel

const STATE_COOKIE = "sync_sso_state";

export function newState() {
  return crypto.randomBytes(16).toString("hex");
}

export function stateCookie(state, { secure = true } = {}) {
  return [
    `${STATE_COOKIE}=${signState({ s: state }, mustEnv("SYNC_SECRET"))}`,
    "HttpOnly", "Path=/", "SameSite=Lax", "Max-Age=600",
    secure ? "Secure" : "",
  ].filter(Boolean).join("; ");
}

/** เทียบ state ที่กลับมากับใบที่เราออกไป — ใช้ได้ครั้งเดียว (ผู้เรียกต้องลบ cookie ทิ้ง) */
export function stateMatches(req, returned) {
  if (!returned) return false;
  const c = verifyState(cookieFrom(req, STATE_COOKIE), mustEnv("SYNC_SECRET"));
  if (!c?.s) return false;
  const a = Buffer.from(String(c.s));
  const b = Buffer.from(String(returned));
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function clearStateCookie() {
  return `${STATE_COOKIE}=; HttpOnly; Path=/; SameSite=Lax; Max-Age=0`;
}

// ── ด่านหน้า endpoint ────────────────────────────────────

/**
 * ด่านมาตรฐานของทุก endpoint ที่คนกดใช้ผ่านหน้าเว็บ
 *
 * คืนเซสชันถ้าผ่าน · คืน null พร้อมตอบ 401/403 ไปแล้วถ้าไม่ผ่าน
 * ผู้เรียกต้อง `if (!sess) return;` ทันที
 *
 *     const sess = requireSso(req, res, "edit");
 *     if (!sess) return;
 *
 * ไม่ใช้กับเส้นที่ cron เรียก — พวกนั้นยืนยันตัวด้วย CRON_SECRET คนละทาง
 */
export function requireSso(req, res, need = "view") {
  const sess = readSession(req);
  if (!sess) {
    json(res, 401, { ok: false, error: "ยังไม่ได้เข้าสู่ระบบ", login: "/api/auth/sso/start" });
    return null;
  }
  if (!atLeast(sess.level, need)) {
    json(res, 403, {
      ok: false,
      error: `ต้องมีสิทธิ์ระดับ "${need}" ขึ้นไป — ตอนนี้คุณมีระดับ "${sess.level}"`,
      request: `${centralUrl()}/dashboard/me`,
    });
    return null;
  }
  return sess;
}

/** แอดมินของเครื่องมือนี้ = คนที่ระบบกลางให้ระดับ manage (เลิกใช้รายชื่อใน env) */
export function isAdmin(sess) {
  return atLeast(sess?.level, "manage");
}
