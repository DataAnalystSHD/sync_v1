import { json, methodNotAllowed, errorResponse } from "./_lib/http.js";
import { getConfig, mustEnv } from "./_lib/config.js";
import { encryptText } from "./_lib/crypto.js";
import { refreshAccessToken } from "./_lib/google/oauth.js";
import { parseGoogleSheetId, parseLarkBase, parseLarkSheetUrl } from "./_lib/urls.js";
import { requireSso, isAdmin as ssoIsAdmin, atLeast } from "./_lib/sso.js";
import {
  readAllPairs, appendPair, setActive, setPairInterval, setSyncMode, deletePairRow, updatePairFields, findPairByRowId,
} from "./_services/pairs-store.js";

// Identify the caller, and get a storage token.
//
// ตัวตนมาจากเซสชันของระบบกลาง ไม่ใช่ถอดจาก refresh token ของ Google อีกต่อไป
// ส่วน refresh token ยังจำเป็น แต่เหลือหน้าที่เดียวคือเข้าถึง Google Sheets
//
// การแยกแบบนี้ปิดช่องเดิมไปด้วย: เมื่อก่อนใครได้ refresh token ของคนอื่นไป
// (ซึ่งเก็บอยู่ใน localStorage) จะกลายเป็นคนนั้นทันที ได้ทั้งตัวตนและสิทธิ์แอดมิน
// ตอนนี้ได้ไปก็ได้แค่สิทธิ์เข้า Sheets ของบัญชีนั้น ไม่ได้ตัวตนในเครื่องมือนี้
//
// Storage (the pairs sheet) is read/written with the OWNER token so any signed-in
// user works regardless of their own access to that sheet; the caller's verified
// email is what scopes them to their own rows. Admins see/act on everyone's.
async function identify({ body, sess }){
  const callerRefresh = body.refreshToken || body.refresh_token || "";
  if(!callerRefresh) throw new Error("Missing refreshToken");
  const callerAccess = await refreshAccessToken(callerRefresh);
  const callerEmail  = sess.email;
  const isAdmin      = ssoIsAdmin(sess);
  const ownerRefresh = process.env.SYNC_OWNER_REFRESH_TOKEN;
  const storeAccess = ownerRefresh ? await refreshAccessToken(ownerRefresh) : callerAccess;
  return { callerRefresh, callerEmail, isAdmin, storeAccess };
}

const ownsPair = (pair, email) => String(pair?.user || "").trim().toLowerCase() === email;

// What each side of the form holds, per direction.
//   top    = sheetUrl input
//   bottom = larkUrl input
const FIELD_KINDS = {
  "lark-to-sheet":            { top: "google",    bottom: "larkBase"  },
  "sheet-to-lark":            { top: "google",    bottom: "larkBase"  },
  "larksheet-to-larkbase":    { top: "larkSheet", bottom: "larkBase"  },
  "larkbase-to-larksheet":    { top: "larkSheet", bottom: "larkBase"  },
  "larksheet-to-googlesheet": { top: "larkSheet", bottom: "google"    },
  "googlesheet-to-larksheet": { top: "google",    bottom: "larkSheet" },
};

function toPos(v){
  const n = parseInt(v, 10);
  return Number.isFinite(n) && n >= 1 ? n : null;
}

// Any positive interval is allowed now (custom minutes), clamped to a sane
// range: 1 minute .. 7 days. Invalid → 60.
function normInterval(v){
  const n = toPos(v);
  if(!n) return 60;
  return Math.min(Math.max(n, 1), 525600);   // 1 minute .. 1 year
}

function validateSide(kind, url, label){
  if(kind === "google"){
    if(!parseGoogleSheetId(url)) throw new Error(`Invalid Google Sheet URL (${label})`);
  } else if(kind === "larkSheet"){
    if(!parseLarkSheetUrl(url).token) throw new Error(`Invalid Lark Sheet URL (${label}) — need /wiki/... or /sheets/...`);
  } else if(kind === "larkBase"){
    const { baseId, tableId } = parseLarkBase(url);
    if(!baseId || !tableId) throw new Error(`Invalid Lark Base URL (${label}) — need /base/<baseId>?table=<tableId>`);
  }
}

// Best-effort legacy id columns. The sync runner re-parses every URL itself,
// so these are only stored for reference / back-compat.
function extractIds({ direction, sheetUrl, larkUrl }){
  const kinds = FIELD_KINDS[direction];
  const out = { sheetId: "", baseId: "", tableId: "" };
  const googleUrl = kinds.top === "google" ? sheetUrl : (kinds.bottom === "google" ? larkUrl : "");
  if(googleUrl) out.sheetId = parseGoogleSheetId(googleUrl);
  const baseUrl = kinds.top === "larkBase" ? sheetUrl : (kinds.bottom === "larkBase" ? larkUrl : "");
  if(baseUrl){
    const { baseId, tableId } = parseLarkBase(baseUrl);
    out.baseId = baseId; out.tableId = tableId;
  }
  return out;
}

// Strip the encrypted token before sending pairs to the browser.
function publicPair(p){
  return {
    rowId:       p.rowId,
    createdAt:   p.createdAt,
    sheetUrl:    p.sheetUrl,
    larkUrl:     p.larkUrl,
    direction:   p.direction,
    user:        p.user,
    active:      p.active,
    lastSyncAt:  p.lastSyncAt,
    intervalMin: p.intervalMin,
    rowFrom:     p.rowFrom,
    rowTo:       p.rowTo,
    syncMode:    p.syncMode,
    columns:     Array.isArray(p.columns) ? p.columns : [],
    filters:     Array.isArray(p.filters) ? p.filters : [],
    noHeader:    !!p.noHeader,
  };
}

async function handlePost({ req, res, cfg, secret, sess }){
  const body = req.body || {};

  // POST ทำสองอย่าง: ไม่ส่ง URL มา = ขอดูรายการ · ส่งมา = สร้างรายการใหม่
  // ตัดสินตั้งแต่ก่อนทำอะไร เพราะ identify() ข้างล่างยิงไป Google
  // ถ้าเช็คทีหลัง คนไม่มีสิทธิ์จะทำให้เราไปกวน Google ฟรี ๆ และได้ error คนละเรื่องกับปัญหาจริง
  const creating = !!(body.sheetUrl && body.larkUrl);
  if(creating && !atLeast(sess.level, "edit")){
    return json(res, 403, {
      ok: false,
      error: `สร้างรายการใหม่ต้องมีสิทธิ์ระดับ "edit" ขึ้นไป — ตอนนี้คุณมีระดับ "${sess.level}"`,
    });
  }

  const { callerRefresh, callerEmail, isAdmin, storeAccess } = await identify({ body, sess });

  // No URLs → list saved pairs. A normal user sees only their own; admin sees all.
  if(!creating){
    let pairs = await readAllPairs({ accessToken: storeAccess, cfg });
    if(!isAdmin) pairs = pairs.filter(p => ownsPair(p, callerEmail));
    json(res, 200, { ok: true, pairs: pairs.map(publicPair) });
    return;
  }

  const sheetUrl  = String(body.sheetUrl);
  const larkUrl   = String(body.larkUrl);
  const direction = FIELD_KINDS[body.direction] ? body.direction : "lark-to-sheet";

  const kinds = FIELD_KINDS[direction];
  validateSide(kinds.top,    sheetUrl, "source");
  validateSide(kinds.bottom, larkUrl,  "destination");

  const { sheetId, baseId, tableId } = extractIds({ direction, sheetUrl, larkUrl });

  const intervalMin = normInterval(body.intervalMin);

  // Selected columns (empty/absent = all). Stored as header names.
  const columns = Array.isArray(body.columns) ? body.columns.map(String) : [];
  // Value filters (empty/absent = all rows).
  const filters = Array.isArray(body.filters) ? body.filters : [];

  await appendPair({
    accessToken: storeAccess,
    cfg,
    pair: {
      sheetUrl, sheetId,
      larkUrl, baseId, tableId,
      direction,
      userEmail: callerEmail,   // verified owner — used for per-user scoping
      refreshEnc: encryptText(callerRefresh, secret),
      intervalMin,
      rowFrom:  toPos(body.rowFrom),
      rowTo:    toPos(body.rowTo),
      syncMode: body.syncMode === "append" ? "append" : "replace",
      columns,
      filters,
      noHeader: body.noHeader === true,
    },
  });

  json(res, 200, { ok: true, saved: true, direction, intervalMin });
}

async function handlePut({ req, res, cfg, sess }){
  const body = req.body || {};
  const rowId = parseInt(body.rowId, 10);
  if(!rowId) throw new Error("Missing rowId");

  const { callerEmail, isAdmin, storeAccess } = await identify({ body, sess });
  const accessToken = storeAccess;

  // A user may only edit their own pair (admin may edit anyone's).
  const target = await findPairByRowId({ accessToken, cfg, rowId });
  if(!target) return json(res, 404, { ok: false, error: "ไม่พบรายการนี้" });
  if(!isAdmin && !ownsPair(target, callerEmail)) return json(res, 403, { ok: false, error: "ไม่มีสิทธิ์แก้ไขรายการนี้" });

  // Full edit from the Sync form (both URLs present) → rewrite the whole config.
  if(body.sheetUrl && body.larkUrl){
    const sheetUrl  = String(body.sheetUrl);
    const larkUrl   = String(body.larkUrl);
    const direction = FIELD_KINDS[body.direction] ? body.direction : "lark-to-sheet";
    const kinds = FIELD_KINDS[direction];
    validateSide(kinds.top,    sheetUrl, "source");
    validateSide(kinds.bottom, larkUrl,  "destination");
    const { sheetId, baseId, tableId } = extractIds({ direction, sheetUrl, larkUrl });
    const intervalMin = normInterval(body.intervalMin);
    await updatePairFields({
      accessToken, cfg, rowId,
      fields: {
        sheetUrl, sheetId, larkUrl, baseId, tableId, direction,
        syncMode: body.syncMode, intervalMin,
        columns: Array.isArray(body.columns) ? body.columns.map(String) : [],
        filters: Array.isArray(body.filters) ? body.filters : [],
        noHeader: body.noHeader === true,
      },
    });
    return json(res, 200, { ok: true, updated: true });
  }

  if(body.intervalMin != null){
    await setPairInterval({ accessToken, cfg, rowId, intervalMin: normInterval(body.intervalMin) });
  }
  if(body.active != null){
    await setActive({ accessToken, cfg, rowId, active: body.active !== false });
  }
  if(body.syncMode != null){
    await setSyncMode({ accessToken, cfg, rowId, syncMode: body.syncMode === "append" ? "append" : "replace" });
  }
  json(res, 200, { ok: true, updated: true });
}

async function handleDelete({ req, res, cfg, sess }){
  const body = req.body || {};
  const rowId = parseInt(body.rowId, 10);
  if(!rowId) throw new Error("Missing rowId");

  const { callerEmail, isAdmin, storeAccess } = await identify({ body, sess });

  const target = await findPairByRowId({ accessToken: storeAccess, cfg, rowId });
  if(!target) return json(res, 404, { ok: false, error: "ไม่พบรายการนี้" });
  if(!isAdmin && !ownsPair(target, callerEmail)) return json(res, 403, { ok: false, error: "ไม่มีสิทธิ์ลบรายการนี้" });

  await deletePairRow({ accessToken: storeAccess, cfg, rowId });
  json(res, 200, { ok: true, deleted: true });
}

export default async function handler(req, res){
  try{
    const cfg = getConfig();
    const secret = mustEnv("SYNC_SECRET");

    // POST ทำสองอย่าง: ไม่ส่ง URL มา = ขอดูรายการ · ส่งมา = สร้างรายการใหม่
    // จึงกันที่ระดับ view ก่อน แล้วยกระดับเป็น edit เฉพาะตอนสร้างจริง (ในตัว handlePost)
    const need = req.method === "POST" ? "view" : "edit";
    const sess = requireSso(req, res, need);
    if(!sess) return;

    if(req.method === "POST")   return await handlePost({ req, res, cfg, secret, sess });
    if(req.method === "PUT")    return await handlePut({ req, res, cfg, sess });
    if(req.method === "DELETE") return await handleDelete({ req, res, cfg, sess });
    methodNotAllowed(res);
  }catch(e){
    errorResponse(res, e);
  }
}
