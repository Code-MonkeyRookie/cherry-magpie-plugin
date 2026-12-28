// CherryAI 多账号本地看板 —— Magpie 插件自带的回环本地服务（Bun 运行）。
// 只做两件事：短信登录 CherryAI、代理账号中心只读接口；不注册供应商、不转发模型对话。

import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";
import { randomBytes } from "node:crypto";

const CLOUD = "https://cloud.cherryai.com.cn";
const ACCOUNTS = "https://accounts.cherryai.com.cn";
// 账号登录走 Zitadel OAuth：云端 /account/login 只是跳转到这个授权端点的壳，
// 入口偶尔会 503，直接按同一套参数请求授权端点更稳。
const AUTH = "https://auth.cherryai.com.cn";
const OAUTH_CLIENT_ID = "389112560328118286";
const OAUTH_REDIRECT_URI = "https://cloud.cherryai.com.cn/account/callback";

// 错误码 -> 面向用户的中文提示
const ERROR_TEXT = {
  no_oauth_redirect: "获取登录授权失败：授权服务未返回跳转地址，请稍后重试",
  no_auth_request: "获取登录授权失败：授权服务未返回 authRequest",
  auth_request_empty: "获取登录授权失败：authRequest 为空",
  session_not_issued: "登录回调未下发会话，请重试",
  account_not_found: "未能读取账号信息，请重试",
  not_found: "账号不存在或已删除",
  invalid_phone: "手机号格式不正确",
  attempt_expired: "验证码会话已过期，请重新获取验证码",
  missing_attempt_or_code: "请先获取验证码并填写",
  cookie_empty: "请先粘贴 Cookie 或会话值",
  cookie_invalid: "Cookie 无效：未读到 CherryAI 账号信息",
  cookie_expired: "Cookie 已失效，请重新登录 cloud.cherryai.com.cn 后复制新的 Cookie"
};

const PANEL_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "panel");

// 进行中的短信登录：attempt_id -> { auth_request, phone, expires_at }
const pending = new Map();

// 已保存账号：[{ id, phone_masked, display_name, session, csrf, added_at, snapshot }]
let store = { accounts: [] };
let storeFile = null;

// ---------- 存储 ----------

function loadStore() {
  if (existsSync(storeFile)) {
    try {
      store = JSON.parse(readFileSync(storeFile, "utf-8"));
      if (!Array.isArray(store.accounts)) store.accounts = [];
    } catch {
      store = { accounts: [] };
    }
  }
}

function saveStore() {
  writeFileSync(storeFile, JSON.stringify(store, null, 2), "utf-8");
  try { chmodSync(storeFile, 0o600); } catch {}
}

function publicRecord(rec) {
  const { session, csrf, ...rest } = rec;
  return rest;
}

// ---------- HTTP 转发 ----------

class ApiError extends Error {
  constructor(status, code, detail) {
    super(code);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

async function httpFetch(url, { method = "GET", body, headers = {}, redirect = "manual" } = {}) {
  const h = {
    "Accept": "application/json",
    "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36"
  };
  if (body !== undefined) h["Content-Type"] = "application/json";
  Object.assign(h, headers);

  const resp = await fetch(url, {
    method,
    headers: h,
    redirect,
    credentials: "omit",
    body: body === undefined ? undefined : JSON.stringify(body)
  });

  const setCookies = typeof resp.headers.getSetCookie === "function" ? resp.headers.getSetCookie() : [];
  const text = await resp.text();
  let json = null;
  try { json = JSON.parse(text); } catch {}
  return {
    status: resp.status,
    location: resp.headers.get("Location"),
    setCookies,
    json,
    text
  };
}

function extractCookie(cookieList, name) {
  for (const ck of cookieList) {
    const m = /^\s*([^=;]+)=([^;]*)/.exec(ck);
    if (m && m[1].trim() === name) return m[2].trim();
  }
  return null;
}

// ---------- 登录流程 ----------

async function fetchAuthRequestFrom(url, base) {
  let cur = url;
  for (let hop = 0; hop < 4 && cur; hop++) {
    const r = await httpFetch(cur, { redirect: "manual" });
    if (!r.location) return null;
    let next;
    try { next = new URL(r.location, base); } catch { return null; }
    const ar = next.searchParams.get("authRequest");
    if (ar) return ar;
    cur = next.toString();
  }
  return null;
}

async function initOAuth() {
  // 首选：直连授权端点，302 → accounts.cherryai.com.cn/login?authRequest=V2_...
  const nonce = randomBytes(18).toString("base64url");
  const authorize = `${AUTH}/oauth/v2/authorize?client_id=${OAUTH_CLIENT_ID}`
    + `&nonce=${nonce}&redirect_uri=${encodeURIComponent(OAUTH_REDIRECT_URI)}`
    + `&response_type=code&scope=openid`;
  try {
    const ar = await fetchAuthRequestFrom(authorize, AUTH);
    if (ar) return ar;
  } catch { /* 落到旧链路再试一次 */ }

  // 兜底：旧版云端 /account/login 302 链（云端入口偶尔 503）
  const ar = await fetchAuthRequestFrom(CLOUD + "/account/login", CLOUD);
  if (!ar) throw new ApiError(502, "no_oauth_redirect");
  return ar;
}

async function accountsProxy(path, body, method = "POST") {
  const r = await httpFetch(ACCOUNTS + path, {
    method,
    body,
    headers: { Origin: ACCOUNTS, Referer: ACCOUNTS + "/login" }
  });
  return { status: r.status, json: r.json };
}

async function cloudGet(path, session, csrf) {
  const r = await httpFetch(CLOUD + path, {
    headers: { Cookie: `__Host-cherry_cloud_web_session=${session}; __Host-cherry_cloud_web_csrf=${csrf || ""}` }
  });
  return { status: r.status, data: r.json };
}

async function fetchAccountData(session, csrf) {
  const data = {};
  for (const [key, path] of [
    ["me", "/api/v1/web-account/me"],
    ["plans", "/api/v1/web-account/plans"],
    ["subscriptions", "/api/v1/web-account/billing/cn-subscriptions"],
    ["closure", "/api/v1/web-account/closure"],
    ["usage", "/api/v1/web-account/usage"]
  ]) {
    data[key] = await cloudGet(path, session, csrf);
  }
  return data;
}

async function followCallback(url) {
  let cur = url;
  const cookies = [];
  let status = 0;
  for (let hop = 0; hop < 6 && cur; hop++) {
    const r = await httpFetch(cur, { redirect: "manual" });
    status = r.status;
    cookies.push(...r.setCookies);
    cur = r.location;
  }
  return { status, cookies };
}

// ---------- 业务接口 ----------

// 上游（accounts 域）出错时是 { error: { code, message } }；统一摊平成 { error, message }
function normalizeUpstreamError(json, fallback = "request_failed") {
  const e = json && json.error;
  if (e && typeof e === "object") {
    return { ...json, error: e.code || fallback, message: e.message || e.code || "" };
  }
  if (typeof e === "string") return json;
  return { ...(json || {}), error: fallback };
}

async function apiConfig() {
  return accountsProxy("/api/v1/browser-login/config", undefined, "GET");
}

async function apiLoginStart(body) {
  const phone = String(body.phone || "").trim();
  const agreements = Boolean(body.agreements_accepted);
  const captcha = body.captcha || null;
  if (!/^1[3-9]\d{9}$/.test(phone)) return { status: 400, json: { error: "invalid_phone" } };

  let authRequest = null;
  for (const v of pending.values()) {
    if (v.phone === phone) { authRequest = v.auth_request; break; }
  }
  if (!authRequest) authRequest = await initOAuth();

  const payload = { auth_request: authRequest, phone, agreements_accepted: agreements };
  if (captcha) payload.captcha = captcha;

  const { status, json } = await accountsProxy("/api/v1/browser-login/phone/start", payload);
  if (status === 200 && json && json.attempt_id) {
    pending.set(json.attempt_id, {
      auth_request: authRequest,
      phone,
      expires_at: json.expires_at
    });
    return { status, json };
  }
  return { status: status === 200 ? 502 : status, json: normalizeUpstreamError(json, "send_failed") };
}

function upsertAccount(session, csrf, data) {
  const me = (data.me || {}).data || {};
  const account = me.account || {};
  if (!account.id) return null;

  const record = {
    id: account.id,
    phone_masked: account.phone_masked || account.display_name || "",
    display_name: account.display_name || "",
    session,
    csrf: csrf || "",
    added_at: new Date().toISOString().slice(0, 19).replace("T", " "),
    snapshot: data
  };

  store.accounts = store.accounts.filter((a) => a.id !== record.id);
  store.accounts.push(record);
  saveStore();
  return record;
}

// 解析用户粘贴的 Cookie：支持整行 Cookie 请求头、单条 __Host-...=...，或只粘贴 session 的 value
function parseCookieInput(raw) {
  let text = String(raw || "").trim();
  text = text.replace(/^cookie\s*:\s*/i, "").replace(/[\r\n]+/g, ";");
  let session = "";
  let csrf = "";
  if (!text) return { session, csrf };
  for (const part of text.split(";")) {
    const p = part.trim();
    if (!p) continue;
    const i = p.indexOf("=");
    if (i < 0) continue;
    const k = p.slice(0, i).trim();
    const v = p.slice(i + 1).trim().replace(/^["']|["']$/g, "");
    if (k === "__Host-cherry_cloud_web_session") session = v;
    else if (k === "__Host-cherry_cloud_web_csrf") csrf = v;
  }
  if (!session && !text.includes("=")) session = text; // 仅粘贴了 session 值
  return { session, csrf };
}

async function apiLoginWithCookie(body) {
  const { session, csrf } = parseCookieInput(body && body.cookie);
  if (!session) return { status: 400, json: { error: "cookie_empty", message: ERROR_TEXT.cookie_empty } };

  const me = await cloudGet("/api/v1/web-account/me", session, csrf);
  if (me.status === 401 || me.status === 403) {
    return { status: 401, json: { error: "cookie_expired", message: ERROR_TEXT.cookie_expired } };
  }
  const account = ((me.data || {}).account) || {};
  if (me.status !== 200 || !account.id) {
    return {
      status: 400,
      json: { error: "cookie_invalid", message: ERROR_TEXT.cookie_invalid + (me.status ? `（HTTP ${me.status}）` : "") }
    };
  }

  const data = await fetchAccountData(session, csrf);
  const record = upsertAccount(session, csrf, data);
  if (!record) return { status: 502, json: { error: "account_not_found", message: ERROR_TEXT.account_not_found } };
  return { status: 200, json: { ok: true, account: publicRecord(record) } };
}

async function apiLoginComplete(body) {
  const attemptId = String(body.attempt_id || "").trim();
  const code = String(body.code || "").trim();
  if (!attemptId || !code) return { status: 400, json: { error: "missing_attempt_or_code" } };

  const pend = pending.get(attemptId);
  if (!pend) return { status: 400, json: { error: "attempt_expired" } };
  pending.delete(attemptId);

  const { status, json } = await accountsProxy("/api/v1/browser-login/phone/complete", { attempt_id: attemptId, code });
  if (status !== 200 || !json || !json.redirect_url) {
    return { status: status === 200 ? 502 : status, json: normalizeUpstreamError(json, "verify_failed") };
  }

  const cb = await followCallback(json.redirect_url);
  let session = extractCookie(cb.cookies, "__Host-cherry_cloud_web_session");
  let csrf = extractCookie(cb.cookies, "__Host-cherry_cloud_web_csrf");
  if (!session) return { status: 502, json: { error: "session_not_issued", detail: `callback status ${cb.status}` } };

  const data = await fetchAccountData(session, csrf || "");
  const record = upsertAccount(session, csrf || "", data);
  if (!record) return { status: 502, json: { error: "account_not_found", detail: (data.me || {}).data } };

  return { status: 200, json: { ok: true, account: publicRecord(record) } };
}

function apiListAccounts() {
  return { status: 200, json: { accounts: store.accounts.map(publicRecord) } };
}

async function apiRefresh(accountId) {
  const rec = store.accounts.find((a) => a.id === accountId);
  if (!rec) return { status: 404, json: { error: "not_found" } };
  rec.snapshot = await fetchAccountData(rec.session, rec.csrf);
  saveStore();
  return { status: 200, json: publicRecord(rec) };
}

function apiRemove(accountId) {
  const before = store.accounts.length;
  store.accounts = store.accounts.filter((a) => a.id !== accountId);
  if (store.accounts.length < before) {
    saveStore();
    return { status: 200, json: { ok: true } };
  }
  return { status: 404, json: { error: "not_found" } };
}

// ---------- 本地静态面板 ----------

const PANEL_FILES = {
  "/": "index.html",
  "/index.html": "index.html",
  "/app.js": "app.js",
  "/style.css": "style.css"
};

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8"
};

function servePanel(pathname) {
  const name = PANEL_FILES[pathname];
  if (!name) return null;
  const fp = join(PANEL_DIR, basename(name));
  if (!existsSync(fp)) return null;
  const ext = "." + name.split(".").pop();
  return new Response(readFileSync(fp), {
    headers: { "Content-Type": MIME[ext] || "application/octet-stream" }
  });
}

// ---------- 服务启动 ----------

// 探测指定端口上是否已经有本插件的另一个实例在跑（同一台机器上先后起过两个宿主时）。
async function probeExisting(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/ping`, { signal: AbortSignal.timeout(800) });
    const j = await r.json();
    return r.ok && j && j.ok === true;
  } catch {
    return false;
  }
}

export async function startServer({ configDir, port = 3478, host = "127.0.0.1" } = {}) {
  const dir = join(configDir, "cherry-dashboard");
  mkdirSync(dir, { recursive: true });
  storeFile = join(dir, "accounts.json");
  loadStore();

  // 已经有本插件实例在这个端口上服务：直接复用，不再起第二个监听。
  // 带路页在沙箱里只能盲跳固定端口（CSP 禁 fetch，探测不了），所以本服务
  // 必须一直绑在声明的那个端口上，不能顺延到别的端口。
  if (await probeExisting(port)) {
    console.log(`[cherry-dashboard] 复用已有实例 http://127.0.0.1:${port}`);
    return { port, stop: async () => {}, reuse: true };
  }

  // 允许的自身来源：回环两种写法，以及按实际 Host 头访问的本机地址（绑局域网时）。
  const ownHosts = new Set([
    `127.0.0.1:${port}`,
    `localhost:${port}`,
    `[::1]:${port}`
  ]);

  const allowOrigin = (req) => {
    const o = req.headers.get("Origin");
    if (o == null || o === "null") return true; // 沙箱 frame 发出的不透明 Origin
    try {
      const u = new URL(o);
      return ownHosts.has(u.host) || u.hostname === "127.0.0.1" || u.hostname === "localhost";
    } catch {
      return false;
    }
  };

  const corsHeaders = (req) => {
    const o = req.headers.get("Origin");
    const h = {
      "Vary": "Origin",
      "Access-Control-Allow-Methods": "GET,POST,DELETE,OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type",
    };
    if (o && allowOrigin(req)) h["Access-Control-Allow-Origin"] = o;
    return h;
  };

  const json = (status, obj, req) =>
    new Response(JSON.stringify(obj), {
      status,
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...(req ? corsHeaders(req) : {})
      }
    });

  async function listen() {
    return Bun.serve({
      hostname: host,
      port,
      async fetch(req) {
        const url = new URL(req.url);
        const pathname = decodeURIComponent(url.pathname);

        try {
          if (req.method === "OPTIONS") {
            return new Response(null, { status: 204, headers: corsHeaders(req) });
          }

          // 静态面板
          if (req.method === "GET") {
            const panel = servePanel(pathname);
            if (panel) return panel;
          }

          if (!allowOrigin(req)) return json(403, { error: "origin_forbidden" }, req);

          if (pathname === "/api/ping" && req.method === "GET") {
            return json(200, { ok: true, port }, req);
          }

          if (pathname === "/api/config" && req.method === "GET") {
            const { status, json: j } = await apiConfig();
            return json(status, j, req);
          }

          if (pathname === "/api/accounts" && req.method === "GET") {
            const r = apiListAccounts();
            return json(r.status, r.json, req);
          }

          if (pathname === "/api/login/start" && req.method === "POST") {
            const body = await req.json().catch(() => ({}));
            const { status, json: j } = await apiLoginStart(body);
            return json(status, j, req);
          }

          if (pathname === "/api/login/cookie" && req.method === "POST") {
            const body = await req.json().catch(() => ({}));
            const { status, json: j } = await apiLoginWithCookie(body);
            return json(status, j, req);
          }

          if (pathname === "/api/login/complete" && req.method === "POST") {
            const body = await req.json().catch(() => ({}));
            const { status, json: j } = await apiLoginComplete(body);
            return json(status, j, req);
          }

          let m = /^\/api\/accounts\/([^/]+)\/refresh$/.exec(pathname);
          if (m && (req.method === "GET" || req.method === "POST")) {
            const { status, json: j } = await apiRefresh(m[1]);
            return json(status, j, req);
          }

          m = /^\/api\/accounts\/([^/]+)$/.exec(pathname);
          if (m && req.method === "DELETE") {
            const { status, json: j } = apiRemove(m[1]);
            return json(status, j, req);
          }

          return json(404, { error: "not_found" }, req);
        } catch (e) {
          if (e instanceof ApiError) {
            return json(e.status, { error: e.code, message: ERROR_TEXT[e.code] || e.code, detail: e.detail }, req);
          }
          console.error("[cherry-dashboard]", e);
          return json(500, { error: "internal", message: String(e && e.message || e) }, req);
        }
      }
    });
  }

  // 端口固定：带路页在沙箱里只能盲跳声明端口，不能顺延。被上一次宿主短暂占着时，
  // 等它松手（最多 6 秒），抢不到就报错，而不是换一个页面连不上的新端口。
  let server = null;
  let lastErr = null;
  for (let i = 0; i < 12; i++) {
    try {
      server = await listen();
      break;
    } catch (e) {
      lastErr = e;
      if (e?.code !== "EADDRINUSE") throw e;
      await new Promise((r) => setTimeout(r, 500));
    }
  }
  if (!server) throw lastErr || new Error(`端口 ${port} 绑定失败`);

  console.log(`[cherry-dashboard] 看板本地服务已监听 http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`);
  return server;
}
