let accounts = [];
let toastTimer = null;

const $ = id => document.getElementById(id);
const fmt = iso => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const fmtDay = iso => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d)) return String(iso);
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())}`;
};
const fmtRefreshStamp = value => {
  if (!value) return "—";
  const d = value instanceof Date ? value : new Date(value);
  if (isNaN(d)) return "—";
  const p = n => String(n).padStart(2, "0");
  const now = new Date();
  const sameDay = d.getFullYear() === now.getFullYear()
    && d.getMonth() === now.getMonth()
    && d.getDate() === now.getDate();
  if (sameDay) return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
  return `${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

// ---------- 通用 ----------
function errMessage(j) {
  if (!j) return "";
  if (typeof j.message === "string" && j.message) return j.message;
  const e = j.error;
  if (typeof e === "string") return e.replace(/_/g, " ");
  if (e && typeof e === "object") return e.message || (e.code || "").replace(/_/g, " ");
  return "";
}

const detail = e => {
  const c = e && (e.cause?.code || e.cause?.message || e.cause);
  return (e && e.message || "未知错误") + (c ? ` (${c})` : "");
};

async function api(path, method = "GET", body) {
  const opt = { method, headers: { "Content-Type": "application/json" } };
  if (body) opt.body = JSON.stringify(body);
  let r;
  try {
    r = await fetch(path, opt);
  } catch (e) {
    throw new Error("无法连接本地服务：" + detail(e));
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok) {
    const msg = errMessage(j) || `请求失败（${r.status}）`;
    throw Object.assign(new Error(msg), { status: r.status, body: j });
  }
  return j;
}

function toast(text, kind = "") {
  const el = $("toast");
  el.textContent = text;
  el.className = "toast" + (kind ? " " + kind : "");
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2600);
}

function setCookieMsg(text, kind = "") {
  const el = $("cookie-msg");
  el.textContent = text || "";
  el.className = "msg" + (kind ? " " + kind : "");
}

// ---------- 主题：浅色 / 深色 / 跟随系统 ----------
const THEME_MODES = ["system", "light", "dark"];
const themeMedia = window.matchMedia("(prefers-color-scheme: dark)");
let themeMode = document.documentElement.getAttribute("data-theme-mode") || "system";
if (!THEME_MODES.includes(themeMode)) themeMode = "system";

function applyTheme(mode = themeMode) {
  themeMode = THEME_MODES.includes(mode) ? mode : "system";
  const root = document.documentElement;
  const dark = themeMode === "dark" || (themeMode === "system" && themeMedia.matches);
  root.setAttribute("data-theme-mode", themeMode);
  root.setAttribute("data-theme", dark ? "dark" : "light");
  document.querySelectorAll("[data-theme-choice]").forEach(btn => {
    btn.setAttribute("aria-pressed", String(btn.dataset.themeChoice === themeMode));
  });
}

async function setThemeMode(mode) {
  if (!THEME_MODES.includes(mode) || mode === themeMode) return;
  applyTheme(mode);
  try {
    await api("api/preferences", "POST", { theme: mode });
  } catch (e) {
    console.warn("[cherry-dashboard] 保存主题偏好失败:", e);
    toast("主题已切换，但偏好保存失败", "err");
  }
}

document.querySelectorAll("[data-theme-choice]").forEach(btn => {
  btn.addEventListener("click", () => setThemeMode(btn.dataset.themeChoice));
});
const onSystemThemeChange = () => { if (themeMode === "system") applyTheme("system"); };
if (typeof themeMedia.addEventListener === "function") themeMedia.addEventListener("change", onSystemThemeChange);
else if (typeof themeMedia.addListener === "function") themeMedia.addListener(onSystemThemeChange);
applyTheme(themeMode);

// ---------- 弹窗 ----------
function openLogin() {
  $("login-mask").hidden = false;
  setCookieMsg("");
  setTimeout(() => $("cookie").focus(), 60);
}

function closeLogin() {
  $("login-mask").hidden = true;
  setCookieMsg("");
}

function resetLoginForm() {
  $("cookie").value = "";
  setCookieMsg("");
}

$("add-btn").onclick = openLogin;
$("empty-add").onclick = openLogin;
$("login-close").onclick = closeLogin;
$("login-mask").addEventListener("click", e => { if (e.target === $("login-mask")) closeLogin(); });

// 插件运行在 sandbox="allow-scripts" 的 frame 中，原生 confirm() 会被浏览器忽略并始终返回 false，
// 因此删除确认改用页面内弹窗。
let confirmResolve = null;
function askConfirm(title, message, okText = "确定") {
  return new Promise(resolve => {
    confirmResolve = resolve;
    $("confirm-title").textContent = title;
    $("confirm-sub").textContent = message;
    $("confirm-ok").textContent = okText;
    $("confirm-mask").hidden = false;
    $("confirm-ok").focus();
  });
}
function closeConfirm(ok) {
  $("confirm-mask").hidden = true;
  const resolve = confirmResolve;
  confirmResolve = null;
  if (resolve) resolve(Boolean(ok));
}
$("confirm-ok").onclick = () => closeConfirm(true);
$("confirm-cancel").onclick = () => closeConfirm(false);
$("confirm-mask").addEventListener("click", e => { if (e.target === $("confirm-mask")) closeConfirm(false); });
document.addEventListener("keydown", e => {
  if (e.key === "Escape" && !$("login-mask").hidden) closeLogin();
  if (e.key === "Escape" && !$("confirm-mask").hidden) closeConfirm(false);
});

// ---------- 粘贴 Cookie 添加账号 ----------
$("cookie-btn").onclick = async () => {
  setCookieMsg("");
  const cookie = $("cookie").value.trim();
  if (!cookie) { setCookieMsg("请先粘贴 Cookie 或会话值", "err"); $("cookie").focus(); return; }
  const btn = $("cookie-btn");
  btn.disabled = true;
  btn.textContent = "验证中…";
  try {
    const r = await api("api/login/cookie", "POST", { cookie });
    if (r.ok) {
      closeLogin();
      resetLoginForm();
      await loadAccounts();
      toast("账号已添加", "ok");
    } else {
      btn.disabled = false;
      btn.textContent = "验证并添加账号";
      setCookieMsg("添加失败：" + (errMessage(r) || "未知错误"), "err");
    }
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "验证并添加账号";
    setCookieMsg("添加失败：" + e.message, "err");
  }
};
$("cookie").addEventListener("keydown", e => {
  if ((e.ctrlKey || e.metaKey) && e.key === "Enter") $("cookie-btn").click();
});

// ---------- 渲染 ----------
function quotaWindow(plans) {
  const ent = (plans && plans.entitlements && plans.entitlements[0]) || null;
  if (!ent) return null;
  const pool = (ent.quota_pools && ent.quota_pools[0]) || null;
  const win = pool && pool.windows && pool.windows[0];
  return { ent, pool, win };
}

// 官方 remaining_units 会先扣掉在途请求的 active_reserved_units，导致百分比短暂偏低。
// 主显示用已结算口径 limit_units - used_units；含在途预留的剩余单独作为预估值展示。
function quotaNumbers(win) {
  if (!win) return null;
  const limit = Number(win.limit_units);
  if (!Number.isFinite(limit) || limit <= 0) return null;
  const used = Number(win.used_units);
  const remaining = Number(win.remaining_units);
  const reservedRaw = Number(win.active_reserved_units);
  const reserved = Number.isFinite(reservedRaw) && reservedRaw > 0 ? reservedRaw : 0;
  let settled;
  if (Number.isFinite(used)) settled = limit - used;
  else if (Number.isFinite(remaining)) settled = remaining + reserved;
  else return null;
  settled = Math.max(0, Math.min(limit, settled));
  const estimatedRaw = Number.isFinite(remaining) ? remaining : settled - reserved;
  const estimated = Math.max(0, Math.min(settled, estimatedRaw));
  return {
    limit,
    used: Number.isFinite(used) ? used : null,
    reserved,
    settled,
    estimated
  };
}

// 套餐模型自带的「月度用量上限」：money 用 display_limit_units（单位 1e-6 元），requests 用 limit_units（次数）。
function modelAllowances(plan) {
  const models = Array.isArray(plan && plan.models) ? plan.models : [];
  const list = [];
  for (const m of models) {
    const a = m && m.monthly_allowance;
    if (!a) continue;
    const requests = a.measurement_kind === "requests";
    const raw = Number(requests ? a.limit_units : a.display_limit_units);
    if (!Number.isFinite(raw) || raw <= 0) continue;
    list.push({
      id: m.id || m.display_name || "",
      name: m.display_name || m.id || "未知模型",
      kind: requests ? "requests" : "money",
      currency: a.currency || "CNY",
      raw,
      pricing: m.display_pricing || null,
      window: a.window_type || "",
      duration: Number(a.duration_seconds) || 0
    });
  }
  return list;
}

// 用户日常用量结构（来自最近统计：输入 780M、输出 63M、缓存 24.79B）。
// 单位均为百万 token；用来把单价换算成「混合 token 平均成本」。
const TOKEN_MIX = { input: 780, output: 63, cacheRead: 24790 };
const TOKEN_MIX_TOTAL = TOKEN_MIX.input + TOKEN_MIX.output + TOKEN_MIX.cacheRead;
const ISO_WEEKDAY = { Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6, Sun: 7 };

// 中国大陆法定节假日（按国务院办公厅通知整理；节假日全天按谷时匹配，周末同样全天谷时）。
// 来源：2026 年国办发明电〔2025〕7 号、2027 年国办发明电〔2026〕10 号；后续年份需逐年补充。
function dateRange(start, end) {
  const out = [];
  let cur = new Date(`${start}T00:00:00Z`);
  const last = new Date(`${end}T00:00:00Z`);
  while (cur <= last) {
    out.push(cur.toISOString().slice(0, 10));
    cur = new Date(cur.getTime() + 86400000);
  }
  return out;
}
const CN_HOLIDAYS = new Set([
  ...dateRange("2026-01-01", "2026-01-03"),
  ...dateRange("2026-02-15", "2026-02-23"),
  ...dateRange("2026-04-04", "2026-04-06"),
  ...dateRange("2026-05-01", "2026-05-05"),
  ...dateRange("2026-06-19", "2026-06-21"),
  ...dateRange("2026-09-25", "2026-09-27"),
  ...dateRange("2026-10-01", "2026-10-07"),
  ...dateRange("2027-01-01", "2027-01-03"),
  ...dateRange("2027-02-05", "2027-02-13"),
  ...dateRange("2027-04-03", "2027-04-05"),
  ...dateRange("2027-05-01", "2027-05-05"),
  "2027-06-09",
  "2027-09-15",
  ...dateRange("2027-10-01", "2027-10-07")
]);

function zonedClock(now, timeZone) {
  try {
    const parts = new Intl.DateTimeFormat("en-US", {
      timeZone: timeZone || "Asia/Shanghai",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).formatToParts(now);
    const get = type => (parts.find(p => p.type === type) || {}).value;
    return {
      date: `${get("year")}-${get("month")}-${get("day")}`,
      day: ISO_WEEKDAY[get("weekday")] || 7,
      minutes: (Number(get("hour")) % 24) * 60 + Number(get("minute"))
    };
  } catch {
    return {
      date: now.toISOString().slice(0, 10),
      day: now.getUTCDay() || 7,
      minutes: now.getUTCHours() * 60 + now.getUTCMinutes()
    };
  }
}

function bandMatches(band, day, minutes) {
  const days = Array.isArray(band.weekdays) ? band.weekdays.map(Number) : [];
  if (days.length && !days.includes(day)) return false;
  const start = Number(band.start_minute);
  const end = Number(band.end_minute);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return false;
  if (start === end) return true;
  if (start < end) return minutes >= start && minutes < end;
  return minutes >= start || minutes < end;
}

// 从账号接口返回的 display_pricing 实时取当前时段单价；峰谷按北京时间/接口时区自动判断。
function pricingForNow(dp, now) {
  if (!dp || typeof dp !== "object") return null;
  if (dp.mode === "time_tiered" && Array.isArray(dp.bands) && dp.bands.length) {
    const clock = zonedClock(now, dp.timezone || "Asia/Shanghai");
    // 法定节假日即使是工作日也按周末规则匹配，从而全天取谷时。
    const bandDay = CN_HOLIDAYS.has(clock.date) ? 6 : clock.day;
    const band = dp.bands.find(b => bandMatches(b, bandDay, clock.minutes));
    if (!band || !band.rates) return null;
    const inputs = dp.bands.map(b => Number(b.rates && b.rates.input)).filter(Number.isFinite);
    const lo = Math.min(...inputs);
    const hi = Math.max(...inputs);
    const cur = Number(band.rates.input);
    const label = hi > lo ? (cur >= hi ? "峰时价" : cur <= lo ? "谷时价" : "当前时段价") : "当前时段价";
    return { rates: band.rates, label };
  }
  if (dp.mode === "context_tiered" && Array.isArray(dp.bands)) {
    const hit = dp.bands.find(b => b && b.rates);
    if (hit) return { rates: hit.rates, label: "当前档位" };
  }
  if (dp.rates) return { rates: dp.rates, label: "固定价" };
  return null;
}

function estimateTokens(item, remainingUnits, now) {
  if (item.kind === "requests") return null;
  const p = pricingForNow(item.pricing, now);
  if (!p) return null;
  const input = Number(p.rates.input || 0) / 1e6;
  const output = Number(p.rates.output || 0) / 1e6;
  const cacheRead = Number(p.rates.cache_read || 0) / 1e6;
  if (!(input > 0) || !(output > 0)) return null;
  const perM = (TOKEN_MIX.input * input + TOKEN_MIX.output * output + TOKEN_MIX.cacheRead * cacheRead) / TOKEN_MIX_TOTAL;
  if (!(perM > 0)) return null;
  return { millions: (remainingUnits / 1e6) / perM, label: p.label };
}

function fmtTokenEstimate(millions) {
  if (!Number.isFinite(millions) || millions <= 0) return "0";
  if (millions >= 1000) return `${(millions / 1000).toFixed(2)}B`;
  if (millions >= 10) return `${Math.round(millions)}M`;
  if (millions >= 1) return `${millions.toFixed(1)}M`;
  return `${Math.max(1, Math.round(millions * 1000))}K`;
}

function fmtAllowance(item, raw, minDigits = 0, maxDigits = 2) {
  if (item.kind === "requests") return `${Math.round(raw)} 次`;
  const value = raw / 1e6;
  try {
    return new Intl.NumberFormat("zh-CN", {
      style: "currency",
      currency: item.currency || "CNY",
      minimumFractionDigits: minDigits,
      maximumFractionDigits: maxDigits,
      currencyDisplay: "narrowSymbol"
    }).format(value);
  } catch {
    return `¥${value.toFixed(maxDigits)}`;
  }
}

function renderAllowances(plan, win) {
  const list = modelAllowances(plan);
  if (!list.length) return "";
  const qn = quotaNumbers(win);
  const remainRatio = qn
    ? Math.max(0, Math.min(1, qn.settled / qn.limit))
    : null;
  const estRatio = qn
    ? Math.max(0, Math.min(1, qn.estimated / qn.limit))
    : null;
  const rolling = list.find(item => item.window === "rolling" && item.duration > 0);
  const note = rolling ? `${Math.round(rolling.duration / 86400)} 天滚动额度` : "单一模型折算上限";
  const remainPct = remainRatio === null ? null : remainRatio * 100;
  const estPct = estRatio === null ? null : estRatio * 100;
  const headNote = remainPct === null
    ? note
    : (qn.reserved > 0
      ? `剩余 ${remainPct.toFixed(2)}% · 含在途 ${estPct.toFixed(2)}% · ${note}`
      : `剩余 ${remainPct.toFixed(2)}% · ${note}`);
  const now = new Date();
  const items = list.map(item => {
    const width = remainPct === null ? 0 : Math.max(0, Math.min(100, remainPct));
    const remainRaw = remainRatio === null ? null : item.raw * remainRatio;
    const tokenEst = remainRaw === null ? null : estimateTokens(item, remainRaw, now);
    const remainHtml = remainRaw === null
      ? ""
      : `<div class="limit-remain">
          <span>约剩 <b>${esc(fmtAllowance(item, remainRaw, 2, 2))}</b></span>
          ${tokenEst ? `<span class="limit-est">≈ ${esc(fmtTokenEstimate(tokenEst.millions))} tokens <em>${esc(tokenEst.label)}</em></span>` : ""}
        </div>`;
    return `
      <div class="limit-item">
        <div class="limit-top">
          <span class="limit-name" title="${esc(item.name)}">${esc(item.name)}</span>
          <span class="limit-val"><span>最高</span>${esc(fmtAllowance(item, item.raw, 0, 2))}</span>
        </div>
        <div class="limit-track" aria-hidden="true"><i style="width:${width.toFixed(2)}%"></i></div>
        ${remainHtml}
      </div>`;
  }).join("");
  return `
    <div class="model-limits">
      <div class="model-limits-head">
        <span class="eyebrow">月度用量上限</span>
        <span class="model-limits-note">${esc(headNote)}</span>
      </div>
      <div class="model-limits-grid">${items}</div>
    </div>`;
}

const ICON_REFRESH = `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M13.2 8a5.2 5.2 0 1 1-1.5-3.7M13.2 2.4v2.9h-2.9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_TRASH = `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2.8 4.4h10.4M6.2 4.4V3.1h3.6v1.3M4.2 4.4l.6 8.2h6.4l.6-8.2M6.6 6.8v3.6M9.4 6.8v3.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_CHEVRON = `<svg viewBox="0 0 16 16" width="13" height="13" aria-hidden="true"><path d="M4.5 6.2L8 9.7l3.5-3.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

function renderAccount(a) {
  const s = a.snapshot || {};
  const me = (s.me || {}).data || {};
  const plans = (s.plans || {}).data || {};
  const subs = (s.subscriptions || {}).data || { subscriptions: [] };
  const closure = (s.closure || {}).data || {};
  const usage = ((s.usage || {}).data || { items: [] }).items || [];

  const phone = a.phone_masked || me.account?.phone_masked || "未命名";
  const ent = (plans.entitlements || [])[0];
  const plan = (ent && ent.plan) || {};
  const disp = plan.display || {};
  const highlights = (disp.highlights || []).map(h => `<li>${esc(h)}</li>`).join("");
  const models = (plan.models || []).map(m => `<span class="chip">${esc(m.display_name || m.id)}</span>`).join("");
  const featureCount = (disp.highlights || []).length;
  const modelCount = (plan.models || []).length;

  const sub = (subs.subscriptions || [])[0];
  const renewal = sub ? (sub.cancellation === "confirmed" ? "已取消自动续费" : "自动续费中") : "无订阅";
  const priceText = sub ? `${(sub.recurring_amount_fen / 100).toFixed(2)} ${esc(sub.currency || "")}`.trim() : "—";

  const statusBadge = ent && ent.state === "active"
    ? `<span class="badge ok"><i></i>有效</span>`
    : `<span class="badge warn"><i></i>${esc((ent && ent.state) || "未知")}</span>`;

  const q = quotaWindow(plans);
  let quotaLow = false;
  let quotaHtml = `<div class="quota-head"><span class="eyebrow">本月额度</span><b class="quota-pct">—</b></div>
    <div class="bar"><i style="width:0%"></i></div>
    <div class="quota-meta"><span>暂无额度数据</span></div>`;
  if (q && q.win) {
    const w = q.win;
    const qn = quotaNumbers(w);
    const pct = qn ? Math.max(0, Math.min(100, qn.settled / qn.limit * 100)) : 0;
    const estPct = qn ? Math.max(0, Math.min(100, qn.estimated / qn.limit * 100)) : 0;
    const reservedMoney = qn && qn.reserved > 0
      ? fmtAllowance({ kind: "money", currency: "CNY" }, qn.reserved, 2, 2)
      : "";
    const estHtml = qn
      ? `预估剩余 <b>${estPct.toFixed(2)}%</b>${qn.reserved > 0 ? `（在途预留 ${esc(reservedMoney)}）` : ""}`
      : "";
    quotaLow = pct < 20;
    quotaHtml = `
      <div class="quota-head"><span class="eyebrow">本月剩余额度</span><b class="quota-pct">${pct.toFixed(2)}%</b></div>
      <div class="bar"><i style="width:${pct.toFixed(2)}%"></i></div>
      <div class="quota-meta">
        <span class="quota-est">${estHtml}</span>
        <span>${fmt(w.next_recovery_at)} 重置</span>
      </div>`;
  }

  const totalCost = usage.reduce((sum, u) => sum + (Number(u.charged_units) || 0), 0) / 1e6;
  const rows = usage.slice(0, 15).map(u => `
    <tr>
      <td class="model" title="${esc(u.model_id)}">${esc(u.model_id)}</td>
      <td class="num">${esc(u.input_tokens)}</td>
      <td class="num">${esc(u.output_tokens)}</td>
      <td class="num">${esc(u.reasoning_tokens || 0)}</td>
      <td class="num cost">${((Number(u.charged_units) || 0) / 1e6).toFixed(6)}</td>
      <td class="num">${fmt(u.requested_at)}</td>
    </tr>`).join("");

  return `
  <article class="account-row" data-id="${esc(a.id)}">
    <div class="account-main">
      <div class="account-id">
        <div class="avatar" aria-hidden="true">${esc(String(phone).slice(-2))}</div>
        <div class="id-main">
          <div class="phone-row">
            <span class="phone">${esc(phone)}</span>
            ${statusBadge}
          </div>
          <div class="subline">网页 ${esc(closure.active_web_sessions ?? "—")} · 客户端 ${esc(closure.active_device_sessions ?? "—")}</div>
        </div>
      </div>

      <div class="account-plan">
        <div class="eyebrow">当前套餐</div>
        <div class="plan-line">
          <strong class="plan-name">${esc(plan.display_name || "—")}</strong>
          <span class="plan-price">${priceText}</span>
        </div>
        <div class="plan-meta">${renewal} · ${fmtDay(ent && ent.starts_at)} — ${fmtDay(ent && ent.expires_at)}</div>
      </div>

      <div class="account-quota${quotaLow ? " low" : ""}">
        ${quotaHtml}
      </div>

      <div class="account-actions">
        <button class="icon-btn" data-act="refresh" title="刷新数据" aria-label="刷新数据">${ICON_REFRESH}</button>
        <button class="icon-btn danger" data-act="remove" title="移除账号" aria-label="移除账号">${ICON_TRASH}</button>
      </div>
    </div>

    ${renderAllowances(plan, q && q.win)}

    <details class="usage">
      <summary>
        <span class="more-label">套餐权益与请求记录</span>
        <span class="more-meta">${featureCount} 项权益 · ${modelCount} 个模型 · ${usage.length} 条请求${usage.length ? ` · ¥${totalCost.toFixed(2)}` : ""}</span>
        <span class="caret">${ICON_CHEVRON}</span>
      </summary>
      <div class="account-detail">
        <div class="detail-plan">
          <div class="eyebrow">套餐权益</div>
          ${highlights ? `<ul class="highlights">${highlights}</ul>` : `<div class="muted-empty">暂无权益信息</div>`}
          ${models ? `<div class="chips">${models}</div>` : ""}
        </div>
        <div class="detail-usage">
          <div class="eyebrow">近期请求</div>
          ${usage.length ? `
          <div class="table-wrap">
            <table>
              <thead><tr><th>模型</th><th class="num">输入</th><th class="num">输出</th><th class="num">推理</th><th class="num">费用(元)</th><th class="num">时间</th></tr></thead>
              <tbody>${rows}</tbody>
            </table>
          </div>` : `<div class="muted-empty">暂无请求记录</div>`}
        </div>
      </div>
    </details>
  </article>`;
}

function renderStats() {
  let active = 0;
  for (const a of accounts) {
    const plans = ((a.snapshot || {}).plans || {}).data || {};
    const ent = (plans.entitlements || [])[0];
    if (ent && ent.state === "active") active++;
  }
  $("stat-accounts").textContent = accounts.length;
  $("stat-active").textContent = active;
}

function render() {
  const list = $("list");
  const has = accounts.length > 0;
  const openUsage = new Set();
  const hadRows = list.querySelectorAll(".account-row").length > 0;
  if (hadRows) {
    list.querySelectorAll("details.usage").forEach(d => {
      const id = d.closest(".account-row")?.dataset.id;
      if (d.open && id) openUsage.add(id);
    });
  }
  $("empty").hidden = has;
  $("overview").hidden = !has;
  list.innerHTML = accounts.map(renderAccount).join("");
  if (hadRows) {
    list.querySelectorAll("details.usage").forEach(d => {
      const id = d.closest(".account-row")?.dataset.id;
      d.open = openUsage.has(id);
    });
  }
  renderStats();

  list.querySelectorAll("button[data-act]").forEach(btn => {
    btn.onclick = async () => {
      const row = btn.closest(".account-row");
      const id = row.dataset.id;
      if (btn.dataset.act === "remove") {
        const ok = await askConfirm("移除账号", "确定移除这个账号？会话记录将从本地删除。", "移除");
        if (!ok) return;
        try {
          await api(`api/accounts/${encodeURIComponent(id)}`, "DELETE");
          await loadAccounts();
          toast("账号已移除", "ok");
        } catch (e) {
          toast("移除失败：" + e.message, "err");
        }
      } else {
        if (btn.classList.contains("spin")) return;
        btn.classList.add("spin");
        btn.disabled = true;
        try {
          await refreshAccount(id);
          await loadAccounts();
          toast("数据已刷新", "ok");
        } catch (e) {
          toast("刷新失败：" + e.message, "err");
        } finally {
          btn.classList.remove("spin");
          btn.disabled = false;
        }
      }
    };
  });
}

async function loadHolidayTable() {
  try {
    const r = await fetch("api/holidays", { cache: "no-store" });
    if (!r.ok) return;
    const j = await r.json();
    if (!j || !Array.isArray(j.dates)) return;
    for (const d of j.dates) {
      if (typeof d === "string" && /^\d{4}-\d{2}-\d{2}$/.test(d)) CN_HOLIDAYS.add(d);
    }
  } catch {}
}

async function loadAccounts() {
  const r = await api("api/accounts");
  accounts = r.accounts || [];
  render();
  renderLastRefresh();
  $("conn-state").className = "conn ok";
  $("conn-state").innerHTML = "<i></i>本地服务已连接";
}

function refreshAccount(id) {
  return api(`api/accounts/${encodeURIComponent(id)}/refresh`, "POST");
}

// 每分钟自动刷新所有已保存账号的数据；手动操作或上一次自动刷新未结束时跳过本轮。
let autoRefreshing = false;
async function autoRefreshAccounts() {
  if (autoRefreshing || !accounts.length) return;
  autoRefreshing = true;
  try {
    const ids = accounts.map(a => a.id);
    const results = await Promise.allSettled(ids.map(refreshAccount));
    await loadAccounts();
    const failed = results.filter(r => r.status === "rejected").length;
    if (failed) console.warn(`[cherry-dashboard] 自动刷新失败 ${failed} 个账号`);
  } catch (e) {
    console.warn("[cherry-dashboard] 自动刷新异常:", e);
  } finally {
    autoRefreshing = false;
  }
}
const AUTO_REFRESH_MS = 60 * 1000;
function renderLastRefresh() {
  let latest = 0;
  for (const a of accounts) {
    const t = new Date(a.refreshed_at || a.added_at || 0).getTime();
    if (Number.isFinite(t) && t > latest) latest = t;
  }
  $("last-refresh").textContent = `上次刷新 ${latest ? fmtRefreshStamp(latest) : "—"}`;
}
renderLastRefresh();
setInterval(() => {
  autoRefreshAccounts();
}, AUTO_REFRESH_MS);

async function boot() {
  await loadHolidayTable();
  await loadAccounts();
}
boot().catch(e => {
  $("conn-state").className = "conn bad";
  $("conn-state").innerHTML = "<i></i>本地服务未连接";
  $("empty").hidden = false;
  $("empty").querySelector("h2").textContent = "加载失败";
  $("empty").querySelector("p").textContent = detail(e);
});