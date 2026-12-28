# Cherry 看板（Magpie 插件）

CherryAI 多账号本地看板的 Magpie 插件形态。在 Magpie 窗口侧栏加一个「Cherry 看板」标签，并排查看多个账号的套餐、额度、订阅状态、在线设备与近期请求记录。

## 它做什么 / 不做什么

- **做**：短信验证码登录 CherryAI；在本地保管多个账号的会话；代理账号中心的只读接口（套餐、额度、订阅、设备数、请求记录）。
- **不做**：不注册模型供应商、不接模型网关、不转发任何对话请求；看板数据全部来自账号中心网页接口。

## 为什么是两层结构

Magpie 页面插件跑在 `sandbox="allow-scripts"` 的沙箱 frame 里：`connect-src 'none'`，没有 `fetch`、不能内嵌框架、不能读写存储，只能通过 bridge 读 Magpie 白名单内的数据。所以纯页面拿不到 CherryAI 账号数据。

本插件采用社区已验证的双层结构（参照 magpie-chat / cospi 插件）：

1. **Bun 宿主层**：`index.mjs` 在模块加载时就启动一个只监听 `127.0.0.1` 的本地服务。账号接口代理、会话保管都在这一层。
2. **页面层**：`page/index.html` 是沙箱里的带路页，先读 bridge 给出的 `magpie.service`（Magpie web 在自己地址上替本服务转发，远程也能用），拿不到再回退到 `127.0.0.1:3478`；`panel/` 是真正的看板 UI。

```
magpie 窗口
 └─ 沙箱 frame（page/）         无网络，只负责导航
     └─ 优先跳 magpie.service 转发地址；否则 127.0.0.1:3478
          本地服务（lib/server.mjs，Bun）
          ├─ / 静态面板         panel/index.html · app.js · style.css
          └─ /api/* 只读代理    转发到 cloud.cherryai.com.cn / accounts.cherryai.com.cn
```

## 目录结构

```
cherry-magpie-plugin/
├── package.json        # magpie.page 声明、插件名、图标与简介
├── index.mjs          # 宿主入口：模块加载时启动本地服务，不返回供应商钩子
├── lib/
│   └── server.mjs     # 回环本地服务：登录流程、会话存储、只读接口代理、静态面板
├── page/
│   ├── index.html      # 沙箱带路页
│   ├── boot.js         # 读取 magpie.service / 端口并导航到本地服务
│   └── icon.svg        # 页面标签图标（page.icon 指向插件包内路径）
└── panel/              # 本地服务托管的看板面板
    ├── index.html
    ├── app.js
    └── style.css
```

包内不含任何账号、会话或个人数据；首次运行时本地账号列表为空，由使用者自己添加。

## 添加账号

两种方式，推荐第一种：

### 方式一：粘贴浏览器 Cookie（最稳，推荐）

1. 用浏览器打开 <https://cloud.cherryai.com.cn> 并登录要查看的账号。
2. 按 `F12` 打开开发者工具 → 顶部选 **Application（应用）** → 左侧 **Cookies** → `https://cloud.cherryai.com.cn`。
3. 找到 `__Host-cherry_cloud_web_session`，复制它的 **Value**（一整串随机字符），粘贴到插件「添加账号 → 粘贴 Cookie」的输入框，点「验证并添加账号」。
   - 也可以直接粘贴 Network 面板任意请求头里的整行 `Cookie: …`（自动识别 `__Host-cherry_cloud_web_session` 和 `__Host-cherry_cloud_web_csrf`）。
4. 插件会用这个 Cookie 调一次账号中心接口验证有效性，通过后保存账号并展示看板；失效会提示重新复制。

> Cookie 等同于账号登录态，只保存在本机 `accounts.json`（权限 600），不会上传到任何第三方；不要把它发给别人或写进公开仓库。

### 方式二：短信验证码登录

在「添加账号 → 短信验证码」里输入手机号、完成极验滑块后获取验证码登录。官网短信登录接口偶尔会返回「验证请求格式无效」，遇到时请改用方式一。

## 安装

本地文件夹就地加载（Magpie 不直接吃 zip 包，先解压）：

```bash
magpie plugin add ./cherry-magpie-plugin
```

或从 GitHub 仓库加载：

```bash
magpie plugin add github:Code-MonkeyRookie/cherry-magpie-plugin
```

也可以在应用里：插件 → 添加插件 → 填入**解压后的文件夹路径**。装好后侧栏「插件」分组里出现「Cherry 看板」。

## 端口与选项

- 本地服务固定监听 `127.0.0.1:3478`，只接受本机回环请求；非不透明 Origin 的外部来源会被 403 拒绝。
- 端口不能顺延：带路页在沙箱里被 CSP 禁了 `fetch`，只能盲跳声明的 3478；若 3478 已被本插件的另一个实例占用，直接复用它；若被上一次宿主短暂占着，最多等 6 秒等它松手。
- 选项在 `plugins.json` 该项里覆盖：`{ "port": 3478, "host": "127.0.0.1" }`。
- **远程访问**：从另一台电脑打开 Magpie 窗口时，带路页优先走 bridge 给出的 `magpie.service` 转发地址；旧版 Magpie 不提供该地址时，页面会提示 SSH 端口转发（`ssh -N -L 3478:127.0.0.1:3478 <用户>@<主机>`）。一般不需要把 `host` 改成 `0.0.0.0`：绑局域网会把账号会话暴露到内网。

## 数据与敏感信息

- **插件包本身不含任何个人信息**：没有预置账号、手机号、会话 Cookie 或用量快照，可直接公开分享。
- 使用者登录后，账号会话只保存在该使用者本机的 Magpie 配置目录：`~/.config/magpie/cherry-dashboard/accounts.json`（权限 600），不上报任何第三方。
- 面板接口不向前端返回 session / csrf 字段；移除账号后本地记录即删除。
- 会话过期后在面板里重新短信登录即可。

## 排查

- **页面空白 / 显示「127.0.0.1 拒绝连接」**：插件宿主被其他一直报错的插件拖住（登录失败反复重试、返回 401 的供应商），排在后面的页面插件迟迟加载不上，本地服务也就起不来。先把一直报错的插件停掉或移除，再重启 Magpie；查看插件日志里本插件是否打印了「看板本地服务已监听」。
- **侧栏图标不显示**：顶层 `magpie.icon` 只认 `https://` 地址或 `data:image/…` URI，不认本地文件路径；`page.icon` 是插件包内路径，文件要放在 `page/` 目录下（写指向 `assets/` 等外部目录的路径不会被提供）。
- **点「获取验证码」报获取授权失败**：登录需要先向 Zitadel 授权端点（`auth.cherryai.com.cn/oauth/v2/authorize`）拿 `authRequest`。插件已直连授权端点，不再依赖可能 503 的云端 `/account/login` 入口；若仍失败，稍等片刻重试。
- **端口被占**：服务复用已有实例或等待旧宿主释放，不会换端口；若 6 秒后仍起不来，先退出其他 Magpie 宿主（命令行 / 桌面端）再重启 Magpie。

## 已知限制

- 沙箱带路页靠 `location.replace` 跳出沙箱；个别版本若拦截导航，页面上的外链可在浏览器中打开本地服务。
- 短信登录的极验滑块需要真人滑过；短信下发 → 填码 → 换会话的完整链路需在本机实测一次。
- 会话过期后卡片刷新会报错，重新登录即可。
- 本插件只读取账号中心数据，不依赖 Magpie 自身配置的模型或供应商。
