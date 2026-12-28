let accounts = [];
let attemptId = null;
let geetestObj = null;
let geetestValidate = null;
let captchaId = "";
let countdown = 0;

const $ = id => document.getElementById(id);
const fmt = iso => {
  if (!iso) return "—";
  const d = new Date(iso);
  if (isNaN(d)) return iso;
  const p = n => String(n).padStart(2, "0");
  return `${d.getFullYear()}/${p(d.getMonth()+1)}/${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
};
const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));

async function api(path, method="GET", body){
  const opt = {method, headers:{"Content-Type":"application/json"}};
  if (body) opt.body = JSON.stringify(body);
  const r = await fetch(path, opt);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw Object.assign(new Error(j.error || "request_failed"), {status:r.ok, body:j});
  return j;
}
const detail = e => {
  const c = e && (e.cause?.code || e.cause?.message || e.cause);
  return e.message + (c ? ` (${c})` : "");
};

// ---------- 极验 ----------
function loadGeeTest(captchaId){
  if (window.initGeetest4){ initWidget(); return; }
  const s = document.createElement("script");
  s.src = "https://static.geetest.com/v4/gt4.js";
  s.onload = initWidget;
  document.head.appendChild(s);
  function initWidget(){
    initGeetest4({captchaId, product:"popup", language:"zho", protocol:"https://"}, obj => {
      geetestObj = obj;
      window.__gt = obj;
      obj.onReady(() => { try{ obj.appendTo("#captcha-box"); }catch(e){
        var el = document.querySelector(".geetest_captcha");
        if (el) document.getElementById("captcha-box").appendChild(el);
      } });
      obj.onSuccess(() => { geetestValidate = obj.getValidate(); });
      obj.onError(() => { geetestValidate = null; });
      obj.onClose(() => { geetestValidate = null; });
    });
  }
}

async function initCaptcha(){
  if (captchaId) return;
  try{
    const cfg = await api("/api/config");
    captchaId = cfg.geetest_captcha_id || (cfg.captcha && cfg.captcha.geetest_captcha_id) || "";
    if (captchaId) loadGeeTest(captchaId);
  }catch(e){ $("login-msg").textContent = "滑块初始化失败：" + detail(e); $("login-msg").className = "msg err"; }
}

// ---------- 登录 ----------
$("add-btn").onclick = () => {
  const p = $("login-panel");
  p.style.display = p.style.display === "none" ? "block" : "none";
  $("login-msg").textContent = "";
  initCaptcha();
};

$("send-btn").onclick = async () => {
  const msg = $("login-msg");
  msg.className = "msg";
  const phone = $("phone").value.trim();
  const agree = $("agree").checked;
  if (!/^1[3-9]\d{9}$/.test(phone)){ msg.textContent = "请输入正确的 11 位手机号"; msg.className = "msg err"; return; }
  if (!agree){ msg.textContent = "请先勾选同意协议"; msg.className = "msg err"; return; }
  if (!geetestValidate){
    if (geetestObj){ geetestObj.verify(); }
    msg.textContent = "请先完成滑块验证";
    msg.className = "msg err";
    return;
  }
  try{
    const r = await api("/api/login/start", "POST", {phone, agreements_accepted:agree, captcha:geetestValidate});
    if (r.attempt_id){
      attemptId = r.attempt_id;
      $("code").disabled = false;
      $("code-btn").disabled = false;
      msg.textContent = "验证码已发送，请注意查收";
      msg.className = "msg ok";
      startCountdown();
    } else {
      msg.textContent = "发送失败：" + esc((r.error||"").replace(/_/g," "));
      msg.className = "msg err";
    }
  }catch(e){ msg.textContent = "发送失败：" + esc(e.message); msg.className = "msg err"; }
};

$("code-btn").onclick = async () => {
  const msg = $("login-msg");
  msg.className = "msg";
  const code = $("code").value.trim();
  if (!attemptId || !/^\d{4,6}$/.test(code)){ msg.textContent = "请输入收到的验证码"; msg.className = "msg err"; return; }
  try{
    const r = await api("/api/login/complete", "POST", {attempt_id:attemptId, code});
    if (r.ok){
      msg.textContent = "登录成功"; msg.className = "msg ok";
      attemptId = null; geetestValidate = null;
      $("code").value = ""; $("code").disabled = true; $("code-btn").disabled = true;
      $("login-panel").style.display = "none";
      await loadAccounts();
    } else {
      msg.textContent = "登录失败：" + esc((r.error||"").replace(/_/g," "));
      msg.className = "msg err";
    }
  }catch(e){ msg.textContent = "登录失败：" + esc(e.message); msg.className = "msg err"; }
};

function startCountdown(){
  countdown = 60;
  const btn = $("send-btn");
  btn.disabled = true;
  const t = setInterval(() => {
    countdown--;
    btn.textContent = `重发（${countdown}s）`;
    if (countdown <= 0){ clearInterval(t); btn.disabled = false; btn.textContent = "获取验证码"; }
  }, 1000);
}

// ---------- 渲染 ----------
function quotaWindow(plans){
  const ent = (plans && plans.entitlements && plans.entitlements[0]) || null;
  if (!ent) return null;
  const pool = (ent.quota_pools && ent.quota_pools[0]) || null;
  const win = pool && pool.windows && pool.windows[0];
  return {ent, pool, win};
}

function renderAccount(a){
  const s = a.snapshot || {};
  const me = (s.me||{}).data || {};
  const plans = (s.plans||{}).data || {};
  const subs = (s.subscriptions||{}).data || {subscriptions:[]};
  const closure = (s.closure||{}).data || {};
  const usage = ((s.usage||{}).data || {items:[]}).items || [];

  const ent = (plans.entitlements||[])[0];
  const plan = ent && ent.plan || {};
  const disp = plan.display || {};
  const highlights = (disp.highlights||[]).map(esc).join("</li><li>");
  const models = (plan.models||[]).map(m => `<span class="chip">${esc(m.display_name||m.id)}</span>`).join("");

  const q = quotaWindow(plans);
  let barHtml = "";
  if (q && q.win){
    const w = q.win;
    const pct = w.limit_units ? Math.max(0, w.remaining_units / w.limit_units * 100) : 0;
    barHtml = `
      <div class="bar-row"><span>订阅月额度</span><span>剩余 ${pct.toFixed(2)}%</span></div>
      <div class="bar"><i style="width:${pct}%"></i></div>
      <div class="meta">本期至 ${fmt(w.next_recovery_at)} · 上限 ${(w.limit_units/1e8).toFixed(2)} 元额度</div>`;
  }

  const sub = (subs.subscriptions||[])[0];
  const renewal = sub ? (sub.cancellation === "confirmed" ? "已取消自动续费" : "自动续费中") : "无订阅";
  const statusBadge = ent && ent.state === "active"
    ? `<span class="badge ok">有效</span>` : `<span class="badge warn">${esc((ent&&ent.state)||"未知")}</span>`;

  const rows = usage.slice(0, 15).map(u => `
    <tr>
      <td>${esc(u.model_id)}</td>
      <td class="num">${u.input_tokens}</td>
      <td class="num">${u.output_tokens}</td>
      <td class="num">${u.reasoning_tokens||0}</td>
      <td class="num">${(u.charged_units/1e8).toFixed(4)}</td>
      <td>${fmt(u.requested_at)}</td>
    </tr>`).join("");

  return `
  <div class="card" data-id="${esc(a.id)}">
    <div class="card-head">
      <div>
        <div class="phone">${esc(a.phone_masked || me.account?.phone_masked || "未命名")}</div>
        <div class="badges">
          ${statusBadge}
          <span class="badge">网页 ${closure.active_web_sessions ?? "—"} · 客户端 ${closure.active_device_sessions ?? "—"}</span>
        </div>
      </div>
      <div class="ops">
        <button class="ghost" data-act="refresh">刷新</button>
        <button class="ghost danger" data-act="remove">移除</button>
      </div>
    </div>

    <div class="plan-name">${esc(plan.display_name || "—")}</div>
    <div class="meta">${fmt(ent && ent.starts_at)} 至 ${fmt(ent && ent.expires_at)}</div>
    <div class="meta">${renewal}${sub ? ` · ${(sub.recurring_amount_fen/100).toFixed(2)} ${esc(sub.currency)}` : ""}</div>
    ${highlights ? `<ul class="highlights"><li>${highlights}</li></ul>` : ""}
    ${models ? `<div class="chips">${models}</div>` : ""}

    <div class="section"><h3>额度</h3>${barHtml || '<div class="meta">无额度数据</div>'}</div>

    <div class="section">
      <h3>近期请求记录（最近 ${usage.length} 条）</h3>
      ${usage.length ? `<table>
        <thead><tr><th>模型</th><th class="num">输入</th><th class="num">输出</th><th class="num">推理</th><th class="num">费用(元)</th><th>时间</th></tr></thead>
        <tbody>${rows}</tbody></table>` : '<div class="meta">暂无请求记录</div>'}
    </div>
  </div>`;
}

function render(){
  const list = $("list");
  $("empty").style.display = accounts.length ? "none" : "block";
  list.innerHTML = accounts.map(renderAccount).join("");
  list.querySelectorAll("button[data-act]").forEach(btn => {
    btn.onclick = async () => {
      const id = btn.closest(".card").dataset.id;
      if (btn.dataset.act === "remove"){
        if (!confirm("确定移除这个账号？会话记录将从本地删除。")) return;
        await api(`/api/accounts/${id}`, "DELETE");
        await loadAccounts();
      } else {
        btn.disabled = true;
        try{ await api(`/api/accounts/${id}/refresh`, "POST"); await loadAccounts(); }
        catch(e){ alert("刷新失败：" + e.message); btn.disabled = false; }
      }
    };
  });
}

async function loadAccounts(){
  const r = await api("/api/accounts");
  accounts = r.accounts || [];
  render();
}

loadAccounts().catch(e => { $("empty").textContent = "加载失败：" + detail(e); });
