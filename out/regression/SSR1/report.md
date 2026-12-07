# SSR1 网关流式 SSR 实验

相对本地注入对照，SSR 将壳外框首帧提前 **1.52 秒**，将骨架首帧提前 **119 毫秒**。Motion LCP 与 TTI 代理值只相差 **36 / 38 毫秒**，CLS 的中位数变化为 **0.000**。每个文档的网关 CPU 时间增加 **0.90 毫秒**，采样峰值 RSS 增加约 **30 MiB**。

SSR1 用于决定是否单独排期宿主 SSR。实验从网关送出壳外框与加载骨架，Motion 挂载与会话初始化仍由浏览器负责。默认使用现有静态文档路径。切换发布和 gr-a 部署均未执行。

## 本地对照

| 变体     | 首次文档                                                                                  | 后续启动                                 |
| -------- | ----------------------------------------------------------------------------------------- | ---------------------------------------- |
| main     | `6b7ea27ae9d2` 的静态 HTML                                                                | 客户端请求 registry，随后加载壳与 Motion |
| 注入对照 | 同一原型客户端构建的 HTML，增加内联公开 registry、壳入口 `modulepreload` 与 manifest 骨架 | 客户端创建壳，再加载 Motion              |
| SSR      | 同注入对照的客户端资产、registry 与 preload。Node 流式渲染壳外框与同一骨架                | 客户端 hydrate 壳，再加载 Motion         |

注入对照是本地替代实现。HTML 为单条测试路由提前生成，由 gateway 静态发送。它给出了注入服务开销的下界，正式 V2/W13 的动态改写、路由适用范围、产品 preload 策略和 View Transitions 待其交付后复测。View Transitions 涉及页面间切换，这次的性能样本取自单次冷导航。

### 测量条件

- Apple M5 Pro、Node 24.21.0、Chrome 158.0.8127.37。三组使用 Motion `1b37179bd59e` 同一份包装产物，归档 SHA-256 为 `9077fd1f86894ced0a3d32f3c27757a825cc6a0dc06d553e8a554da8f3227835`。
- 本地 Hono 生产构建，冷上下文访问 `/motion/explore`。1280 × 800、DPR 1、英语、深色模式、4× CPU 降速、150 ms 延迟、下行 2.4 Mbps、上行 0.8 Mbps。每组 3 轮，轮换顺序。Motion 服务使用仓库的 smoke mock，外部资源请求被阻断，网关本地响应未经边缘压缩。
- FCP、LCP 和布局偏移来自 PerformanceObserver。CLS 取最大会话窗口。骨架和壳外框的首个可见帧用 rAF 采样；另存等规格 WebM 逐帧录屏。无文字骨架可早于 FCP 被绘制。
- TTI 为代理值，取 Motion 主区首次可见和采样期最后一个长任务结束的较晚值，再加 500 ms。采样期到 Motion 主区可见后约 1 秒。第一轮采样结束后点击 Settings 验证实际交互，点击后的布局变化不计入冷启动数据。
- 网关测量独立于浏览器。每组预热 20 次，再发送 160 个文档 GET，8 个并发。CPU 为网关用户态与系统态累计时间除以请求数，RSS 为批次间采样的进程峰值，TTFB 为本地 fetch 收到响应头的时刻。

### 浏览器结果

三轮中位数。差值以未舍入的样本计算。

| 指标              |      main |  注入对照 |       SSR | SSR − 注入 |
| ----------------- | --------: | --------: | --------: | ---------: |
| 壳外框首帧        |  2,791 ms |  2,652 ms |  1,136 ms |  −1,516 ms |
| 骨架首帧          |         — |  1,256 ms |  1,136 ms |    −119 ms |
| FCP               |  2,352 ms |  2,660 ms |  1,144 ms |  −1,516 ms |
| Motion LCP        | 26,056 ms | 25,924 ms | 25,888 ms |     −36 ms |
| CLS               |     0.155 |     0.155 |     0.155 |          0 |
| TTI 代理          | 26,454 ms | 26,305 ms | 26,267 ms |     −38 ms |
| 浏览器 TTFB       |    153 ms |    153 ms |    152 ms |      −2 ms |
| 首次 registry GET |         1 |         0 |         0 |          0 |

三组的 LCP 候选均为图片，三组最主要的布局偏移约 0.154，均发生在 Motion 开始挂载附近。仓库 mock 缺少少数品牌图标，三组均能到达相同 Explore 主区。三个首轮的 Settings 点击均成功，九轮无浏览器异常或 hydration 错误。追加 smoke 验证了法语和浅色 Cookie 的服务端输出、Settings hydration、修改偏好后写回 Cookie、404 与客户端首页跳转。

注入骨架早于该组 FCP 约 1.40 秒，因此只用 FCP 会高估 SSR 的占位收益。SSR 可用来提前展示导航，当前样本里产品内容仍受浏览器端加载与挂载影响。

### 网关结果

| 指标          |      main |  注入对照 |       SSR | SSR − 注入 |
| ------------- | --------: | --------: | --------: | ---------: |
| 文档原始大小  |  10,257 B |  11,007 B |  12,635 B |   +1,628 B |
| CPU / 文档    |   0.41 ms |   0.37 ms |   1.27 ms |   +0.90 ms |
| 采样峰值 RSS  | 106.7 MiB | 104.7 MiB | 134.2 MiB |  +29.5 MiB |
| 本地 TTFB p50 |   1.12 ms |   0.97 ms |   3.28 ms |   +2.31 ms |
| 本地 TTFB p95 |   1.73 ms |   1.66 ms |   6.76 ms |   +5.10 ms |

原型关闭开关时，本地 gateway 的静态入口仍无骨架和 bootstrap 数据，返回 200 与 `no-store`。按仓库预算脚本默认的 zh-CN 目录计，原型组合构建的首载资源比 main 增加 4,159 B 原始大小 / 1,254 B gzip。附加 SSR 产物约 2.07 MB，包含 renderer、字典与其依赖。

两组文档均通过同一个测量代理。12 对请求中，先等待 mock `/auth/me`（固定 120 ms 延迟，401）再发送文档，TTFB 从 1.83 ms 增至 125.18 ms，配对增量中位数为 123.03 ms。该结果用于说明串行鉴权成本，不代表真实上游延迟。实验实际 SSR 路径在服务端发起零次会话调用。

## 改动面

- 网关在 `OD_SHELL_SSR=1` 时加载 `${OD_SHELL_DIR}-ssr/entry.mjs`。仅对接受 HTML 的 GET 壳文档尝试 SSR。返回 Web Stream，并沿用入口文档状态码、安全头与 `Cache-Control: no-store`。服务器构建缺失或提交响应前出错时走静态路径。
- 壳在服务端使用同一路由定义、公开 registry 和产品 manifest 元数据。主题由 `od_shell_theme` 提供，缺省深色。语言按 `od_shell_locale`、`Accept-Language`、registry 默认语言依次选择。账户区先显示占位，设置页的动态内容与客户端跳转在 hydration 后出现。
- 客户端消费内联状态并使用 `hydrateRoot`。历史协调器、浏览器存储偏好、Sentry、Tracert、会话、计费和活动初始化保留在客户端。URL 含 fragment 时直接走客户端渲染。静态文档继续从 `/__od/registry` 启动。
- 暂用本地产品字段 `od.loadingSkeleton: "gallery"`。由实验用 Motion manifest 提供，在 SSR 和注入对照中共用骨架组件。正式 V2/W13 字段落定后替换此字段。
- 启动测试覆盖未设置、`0`、`true` 与 `1` 四种取值，以及 SSR 产物不经静态站点路径发布。常规 build 与容器镜像流程未加入实验产物。

## 风险与上线前置条件

| 风险            | 上线前验收                                                                                                                                                                            |     估算 |
| --------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------: |
| Hydration       | 在直达产品、重定向、404、Settings、fragment、非默认语言、存储不可用及 JS/CSS 版本错配场景检查 recoverable errors。将客户端与服务端产物绑定同一构建 ID，并覆盖旧文档遇到新资产的行为。 | 2–3 人日 |
| CSP 与数据      | 在目标 CSP 下核对内联 JSON、Vite 现有内联主题脚本和 CSS。若引入 Suspense 继续传内容，验证 React 产生的流式脚本能使用同一 nonce。保证内联数据来自公开 registry 的同一投影。            | 1–2 人日 |
| 缓存与流式传输  | 在目标边缘、代理和压缩路径验证实际首块到达时间、`no-store`、`Vary`、请求中止以及排空。测峰值并发下的 CPU、RSS、尾部 TTFB。                                                            | 2–3 人日 |
| 会话与偏好      | 验证匿名、已登录、过期、跨标签切换与系统主题切换。账户占位预留稳定空间。继续让浏览器异步读取会话，保持会话数据在 HTML 之外。                                                          | 2–3 人日 |
| 正式对照与 gr-a | 用 V2/W13 实际产物与 SSR 产物在同一时间窗交错采样。确认壳首帧收益可重复，Motion LCP、CLS、TTI 与网关尾部开销满足发布预算。                                                            | 2–3 人日 |

合计约 9–14 人日，涵盖工程与验收，等待泳道及排期另计。当前建议保留默认关闭，等正式注入对照和 gr-a 数据再决定是否投入。

## 与 B7 的兼容性

宿主 SSR 可在 B7 之前独立使用。服务端读取已发布、可校验的 manifest 或构建元数据，渲染壳、导航和骨架。浏览器 hydrate 宿主之后，由同一产品加载接口获取远程模块并在独立容器调用 `mount`。服务端无需下载远程入口，对远程模块的浏览器依赖也没有执行要求。B7 接入时须让同一文档的 manifest、骨架和远程版本指向同一个发布版本，保留宿主与远程之间的 React 版本约束，避免 SSR 输出的产品身份或状态在客户端启动时变化。

## 复现

先在相同 Node 和锁文件环境构建 main 与原型。原型运行 `pnpm compose:motion --tarball "$MOTION_TARBALL"` 后，只在本地暂存的 `.compose/node_modules/@opendesignai/motion/open-design.json` 添加骨架字段。再执行：

```sh
OD_COMPOSE="$PWD/.compose/composition.json" pnpm --filter @opendesignai/shell build \
  --config vite/compose-motion.config.ts --manifest --outDir "$PWD/.compose/dist" --emptyOutDir
OD_COMPOSE="$PWD/.compose/composition.json" pnpm --filter @opendesignai/shell exec vite build \
  --config vite/ssr.config.ts --outDir "$PWD/.compose/dist-ssr" --emptyOutDir
pnpm --filter @opendesignai/gateway build
OD_SHELL_SSR=1 OD_SHELL_DIR="$PWD/.compose/dist" OD_REGISTRY_PATH="$REGISTRY_FILE" \
  OD_CAMPAIGNS_PATH="$PWD/registry/campaigns.json" NODE_ENV=production \
  node apps/gateway/dist/main.mjs
```

单机注入测试通过 server artifact 的 `createShellRenderer(html, registry, false)` 为测试路由生成固定 HTML。与原型客户端资产配对后，用关闭 SSR 的网关提供该文档。正式测试应保留真实动态注入的 CPU 与 TTFB 成本。

测量使用实现提交 `3589c63ffeda`。本地留档包含 `measure.mjs`、`browser.json`、`gateway.json`、`auth.json`、`routing.json`、`hydration.log`、九段 `video-final/*.webm`、`filmstrip/cold-navigation.png` 与验证日志。录屏供检查画面顺序，表中的时间来自浏览器计时 API。gr-a 测量等待 RC2 回归结束后的窗口。
