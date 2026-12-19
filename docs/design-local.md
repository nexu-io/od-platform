# 在本机联调 Design、Game、Motion 和平台壳

在 `open-design` 根目录运行 `pnpm tools-dev run platform`，看到 `Ready` 后，用无痕窗口打开终端打印的 [本地 Design](http://127.0.0.1:18746/design)。要同时挂载三个产品，再按[三产品联调](#三产品联调)准备两份产品检出。

## 从干净检出开始

需要两个仓库的读取权限、本机 Docker Engine 28 或更高版本（本地 socket、回环端口和 tmpfs），以及能切换 Node.js 版本的终端。先在同一父目录检出这两个分支。

```sh
git clone --branch feat/design-gateway --single-branch https://github.com/nexu-io/od-platform.git
git clone --branch cloud/main --single-branch https://github.com/nexu-io/open-design.git
```

三产品支持合入前，平台和 Design 分别检出 `feat/local-three-products` 和 `feat/cloud-platform-apps`，其余步骤相同。画布调试和快速回归见 [open-design 上云指南](https://github.com/nexu-io/open-design/blob/cloud/main/docs/cloud-branch.md)。

在 `od-platform` 用 Node.js 26 和 pnpm 12.26.0 构建壳与运行时。Node.js 26 没有内置 Corepack，可用 `npm install --global pnpm@12.26.0` 安装。

```sh
cd od-platform
pnpm install --frozen-lockfile
pnpm build
cd ..
```

切到 Node.js 24，在 `open-design` 使用仓库 `packageManager` 指定的 pnpm。以下命令会拉取本地数据库镜像。

```sh
cd open-design
corepack enable
pnpm install --frozen-lockfile
pnpm --filter @open-design/tools-dev build
docker pull postgres:16
```

## 三产品联调

本地 `/motion` 挂载独立 `openmotion` 检出的前端。首发生产和常规测试站的网关只挂 Game，`/motion` 由 Game 内置的 Motion 工作室承载。两者版本不同，不能用本地编辑器的表现判断首发站点是否通过验收。

在上述两仓的父目录中，用 Node.js 26 准备两个可信的产品检出。Game 的浏览器依赖安装脚本需要干净目录，已有独立开发环境时请另用工作树。Motion 需要完整的 Git 检出以生成本地调试信息。

```sh
git clone --branch pilot/mfe --single-branch https://github.com/nexu-io/opengame.git
git clone --branch pilot/mfe --single-branch https://github.com/nexu-io/openmotion.git
(cd opengame && node packages/game/build/install-hosted.mjs)
(cd openmotion && npm ci --no-audit --no-fund)
```

切回 Node.js 24，在 `open-design` 根目录运行一条命令。

```sh
pnpm tools-dev run platform --apps design,game,motion
```

等待 `Ready`。每次启动会从 `../opengame` 和 `../openmotion` 的 Vite 配置构建挂载包，再由平台壳按包清单组合。改 Game、Motion 需重启，Design 仍有热更新。`--platform-root` 只改变平台位置。若找不到 `buildLocalStudios`，请重建平台。若构建失败，先看报错的产品名，核对相邻目录、分支、依赖和 Git 可用性。不要并行运行使用同一 Motion 检出的构建，它会重新生成自己的调试文件。

在无痕窗口打开 <http://127.0.0.1:18746/design>。先检查游客状态，点击 **Sign in** 后再做一次。查看 `/__od/registry` 应有 design、motion、game 三项。`/__od/dev/status` 仅报告通过 Vite 加载的 Design。根路径进入 `/motion/explore`。

| 入口                                             | 游客                             | 点击登录后                                                   |
| ------------------------------------------------ | -------------------------------- | ------------------------------------------------------------ |
| `/design`                                        | 要求登录，不加载私有画布         | 打开 **Designs → Coastal notes**，按下节验证编辑、预览和刷新 |
| `/studios/game`、`/studios/game/explore`         | 浏览首页、生成输入框和探索页     | 在生成框输入提示词，切换产品后再返回                         |
| `/motion`、`/motion/templates`、`/motion/editor` | 首页和模板库可见，编辑器要求登录 | 模板库有 **Local Motion**，编辑器显示样例及 5 秒时间轴       |

用壳的产品切换器往返三个产品，回到 Design 退出，确认受保护的项目再次要求登录。三产品使用本地 **Local designer** 和 **Local studio**，登录按钮只切换本机模拟会话。真实 Test 登录、跨域回调和签名包分发需在有权限的 Test 站单独验证。

Design 使用下文的本地 cloud-api。Game 和 Motion 仅模拟目录、账户和示例读取，未实现真实生成、保存 Motion、更改模板、计费和导出。外部媒体和分析请求会被本地内容安全策略拦截，部分封面会空缺。不要设置生产地址或凭据，不要点击外站链接。关闭时用 Ctrl+C，临时壳和数据库随进程清理。

## 只启动 Design

```sh
pnpm tools-dev run platform
```

启动器从 `../od-platform/packages/dev-runtime/dist` 加载壳和网关。两个仓库不相邻时加 `--platform-root /path/to/od-platform`。只使用可信检出。已发布的 dev-runtime alpha.3 缺少本地签名和会话接口。无需设置部署变量、登录真实账号或另开网关。

1. 打开 `/design`，在项目列表找到 **Coastal notes**。新版首页先选 **我的设计**（Designs），旧版首页直接显示列表。
2. 打开样例，选 **Code**，在 `index.html` 中修改正文并保存。切回 **Preview**，确认预览显示修改后的文字。刷新项目地址，再看代码确认写入成功。此处预览来自项目文件，私有预览票据和 Pilot 仍关闭。
3. 在浏览器开发者工具的 Network 中按下表检查同源请求。保留终端，按 Ctrl+C 后等进程退出再关窗口。临时 PostgreSQL、样例修改和签名密钥随本次运行结束而清理。需要保留的改动请先另存。

| 检查项                                                                    | 预期结果                                                  |
| ------------------------------------------------------------------------- | --------------------------------------------------------- |
| `GET /__od/dev/status`                                                    | `negotiation.load` 为 true，`problems` 和 `degraded` 为空 |
| `GET /motion-api/account/summary`                                         | 200，登录用户为 Local designer，当前工作区为 Local studio |
| `GET /api/design/auth/session` 和 `GET /api/design/api/workspace/context` | 200，已登录且工作区与 Motion 一致                         |
| `GET /api/design/api/design/workspaces/team/projects`                     | 200，列表含样例                                           |
| `POST /api/design/api/design/projects/<id>/snapshot`                      | 保存时返回 200，刷新后内容不丢                            |

### 核对改名、目录和追踪

- 在样例项目菜单改名，确认 `PATCH /api/design/api/design/projects/<id>` 返回 200。刷新后重新打开「我的设计」核对标题，再改回原名。
- 打开设计系统和模板，确认[目录列表、详情及预览](design-assertion.md#mounted-routes)的 GET 都返回 200。检查预览 HTML 的响应头，`X-Frame-Options` 为 `SAMEORIGIN`，CSP 含 `sandbox`、`default-src 'none'` 和 `frame-ancestors 'self'`。预览可展示样式和内嵌图片，脚本保持禁用。
- 检查 `GET /api/design/api/analytics/config` 返回 200。若为 404，先核对平台包含 #377 且已重建，再检查产品包含 [#9994 的分析配置变更](https://github.com/nexu-io/open-design/commit/4cbfda889a4c23b9593ff5fb771a2609032044e2)。读取配置不代表已同意追踪。
- 验证请求关联时，在下面提到的 `prepare` 内、调用 `verifier.authenticate(input)` 之前设置断点。在顶层 `/design` 页的开发者工具控制台执行以下请求，确认挂载监听器收到的 `input.headers["x-request-id"]` 为 `design-local-check`，继续执行后状态为 200。用合成值即可，勿记录真实会话标识或整组请求头。

```js
await fetch("/api/design/api/analytics/config", {
  headers: { "x-request-id": "design-local-check" },
}).then((response) => response.status);
```

### 验证共享左侧栏和 Motion

用上述命令打开 `/design`，检查 `/__od/registry` 的 `sidebar.frames` 包含 `design` 和 `motion`。在桌面确认设计工作室高亮，收起后主内容占满窗口，刷新后保持收起。将视口调到 390px，打开抽屉，按 Esc 关闭后确认可以继续编辑。

`pnpm tools-dev run platform` 的 Motion 会话替身只提供身份和账户摘要。`/__od/dev/products.json` 仅列出 Vite 开发入口。三产品模式中，Game 和 Motion 由壳加载本地构建包。确认 Motion 挂载时，打开 `/motion/explore`，检查 Motion 工作室高亮。挂载的工作室使用站内导航，未挂载的工作室和其他 Apps 入口会离开本地站点。只做本地验证时检查链接地址即可。不要点击外站链接或在外站输入本地调试数据。

要恢复原顶栏，给 `odDevShell` 传 `sidebar: false` 并重启开发服务器。默认值、外链和会话边界见[侧栏说明](sidebar.md#local-development)。

## 调试本地 cloud-api

默认命令已经运行真实的 cloud-api 请求处理器、挂载验签、数据库迁移和 PostgreSQL。合成身份、AMR、Shelf 和 Motion 会话只在本机生效。可以在 `open-design/apps/cloud-api/scripts/dev-platform.ts` 的 `startDesign` 断点查看监听器创建，在 `apps/cloud-api/src/auth/platform.ts` 的 `prepare` 检查验签，再跟到对应业务处理器。浏览器请求的第一个 `/api/design` 由网关剥离，列表请求在后端看到的是 `/api/design/workspaces/team/projects`。

如需自行启动本机挂载监听器，按[本地签名示例](design-assertion.md#one-vite-server-for-the-cloud-workbench)在启动代码中传入同一次生成的 `key.verificationKey`，将返回的回环 HTTP 地址传给 `odDevShell` 的 `serviceUrl`。Vite、Motion 和 cloud-api 各用独立端口。保持相同的浏览器 origin、用户映射和工作区，用 `localDesign.signing` 传入对应签名配置。命令没有远程后端开关，普通独立登录监听器无法验证挂载请求。不要接入 Test、生产、真实凭据或公网隧道。

修改工作台 React 组件可热更新。改 frame 入口后等待顶层壳重载。修改 cloud-api 后重启命令，修改 tools-dev 后先重建启动器，切换平台提交或修改壳与网关后先在平台仓重跑 `pnpm build`。重启会重置样例。

## 常见问题

| 现象                                                          | 处理                                                                                                                                                  |
| ------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------- |
| 找不到 `tools-dev` 或 `run platform`                          | 确认产品分支，重新安装依赖并构建 tools-dev                                                                                                            |
| `Cannot import dev-runtime` 或 `Missing local Design exports` | 检查相邻目录或显式指定平台根目录，在该目录确认分支并重建                                                                                              |
| `docker run failed` 或数据库超时                              | 用 `docker version` 确认本机 Engine 可用，检查 Docker context、端口映射和 `docker image inspect postgres:16`                                          |
| 端口被占用                                                    | 加 `--web-port 18747`，按打印地址打开，保留 `127.0.0.1` 和端口                                                                                        |
| `WARN: load`                                                  | 旧版产品 contracts alpha.2 配壳 alpha.5 时，如仅版本不同且协商检查通过，可继续。其余情况检查两个提交和构建产物                                        |
| 会话不可用、401 或 403                                        | 用无痕窗口重新打开顶层 `/design`，确认地址、Cookie、系统时钟及账户摘要。临时密钥约四小时过期，重启后重试                                              |
| API 返回 404                                                  | 检查外层前缀、方法及[接口表](design-assertion.md#mounted-routes)。改名和分析配置需要两端都包含对应路由，旧的 #9994 会拒绝 `GET /api/analytics/config` |

仍无法定位时，在 [平台联调 PR](https://github.com/nexu-io/od-platform/pull/377) 或 OPEND-6678 附上两个仓库各自的 `git rev-parse HEAD`、系统与版本、启动命令、复现步骤、期望与实际结果、脱敏截图、请求方法和路径、HTTP 状态和可选的 `x-request-id`。注明第一个失败的检查项。不要附 Cookie、断言、密钥、完整请求头、未脱敏的 HAR 或数据库连接串。
