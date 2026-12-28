let accounts = [];
let attemptId = null;
let geetestObj = null;
let geetestValidate = null;
let captchaId = "";
let captchaLoading = false;
let countdown = 0;
let countdownTimer = null;
let toastTimer = null;

const $ = id => document.getElementById(id);
const fmt = iso => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth() + 1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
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

function setMsg(text, kind = "") {
  const el = $("login-msg");
  el.textContent = text || "";
  el.className = "msg" + (kind ? " " + kind : "");
}

function setCookieMsg(text, kind = "") {
  const el = $("cookie-msg");
  el.textContent = text || "";
  el.className = "msg" + (kind ? " " + kind : "");
}

// ---------- 弹窗页签 ----------
function setTab(name) {
  const isCookie = name !== "sms";
  $("tab-cookie").classList.toggle("active", isCookie);
  $("tab-sms").classList.toggle("active", !isCookie);
  $("tab-cookie").setAttribute("aria-selected", String(isCookie));
  $("tab-sms").setAttribute("aria-selected", String(!isCookie));
  $("pane-cookie").hidden = !isCookie;
  $("pane-sms").hidden = isCookie;
  $("cookie-btn").hidden = !isCookie;
  $("code-btn").hidden = isCookie;
  if (!isCookie) initCaptcha();
}
$("tab-cookie").onclick = () => setTab("cookie");
$("tab-sms").onclick = () => setTab("sms");

// ---------- 极验 ----------
function initWidget() {
  initGeetest4({ captchaId, product: "popup", language: "zho", protocol: "https://" }, obj => {
    geetestObj = obj;
    window.__gt = obj;
    obj.onReady(() => {
      try { obj.appendTo("#captcha-box"); } catch (e) {
        const el = document.querySelector(".geetest_captcha");
        const box = $("captcha-box");
        if (el && box) box.appendChild(el);
      }
    });
    obj.onSuccess(() => { geetestValidate = obj.getValidate(); });
    obj.onError(() => { geetestValidate = null; });
    obj.onClose(() => { geetestValidate = null; });
  });
}

function loadGeeTest() {
  if (window.initGeetest4) { initWidget(); return; }
  const s = document.createElement("script");
  s.src = "https://static.geetest.com/v4/gt4.js";
  s.onload = initWidget;
  s.onerror = () => setMsg("滑块脚本加载失败，请检查网络后重试", "err");
  document.head.appendChild(s);
}

async function initCaptcha() {
  if (captchaId || captchaLoading) return;
  captchaLoading = true;
  try {
    const cfg = await api("/api/config");
    captchaId = cfg.geetest_captcha_id || (cfg.captcha && cfg.captcha.geetest_captcha_id) || "";
    if (captchaId) loadGeeTest();
    else setMsg("滑块配置缺失，暂时无法登录", "err");
  } catch (e) {
    setMsg("滑块初始化失败：" + detail(e), "err");
  } finally {
    captchaLoading = false;
  }
}

// ---------- 弹窗 ----------
function openLogin() {
  $("login-mask").hidden = false;
  setMsg("");
  setCookieMsg("");
  setTab("cookie");
  setTimeout(() => $("cookie").focus(), 60);
}

function closeLogin() {
  $("login-mask").hidden = true;
  setMsg("");
  setCookieMsg("");
}

function resetLoginForm() {
  attemptId = null;
  geetestValidate = null;
  countdown = 0;
  clearInterval(countdownTimer);
  const send = $("send-btn");
  send.disabled = false;
  send.textContent = "获取验证码";
  $("code").value = "";
  $("code").disabled = true;
  $("code-btn").disabled = true;
  $("cookie").value = "";
  setCookieMsg("");
}

$("add-btn").onclick = openLogin;
$("empty-add").onclick = openLogin;
$("login-close").onclick = closeLogin;
$("login-mask").addEventListener("click", e => { if (e.target === $("login-mask")) closeLogin(); });
document.addEventListener("keydown", e => { if (e.key === "Escape" && !$("login-mask").hidden) closeLogin(); });

// ---------- Cookie 登录 ----------
$("cookie-btn").onclick = async () => {
  setCookieMsg("");
  const cookie = $("cookie").value.trim();
  if (!cookie) { setCookieMsg("请先粘贴 Cookie 或会话值", "err"); $("cookie").focus(); return; }
  const btn = $("cookie-btn");
  btn.disabled = true;
  btn.textContent = "验证中…";
  try {
    const r = await api("/api/login/cookie", "POST", { cookie });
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

// ---------- 登录 ----------
function startCountdown() {
  countdown = 60;
  const btn = $("send-btn");
  btn.disabled = true;
  btn.textContent = `重发（${countdown}s）`;
  clearInterval(countdownTimer);
  countdownTimer = setInterval(() => {
    countdown--;
    if (countdown <= 0) {
      clearInterval(countdownTimer);
      btn.disabled = false;
      btn.textContent = "获取验证码";
    } else {
      btn.textContent = `重发（${countdown}s）`;
    }
  }, 1000);
}

$("send-btn").onclick = async () => {
  if (countdown > 0) return;
  setMsg("");
  const phone = $("phone").value.trim();
  const agree = $("agree").checked;
  if (!/^1[3-9]\d{9}$/.test(phone)) { setMsg("请输入正确的 11 位手机号", "err"); $("phone").focus(); return; }
  if (!agree) { setMsg("请先勾选同意协议", "err"); return; }
  if (!geetestValidate) {
    if (geetestObj) geetestObj.verify();
    setMsg("请先完成滑块验证", "err");
    return;
  }
  const btn = $("send-btn");
  const oldText = btn.textContent;
  btn.disabled = true;
  btn.textContent = "发送中…";
  try {
    const r = await api("/api/login/start", "POST", { phone, agreements_accepted: agree, captcha: geetestValidate });
    if (r.attempt_id) {
      attemptId = r.attempt_id;
      $("code").disabled = false;
      $("code-btn").disabled = false;
      setMsg("验证码已发送，请注意查收", "ok");
      $("code").focus();
      startCountdown();
    } else {
      btn.disabled = false;
      btn.textContent = oldText;
      setMsg("发送失败：" + (errMessage(r) || "未知错误"), "err");
    }
  } catch (e) {
    btn.disabled = false;
    btn.textContent = oldText;
    setMsg("发送失败：" + e.message, "err");
  }
};

$("code-btn").onclick = async () => {
  setMsg("");
  const code = $("code").value.trim();
  if (!attemptId || !/^\d{4,6}$/.test(code)) { setMsg("请输入收到的验证码", "err"); $("code").focus(); return; }
  const btn = $("code-btn");
  btn.disabled = true;
  btn.textContent = "登录中…";
  try {
    const r = await api("/api/login/complete", "POST", { attempt_id: attemptId, code });
    if (r.ok) {
      setMsg("登录成功", "ok");
      closeLogin();
      resetLoginForm();
      await loadAccounts();
      toast("账号已添加", "ok");
    } else {
      btn.disabled = false;
      btn.textContent = "登录并添加";
      setMsg("登录失败：" + (errMessage(r) || "未知错误"), "err");
    }
  } catch (e) {
    btn.disabled = false;
    btn.textContent = "登录并添加";
    setMsg("登录失败：" + e.message, "err");
  }
};

$("code").addEventListener("keydown", e => {
  if (e.key === "Enter" && !$("code-btn").disabled) $("code-btn").click();
});

// ---------- 渲染 ----------
function quotaWindow(plans) {
  const ent = (plans && plans.entitlements && plans.entitlements[0]) || null;
  if (!ent) return null;
  const pool = (ent.quota_pools && ent.quota_pools[0]) || null;
  const win = pool && pool.windows && pool.windows[0];
  return { ent, pool, win };
}

const ICON_REFRESH = `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M13.2 8a5.2 5.2 0 1 1-1.5-3.7M13.2 2.4v2.9h-2.9" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
const ICON_TRASH = `<svg viewBox="0 0 16 16" width="15" height="15" aria-hidden="true"><path d="M2.8 4.4h10.4M6.2 4.4V3.1h3.6v1.3M4.2 4.4l.6 8.2h6.4l.6-8.2M6.6 6.8v3.6M9.4 6.8v3.6" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round"/></svg>`;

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

  const sub = (subs.subscriptions || [])[0];
  const renewal = sub ? (sub.cancellation === "confirmed" ? "已取消自动续费" : "自动续费中") : "无订阅";
  const priceHtml = sub
    ? `<div class="plan-price"><b>${(sub.recurring_amount_fen / 100).toFixed(2)} ${esc(sub.currency || "")}</b>${renewal}</div>`
    : `<div class="plan-price"><b>—</b>${renewal}</div>`;

  const statusBadge = ent && ent.state === "active"
    ? `<span class="badge ok">● 有效</span>`
    : `<span class="badge warn">${esc((ent && ent.state) || "未知")}</span>`;

  const q = quotaWindow(plans);
  let quotaHtml = `<div class="meta">无额度数据</div>`;
  if (q && q.win) {
    const w = q.win;
    const pct = w.limit_units ? Math.max(0, Math.min(100, w.remaining_units / w.limit_units * 100)) : 0;
    quotaHtml = `
      <div class="bar-row"><span>剩余额度</span><b>${pct.toFixed(2)}%</b></div>
      <div class="bar${pct < 20 ? " low" : ""}"><i style="width:${pct.toFixed(2)}%"></i></div>
      <div class="meta">本期至 ${fmt(w.next_recovery_at)} · 上限 ${(w.limit_units / 1e8).toFixed(2)} 元额度</div>`;
  }

  const rows = usage.slice(0, 15).map(u => `
    <tr>
      <td class="model" title="${esc(u.model_id)}">${esc(u.model_id)}</td>
      <td class="num">${esc(u.input_tokens)}</td>
      <td class="num">${esc(u.output_tokens)}</td>
      <td class="num">${esc(u.reasoning_tokens || 0)}</td>
      <td class="num cost">${(u.charged_units / 1e8).toFixed(4)}</td>
      <td class="num">${fmt(u.requested_at)}</td>
    </tr>`).join("");

  return `
  <article class="card" data-id="${esc(a.id)}">
    <div class="card-head">
      <div class="identity">
        <div class="avatar" aria-hidden="true">${esc(String(phone).slice(-2))}</div>
        <div>
          <div class="phone">${esc(phone)}</div>
          <div class="badges">
            ${statusBadge}
            <span class="badge">网页 ${esc(closure.active_web_sessions ?? "—")} · 客户端 ${esc(closure.active_device_sessions ?? "—")}</span>
          </div>
        </div>
      </div>
      <div class="ops">
        <button class="icon-btn" data-act="refresh" title="刷新数据" aria-label="刷新数据">${ICON_REFRESH}</button>
        <button class="icon-btn danger" data-act="remove" title="移除账号" aria-label="移除账号">${ICON_TRASH}</button>
      </div>
    </div>

    <div class="plan">
      <div class="plan-top">
        <div>
          <div class="eyebrow">当前套餐</div>
          <div class="plan-name">${esc(plan.display_name || "—")}</div>
        </div>
        ${priceHtml}
      </div>
      <div class="plan-meta">${fmt(ent && ent.starts_at)} 至 ${fmt(ent && ent.expires_at)}</div>
      ${highlights ? `<ul class="highlights">${highlights}</ul>` : ""}
      ${models ? `<div class="chips">${models}</div>` : ""}
    </div>

    <div class="section">
      <div class="section-title"><span>订阅月额度</span></div>
      ${quotaHtml}
    </div>

    <div class="section">
      ${usage.length ? `
      <details class="usage" open>
        <summary>
          <span>近期请求记录</span>
          <span class="count">共 ${usage.length} 条 · 显示 ${Math.min(usage.length, 15)} 条</span>
          <span class="caret">▶</span>
        </summary>
        <div class="table-wrap">
          <table>
            <thead><tr><th>模型</th><th class="num">输入</th><th class="num">输出</th><th class="num">推理</th><th class="num">费用(元)</th><th class="num">时间</th></tr></thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      </details>` : `<div class="section-title"><span>近期请求记录</span></div><div class="meta">暂无请求记录</div>`}
    </div>
  </article>`;
}

function renderStats() {
  let active = 0, cost = 0;
  for (const a of accounts) {
    const plans = ((a.snapshot || {}).plans || {}).data || {};
    const ent = (plans.entitlements || [])[0];
    if (ent && ent.state === "active") active++;
    const usage = (((a.snapshot || {}).usage || {}).data || { items: [] }).items || [];
    for (const u of usage) cost += (u.charged_units || 0) / 1e8;
  }
  $("stat-accounts").textContent = accounts.length;
  $("stat-active").textContent = active;
  $("stat-cost").textContent = "¥" + cost.toFixed(2);
}

function render() {
  const list = $("list");
  const has = accounts.length > 0;
  $("empty").hidden = has;
  $("overview").hidden = !has;
  list.innerHTML = accounts.map(renderAccount).join("");
  renderStats();

  list.querySelectorAll("button[data-act]").forEach(btn => {
    btn.onclick = async () => {
      const card = btn.closest(".card");
      const id = card.dataset.id;
      if (btn.dataset.act === "remove") {
        if (!confirm("确定移除这个账号？会话记录将从本地删除。")) return;
        try {
          await api(`/api/accounts/${encodeURIComponent(id)}`, "DELETE");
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
          await api(`/api/accounts/${encodeURIComponent(id)}/refresh`, "POST");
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

async function loadAccounts() {
  const r = await api("/api/accounts");
  accounts = r.accounts || [];
  render();
  $("conn-state").className = "conn ok";
  $("conn-state").innerHTML = "<i></i>本地服务已连接";
}

loadAccounts().catch(e => {
  $("conn-state").className = "conn bad";
  $("conn-state").innerHTML = "<i></i>本地服务未连接";
  $("empty").hidden = false;
  $("empty").querySelector("h2").textContent = "加载失败";
  $("empty").querySelector("p").textContent = detail(e);
});