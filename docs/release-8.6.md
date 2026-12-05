# 8.6 fork 发行记录

状态：**部分发布（Windows only）**，未达仓库四平台发行门禁。
公开版本 `8.6`，内部版本 `8.6.0`，桌面构建 `8.6.1`，运行代码 `aa579bf1d7d117421d31c4d5d2f08c53ce8dbcd3`，标签 `v8.6.0`，Release ID `469361878`。
发布仓库：`nimalaoob/hongguo-drama`（Fork），上游为 `jackotom/hongguo-drama`（v8.5 后已暂停维护）。

## 本轮变化（8.5 → 8.6）

### 新增：本地剧库

侧边栏新增「本地剧库」页面，把已下载到本机的短剧做成海报卡片墙。

- **卡片墙**：封面、剧名、已下载／总集数、占用体积；角标区分「已下完」「未下载」「缺 N 集」
- **搜索与筛选**：按剧名搜索，按「未下完／已下完／未下载」筛选，可按剧名或体积排序
- **详情页**：每季独立标签，区分已下载与未下载分集
- **本地内嵌播放**：走 `hongguo-local://` 自定义协议（带 Range 支持，可拖动进度）

### 新增：按季切换与补下载

- 季列表来自红果接口 `album.seasons`（权威父子关系），未上线季显示 `SOON` 并置灰
- 单集补下载、一键「下载缺失的 N 集」
- 分辨率可选 自动 / 1080P / 720P

### 新增：文件名格式 `剧名S季E集数`

- 例：`持械入宋S01E010.mp4`；老模板（`剧名 集数`）继续兼容
- 升级时只迁移「仍是老默认值」的用户配置，不覆盖用户自定义命名

### 修复

- **季号错位**：第一季剧名没有「第一季」后缀，从剧名解析季号会把第一季标成第 3 季；现改以接口分季表为准
- **封面不显示**：部分封面地址返回 403，改为优先使用可访问的封面源，并支持家族回退
- **卡片信息断行**：窄卡片下集数与体积压成一行
- **补下载无效**：本机无该季档案时会提示「请先解析一次」；现在会自动拉取在线分集并登记进档案

### 去上游化

- `appId` 改为 `io.github.nimalaoob.hongguo-drama`
- 片源包默认地址与镜像指向本仓库（上游作为最后兜底）
- 换用本仓库自己的 Ed25519 签名密钥对；新增 `scripts/gen-signing-keys.js`、`scripts/sign-source-pack.js`
- 应用内更新源、公告源指向 `nimalaoob`

## 平台状态

| 平台 | 8.6 附件 | 状态 |
|---|---|---|
| Windows x64 | `hongguo-downloader-8.6.0-win-x64-setup.exe`（161,950,341 B）<br>`hongguo-downloader-8.6.0-win-x64-portable.exe`（146,915,375 B）<br>`latest.yml` | 已上传；EXE **未签名** |
| macOS arm64 | — | **未构建、未发布** |
| macOS x64 | — | **未构建、未发布** |
| Linux x64 AppImage | — | **未构建、未发布** |
| 应用源码 ZIP | — | **未上传** |
| FFmpeg/x264 对应源码包 | — | **未上传** |
| SHA256SUMS.txt | — | **未上传** |

**附件总数 3 / 23**，未满足仓库 `AGENTS.md` 的四平台发行门禁，不得设 Latest、不得宣称四平台发行。

## 验证记录

本机（Linux x64）已执行：

- `npm run build:react` → EXIT=0（122 modules）
- `npm run lint` → 148 源文件 + 3 JSON 全通过
- `npm run test:source-pack` → 载荷与签名一致
- `node scripts/check-release-version.cjs` → PASS 4761 版本对
- `node scripts/check-windows-installer.cjs --config` → PASS
- `node scripts/check-season-naming.cjs` / `check-local-library.cjs` → 全 PASS
- `check-download-quality-integration.cjs` → 66/66
- `node --test server/*.test.cjs` → 25/25
- `node scripts/protocol-health.js` → 四层真实链路全绿（片源包验签、SDK 鉴权、内容密钥、CDN 取流）
- 已发布 setup.exe 远端 SHA-256 与 Release 正文公布值一致

**未验证**（本环境无法执行，不作通过结论）：

- Electron GUI 启动、真实播放、真实下载落盘（无 X display）
- Windows 安装／重装／升级（无 Windows 机器）
- macOS 签名、公证、Gatekeeper（无 macOS）
- 四平台打包

## 已知问题

- **未签名**：无代码签名证书，Windows SmartScreen 会拦一次。
- **SDK 播放器缺失**：`build/sdk-playback/` 只有 README，Windows SDK 播放器二进制未随源码包提供，**在线 HEVC 播放**可能受影响；本地文件播放不受影响。
- **仅 Windows**：macOS/Linux 用户请继续使用上游 v8.5，或自行从源码构建。
- **片源包 CDN 延迟**：新推送的片源包在 raw.githubusercontent / jsDelivr 上可能有几小时缓存延迟，应用有内置兜底包。

## 校验和

```
SHA-256
8828dab1b6dda984f7186172d25c925dd4245a5f74c0fc272899c66c635794a3  hongguo-downloader-8.6.0-win-x64-setup.exe
af5aecba2337c7218372afc451f00783478d9b022334a155adec9fb93147c66e  hongguo-downloader-8.6.0-win-x64-portable.exe
```

## 许可

GPL-3.0，与上游一致。源码完整公开在本仓库。仅供个人学习研究使用。
