// 带路页：把它自己（magpie 页面那个框架）导航到插件的本地服务。
//
// 页面 CSP 是 connect-src 'none'，fetch/XHR/WebSocket 全被禁止，不能先探测服务在不在；
// 唯一允许的联网动作就是把自己导航到别处。
//
// 地址优先级：
//   1. magpie.service：bridge 给出的、由 magpie web 在自己地址上替本服务转发的路径，
//      从另一台电脑打开页面时也能用（package.json 的 magpie.page.service 声明了它）。
//   2. 插件选项里的 port（默认 3478），回退到 127.0.0.1。
//   3. 当前页面本身就不在回环地址上时，127.0.0.1 指的是看页面这台电脑，连不到服务，
//      这时给出 SSH 端口转发提示，而不是硬跳一个必然拒绝连接的地址。

(async () => {
  const DEFAULT_PORT = 3478;
  let port = DEFAULT_PORT;
  let service = "";

  // 先等 bridge 完成握手：10 秒内没和 magpie 说过话，页面会被标记为没有回应。
  try { await window.magpie?.ready; } catch { /* 旧版 magpie 没有 ready */ }

  try {
    const s = window.magpie?.service;
    if (typeof s === "string" && s.trim()) {
      // bridge 会给绝对地址；兼容相对地址写法，统一解析成可导航 URL。
      service = new URL(s, location.href).href;
    }
  } catch { /* 旧版 magpie 没有 service */ }

  try {
    const o = await window.magpie?.options?.get?.();
    if (o && Number.isFinite(Number(o.port)) && Number(o.port) > 0) port = Number(o.port);
  } catch { /* 没有 options 就用默认端口 */ }

  const said = document.getElementById("said");

  function armTimeout(p) {
    setTimeout(() => {
      if (!said) return;
      if (document.getElementById("boot-retry")) return;
      said.textContent = `本地看板服务没有在运行（127.0.0.1:${p}）`;
      const btn = document.createElement("button");
      btn.id = "boot-retry";
      btn.type = "button";
      btn.textContent = "重试";
      btn.addEventListener("click", () => location.reload());
      said.parentNode.appendChild(btn);
    }, 5000);
  }

  function isLoopback(host) {
    const h = String(host || "").toLowerCase().replace(/^\[|\]$/g, "");
    return h === "" || h === "localhost" || h.endsWith(".localhost") || h === "::1" || /^127\./.test(h);
  }

  // magpie 给了转发地址就走它：远程也能用。
  if (service) {
    armTimeout(port);
    location.replace(service);
    return;
  }

  const target = `http://127.0.0.1:${port}/`;

  if (!isLoopback(location.hostname)) {
    showRemote(port, target);
    return;
  }

  armTimeout(port);
  location.replace(target);

  function showRemote(p, t) {
    const host = location.hostname.replace(/^\[|\]$/g, "");
    said.textContent = "";
    const para = (text) => {
      const el = document.createElement("p");
      el.textContent = text;
      said.appendChild(el);
      return el;
    };
    para(`看板服务只在运行 magpie 的那台机器上监听 127.0.0.1:${p}，从这台电脑的浏览器连不到它。`);
    para("在这台电脑上开一个 SSH 端口转发，然后点「继续」：");
    const code = para(`ssh -N -L ${p}:127.0.0.1:${p} <用户名>@${host}`);
    code.classList.add("code");
    const go = document.createElement("button");
    go.type = "button";
    go.textContent = "继续";
    go.addEventListener("click", () => location.replace(t));
    said.appendChild(go);
  }
})();
