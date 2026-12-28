// CherryAI 多账号本地看板 —— Magpie 插件自带的回环本地服务（Bun 运行）。
// 只做两件事：短信登录 CherryAI、代理账号中心只读接口；不注册供应商、不转发模型对话。

import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const CLOUD = "https://cloud.cherryai.com.cn";
const ACCOUNTS = "https://accounts.cherryai.com.cn";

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

async function initOAuth() {
  const r1 = await httpFetch(CLOUD + "/account/login");
  if (!r1.location) throw new ApiError(502, "no_oauth_redirect");
  const r2 = await httpFetch(r1.location);
  if (!r2.location || !r2.location.includes("authRequest=")) throw new ApiError(502, "no_auth_request");
  const ar = new URL(r2.location).searchParams.get("authRequest");
  if (!ar) throw new ApiError(502, "auth_request_empty");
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
  }
  return { status, json };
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
    return { status, json: json || { error: "verify_failed" } };
  }

  const cb = await followCallback(json.redirect_url);
  let session = extractCookie(cb.cookies, "__Host-cherry_cloud_web_session");
  let csrf = extractCookie(cb.cookies, "__Host-cherry_cloud_web_csrf");
  if (!session) return { status: 502, json: { error: "session_not_issued", detail: `callback status ${cb.status}` } };

  const data = await fetchAccountData(session, csrf || "");
  const me = (data.me || {}).data || {};
  const account = me.account || {};
  if (!account.id) return { status: 502, json: { error: "account_not_found", detail: me } };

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

export async function startServer({ configDir, port = 3478, host = "127.0.0.1" } = {}) {
  const dir = join(configDir, "cherry-dashboard");
  mkdirSync(dir, { recursive: true });
  storeFile = join(dir, "accounts.json");
  loadStore();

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

  const json = (status, obj) =>
    new Response(JSON.stringify(obj), {
      status,
      headers: { "Content-Type": "application/json; charset=utf-8" }
    });

  async function listen(port) {
    return Bun.serve({
      hostname: host,
      port,
      async fetch(req) {
        const url = new URL(req.url);
        const pathname = decodeURIComponent(url.pathname);

        try {
          // 静态面板
          if (req.method === "GET") {
            const panel = servePanel(pathname);
            if (panel) return panel;
          }

          if (!allowOrigin(req)) return json(403, { error: "origin_forbidden" });

          if (pathname === "/api/ping" && req.method === "GET") {
            return json(200, { ok: true, port });
          }

          if (pathname === "/api/config" && req.method === "GET") {
          const { status, json: j } = await apiConfig();
          return json(status, j);
        }

        if (pathname === "/api/accounts" && req.method === "GET") {
          const r = apiListAccounts();
          return json(r.status, r.json);
        }

        if (pathname === "/api/login/start" && req.method === "POST") {
          const body = await req.json().catch(() => ({}));
          const { status, json: j } = await apiLoginStart(body);
          return json(status, j);
        }

        if (pathname === "/api/login/complete" && req.method === "POST") {
          const body = await req.json().catch(() => ({}));
          const { status, json: j } = await apiLoginComplete(body);
          return json(status, j);
        }

        let m = /^\/api\/accounts\/([^/]+)\/refresh$/.exec(pathname);
        if (m && (req.method === "GET" || req.method === "POST")) {
          const { status, json: j } = await apiRefresh(m[1]);
          return json(status, j);
        }

        m = /^\/api\/accounts\/([^/]+)$/.exec(pathname);
        if (m && req.method === "DELETE") {
          const { status, json: j } = apiRemove(m[1]);
          return json(status, j);
        }

        return json(404, { error: "not_found" });
      } catch (e) {
        if (e instanceof ApiError) return json(e.status, { error: e.code, detail: e.detail });
        console.error("[cherry-dashboard]", e);
        return json(500, { error: "internal", detail: String(e && e.message || e) });
      }
    }
  });
}

  // 指定端口被占用时，向后顺延找一个空闲端口（桌面 + 手机上常同时跑两个 magpie 宿主）。
  let server = null;
  let actualPort = port;
  for (let p = port; p < port + 10; p++) {
    try {
      server = await listen(p);
      actualPort = p;
      break;
    } catch (e) {
      if (p === port + 9) throw e;
    }
  }

  console.log(`[cherry-dashboard] 看板本地服务已监听 http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${actualPort}`);
  return server;
}
