// Magpie 插件宿主入口（Bun 进程）。
// 本插件不注册供应商、不提供模型钩子；模块加载时就启动回环本地服务，
// 看板面板由该服务托管，沙箱里的带路页再通过 bridge 给出的地址导航过去。
//
// 导出形态对齐社区实测通过的先例 magpie-chat：OpenCode v1 的默认对象 { id, server }。

import { startServer } from "./lib/server.mjs";
import { join } from "node:path";

const DEFAULT_PORT = 3478;
const DEFAULT_HOST = "127.0.0.1";

function resolveConfigDir(input) {
  if (input?.directory) return input.directory;
  if (input?.worktree) return input.worktree;
  if (process.env.MAGPIE_CONFIG_DIR) return process.env.MAGPIE_CONFIG_DIR;
  if (process.env.XDG_CONFIG_HOME) return join(process.env.XDG_CONFIG_HOME, "magpie");
  return join(process.env.HOME || "", ".config", "magpie");
}

let server = null;
let current = { port: DEFAULT_PORT, host: DEFAULT_HOST };

async function boot(opts = {}) {
  const configDir = resolveConfigDir(null);
  const port = Number(opts.port) || Number(process.env.CHERRY_DASHBOARD_PORT) || DEFAULT_PORT;
  const host = opts.host || process.env.CHERRY_DASHBOARD_HOST || DEFAULT_HOST;
  server = await startServer({ configDir, port, host });
  current = { port: server?.port ?? port, host };
}

// 模块加载即起服务：纯页面插件宿主可能不调用钩子，只在钩子里启动会导致服务一直没起来。
const started = boot().catch((err) => {
  console.error("[cherry-dashboard] 本地服务启动失败:", err?.message || err);
  return null;
});

// OpenCode v1 插件对象：server 就是被宿主调用的插件函数。
const cherryDashboardPlugin = {
  id: "cherry-dashboard",
  async server(input, options) {
    try { await started; } catch { /* 服务启动失败已在上面记录 */ }

    // 选项里改了端口 / 主机时，重启本地服务让新配置生效。
    const port = options?.port ? Number(options.port) : current.port;
    const host = options?.host || current.host;
    if (port !== current.port || host !== current.host) {
      try { await server?.stop(); } catch { /* 旧服务已停 */ }
      try {
        server = await startServer({ configDir: resolveConfigDir(input), port, host });
        current = { port: server?.port ?? port, host };
      } catch (err) {
        console.error("[cherry-dashboard] 按选项重启服务失败:", err?.message || err);
      }
    }

    // 不返回任何供应商 / 模型钩子：纯本地面板插件。
    return {};
  },
};

export default cherryDashboardPlugin;
