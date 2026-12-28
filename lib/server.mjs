// CherryAI 多账号本地看板 —— Magpie 插件自带的回环本地服务（Bun 运行）。
// 只做两件事：用浏览器 Cookie 添加 CherryAI 账号、代理账号中心只读接口；不注册供应商、不转发模型对话。

import { mkdirSync, readFileSync, writeFileSync, existsSync, chmodSync } from "node:fs";
import { join, dirname, basename } from "node:path";
import { fileURLToPath } from "node:url";

const CLOUD = "https://cloud.cherryai.com.cn";

// 错误码 -> 面向用户的中文提示
const ERROR_TEXT = {
  account_not_found: "未能读取账号信息，请重试",
  not_found: "账号不存在或已删除",
  cookie_empty: "请先粘贴 Cookie 或会话值",
  cookie_invalid: "Cookie 无效：未读到 CherryAI 账号信息",
  cookie_expired: "Cookie 已失效，请重新登录 cloud.cherryai.com.cn 后复制新的 Cookie"
};

const PANEL_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "panel");

// 已保存账号：[{ id, phone_masked, display_name, session, csrf, added_at, snapshot }]
let store = { accounts: [] };
let storeFile = null;
const THEME_MODES = new Set(["system", "light", "dark"]);
let prefs = { theme: "system" };
let prefsFile = null;

// ---------- 节假日表（自动更新 + 本地缓存 + 失败回退） ----------

const HOLIDAY_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const HOLIDAY_RETRY_MS = 30 * 60 * 1000;
const HOLIDAY_TIMEOUT_MS = 4000;
const HOLIDAY_SOURCES = [
  {
    name: "isworkday",
    url: "https://cdn.jsdelivr.net/gh/PentaTea/isworkday@main/data/cn.json",
    parse: parseIsworkdayData
  },
  {
    name: "lanceliao",
    url: "https://www.shuyz.com/githubfiles/china-holiday-calender/master/holidayAPI.json",
    parse: parseLanceliaoHolidayData
  }
];
let holidaysFile = null;
let holidayState = { dates: [], source: "builtin", updated_at: null, fetched_at: 0, version: null, range: null };
let holidayFetchPromise = null;
let holidayLastFailureAt = 0;

function isIsoDate(value) {
  return typeof value === "string"
    && /^\d{4}-\d{2}-\d{2}$/.test(value)
    && !Number.isNaN(Date.parse(`${value}T00:00:00Z`));
}

function maxHolidayYear(dates) {
  let max = 0;
  for (const d of dates) max = Math.max(max, Number(d.slice(0, 4)));
  return max;
}

function expandDateRange(start, end) {
  const out = [];
  const s = Date.parse(`${start}T00:00:00Z`);
  const e = Date.parse(`${(end || start)}T00:00:00Z`);
  if (!Number.isFinite(s) || !Number.isFinite(e) || e < s) return out;
  for (let t = s, i = 0; t <= e && i < 40; t += 86400000, i++) {
    out.push(new Date(t).toISOString().slice(0, 10));
  }
  return out;
}

function parseIsworkdayData(data) {
  const holidays = data && data.holidays;
  if (!holidays || typeof holidays !== "object" || Array.isArray(holidays)) return null;
  const dates = Object.keys(holidays).filter(isIsoDate).sort();
  if (dates.length < 10) return null;
  return {
    dates,
    source: "isworkday",
    version: data.version || null,
    range: Array.isArray(data.range) ? data.range : null
  };
}

function parseLanceliaoHolidayData(data) {
  const years = data && data.Years;
  if (!years || typeof years !== "object") return null;
  const set = new Set();
  for (const list of Object.values(years)) {
    if (!Array.isArray(list)) continue;
    for (const item of list) {
      if (!item) continue;
      const start = item.StartDate;
      const end = item.EndDate || start;
      if (!isIsoDate(start) || !isIsoDate(end)) continue;
      for (const d of expandDateRange(start, end)) set.add(d);
    }
  }
  const dates = [...set].sort();
  if (dates.length < 10) return null;
  return { dates, source: "lanceliao", version: data.Generated || null, range: null };
}

function loadHolidayCache() {
  if (!holidaysFile || !existsSync(holidaysFile)) return;
  try {
    const cache = JSON.parse(readFileSync(holidaysFile, "utf-8"));
    const dates = Array.isArray(cache.dates) ? [...new Set(cache.dates.filter(isIsoDate))].sort() : [];
    if (!dates.length) return;
    holidayState = {
      dates,
      source: typeof cache.source === "string" && cache.source ? cache.source : "cache",
      updated_at: typeof cache.updated_at === "string" ? cache.updated_at : null,
      fetched_at: Number(cache.fetched_at) || 0,
      version: cache.version || null,
      range: Array.isArray(cache.range) ? cache.range : null
    };
  } catch {}
}

function saveHolidayCache() {
  if (!holidaysFile) return;
  writeFileSync(holidaysFile, JSON.stringify(holidayState, null, 2), "utf-8");
  try { chmodSync(holidaysFile, 0o600); } catch {}
}

function beijingYear(now = Date.now()) {
  try {
    return Number(new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric" }).format(new Date(now)));
  } catch {
    return new Date(now).getFullYear();
  }
}

function holidayNeedsRefresh(now = Date.now()) {
  if (!holidayState.dates.length || !holidayState.fetched_at) return true;
  const age = now - holidayState.fetched_at;
  if (age >= HOLIDAY_TTL_MS) return true;
  // 当前表只覆盖到今年或更早时，每天检查一次，等新一年安排公布后自动补上。
  if (maxHolidayYear(holidayState.dates) <= beijingYear(now) && age >= 24 * 60 * 60 * 1000) return true;
  return false;
}

async function fetchJsonWithTimeout(url, timeoutMs) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      headers: { "Accept": "application/json", "User-Agent": "cherry-dashboard/Magpie" },
      redirect: "follow",
      signal: ctrl.signal
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return await res.json();
  } finally {
    clearTimeout(timer);
  }
}

function applyHolidayData(parsed) {
  const now = Date.now();
  // 与本地已有数据取并集，避免远端旧数据覆盖掉更新过的表。
  const merged = [...new Set([...holidayState.dates, ...parsed.dates])].sort();
  holidayState = {
    dates: merged,
    source: parsed.source,
    version: parsed.version || null,
    range: parsed.range || holidayState.range || null,
    updated_at: new Date(now).toISOString(),
    fetched_at: now
  };
  saveHolidayCache();
}

function refreshHolidaysIfNeeded() {
  const now = Date.now();
  if (!holidayNeedsRefresh(now)) return Promise.resolve(holidayState);
  if (holidayFetchPromise) return holidayFetchPromise;
  if (now - holidayLastFailureAt < HOLIDAY_RETRY_MS) return Promise.resolve(holidayState);
  holidayFetchPromise = (async () => {
    try {
      for (const src of HOLIDAY_SOURCES) {
        try {
          const raw = await fetchJsonWithTimeout(src.url, HOLIDAY_TIMEOUT_MS);
          const parsed = src.parse(raw);
          if (!parsed) throw new Error("返回内容格式不符");
          applyHolidayData(parsed);
          holidayLastFailureAt = 0;
          console.log(`[cherry-dashboard] 节假日表已更新：${parsed.source}（${parsed.dates.length} 天）`);
          return holidayState;
        } catch (e) {
          console.warn(`[cherry-dashboard] 拉取节假日表失败（${src.name}）：${e && e.message || e}`);
        }
      }
      holidayLastFailureAt = Date.now();
      return holidayState;
    } finally {
      holidayFetchPromise = null;
    }
  })();
  return holidayFetchPromise;
}

function apiGetHolidays() {
  void refreshHolidaysIfNeeded();
  return {
    status: 200,
    json: {
      dates: holidayState.dates,
      source: holidayState.source,
      updated_at: holidayState.updated_at,
      version: holidayState.version,
      range: holidayState.range
    }
  };
}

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

function loadPrefs() {
  prefs = { theme: "system" };
  if (existsSync(prefsFile)) {
    try {
      const p = JSON.parse(readFileSync(prefsFile, "utf-8"));
      if (THEME_MODES.has(p.theme)) prefs.theme = p.theme;
    } catch {}
  }
}

function savePrefs() {
  writeFileSync(prefsFile, JSON.stringify(prefs, null, 2), "utf-8");
  try { chmodSync(prefsFile, 0o600); } catch {}
}

function apiGetPreferences() {
  return { status: 200, json: { theme: prefs.theme } };
}

function apiSetPreferences(body) {
  const theme = body && body.theme;
  if (!THEME_MODES.has(theme)) {
    return { status: 400, json: { error: "invalid_theme", message: "不支持的主题模式" } };
  }
  prefs.theme = theme;
  savePrefs();
  return { status: 200, json: { ok: true, theme } };
}

function publicRecord(rec) {
  const { session, csrf, ...rest } = rec;
  return rest;
}

// ---------- HTTP 转发 ----------

async function cloudGet(path, session, csrf) {
  const resp = await fetch(CLOUD + path, {
    headers: {
      "Accept": "application/json",
      "User-Agent": "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36",
      "Cookie": `__Host-cherry_cloud_web_session=${session}; __Host-cherry_cloud_web_csrf=${csrf || ""}`
    },
    redirect: "manual",
    credentials: "omit"
  });
  const text = await resp.text();
  let data = null;
  try { data = JSON.parse(text); } catch {}
  return { status: resp.status, data };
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

// ---------- 业务接口 ----------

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
    refreshed_at: new Date().toISOString(),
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

function apiListAccounts() {
  return { status: 200, json: { accounts: store.accounts.map(publicRecord) } };
}

async function apiRefresh(accountId) {
  const rec = store.accounts.find((a) => a.id === accountId);
  if (!rec) return { status: 404, json: { error: "not_found", message: ERROR_TEXT.not_found } };
  rec.snapshot = await fetchAccountData(rec.session, rec.csrf);
  rec.refreshed_at = new Date().toISOString();
  saveStore();
  void refreshHolidaysIfNeeded();
  return { status: 200, json: publicRecord(rec) };
}

function apiRemove(accountId) {
  const before = store.accounts.length;
  store.accounts = store.accounts.filter((a) => a.id !== accountId);
  if (store.accounts.length < before) {
    saveStore();
    return { status: 200, json: { ok: true } };
  }
  return { status: 404, json: { error: "not_found", message: ERROR_TEXT.not_found } };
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
  let body = readFileSync(fp);
  if (name === "index.html") {
    // 服务端把持久化的主题模式写进页面，沙箱 iframe 无 localStorage 也能在首屏直接套用，避免闪屏。
    body = body.toString("utf-8").replaceAll("__THEME_MODE__", prefs.theme);
  }
  return new Response(body, {
    headers: {
      "Content-Type": MIME[ext] || "application/octet-stream",
      ...(name === "index.html" ? { "Cache-Control": "no-store" } : {})
    }
  });
}

// ---------- 服务启动 ----------

export async function startServer({ configDir, port = 3478, host = "127.0.0.1" } = {}) {
  const dir = join(configDir, "cherry-dashboard");
  mkdirSync(dir, { recursive: true });
  storeFile = join(dir, "accounts.json");
  prefsFile = join(dir, "preferences.json");
  holidaysFile = join(dir, "holidays-cn.json");
  loadStore();
  loadPrefs();
  loadHolidayCache();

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

          if (!allowOrigin(req)) return json(403, { error: "origin_forbidden", message: "来源不被允许" }, req);

          if (pathname === "/api/ping" && req.method === "GET") {
            return json(200, { ok: true, port }, req);
          }

          if (pathname === "/api/preferences" && req.method === "GET") {
            const r = apiGetPreferences();
            return json(r.status, r.json, req);
          }

          if (pathname === "/api/holidays" && req.method === "GET") {
            const r = apiGetHolidays();
            return json(r.status, r.json, req);
          }

          if (pathname === "/api/preferences" && req.method === "POST") {
            const body = await req.json().catch(() => ({}));
            const { status, json: j } = apiSetPreferences(body);
            return json(status, j, req);
          }

          if (pathname === "/api/accounts" && req.method === "GET") {
            const r = apiListAccounts();
            return json(r.status, r.json, req);
          }

          if (pathname === "/api/login/cookie" && req.method === "POST") {
            const body = await req.json().catch(() => ({}));
            const { status, json: j } = await apiLoginWithCookie(body);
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

          return json(404, { error: "not_found", message: ERROR_TEXT.not_found }, req);
        } catch (e) {
          console.error("[cherry-dashboard]", e);
          return json(500, { error: "internal", message: String(e && e.message || e) }, req);
        }
      }
    });
  }

  // 端口固定：带路页在沙箱里只能盲跳声明端口，不能顺延。
  // 更新/刷新插件时新旧宿主会短暂重叠：旧宿主还没释放端口，新宿主就先启动。
  // 不能因为探测到端口已有响应就“复用”后放弃绑定——旧宿主随后退出，端口就没人监听了。
  // 这里始终由本实例自己绑定端口；遇到 EADDRINUSE 就等旧宿主退出后重试（最多 30 秒）。
  const RETRY_MS = 500;
  const MAX_WAIT_MS = 30000;
  let server = null;
  let lastErr = null;
  let waitedMs = 0;
  let waitingLogged = false;
  while (!server) {
    try {
      server = await listen();
    } catch (e) {
      lastErr = e;
      if (e?.code !== "EADDRINUSE") throw e;
      if (waitedMs >= MAX_WAIT_MS) break;
      if (!waitingLogged) {
        console.warn(`[cherry-dashboard] 端口 ${port} 正被旧实例占用，等待释放后重新绑定…`);
        waitingLogged = true;
      }
      await new Promise((r) => setTimeout(r, RETRY_MS));
      waitedMs += RETRY_MS;
    }
  }
  if (!server) throw lastErr || new Error(`端口 ${port} 绑定失败`);

  console.log(`[cherry-dashboard] 看板本地服务已监听 http://${host === "0.0.0.0" ? "127.0.0.1" : host}:${port}`);
  void refreshHolidaysIfNeeded();
  return server;
}