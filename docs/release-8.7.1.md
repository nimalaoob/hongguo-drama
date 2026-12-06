# 8.7.1 维护补丁发行记录

状态：**维护补丁（Windows x64）**，未达仓库四平台发行门禁（macOS / Linux 仍未构建）。
公开版本 `8.7.1`，内部版本 `8.7.1`，桌面构建 `8.7.2`，发布仓库 `nimalaoob/hongguo-drama`。

## 为什么要发这个补丁

8.7（`v8.7`，`f83e81d`）发布之后，有三笔提交进了 `main` 但从没被打进任何安装包：

| 提交 | 内容 |
|---|---|
| `aa3ca9e` | 分季目录 `/剧名/Season NN/`、`poster.jpg` 封面、下载管理按剧聚合 |
| `8664b82` | 按剧卡片的分集详情一次只并发拉 3 部 |
| `3e3fbec` | 未显式传季号时按剧名推断季，避免 S7 的集落到 Season 01 |

v8.7 的 exe 由 `fd88886` 构建，Docker 镜像由 `511678b` 构建，三者都早于上面三笔提交。
所以 8.7.1 的唯一目的就是**把这三项真正交付出去**，不夹带其他功能改动。

## 本轮变化（8.7 → 8.7.1）

### 分季目录

下载目录统一为：

```
剧名/
  Season 01/剧名_S01E001.mp4
  Season 02/剧名_S02E001.mp4
```

- 剧名自动剥掉「第 N 季」「Season N」后缀，多季共用同一个剧目录
- 旧平铺布局 `剧名-剧号` 仍能被识别，不会让老用户丢档
- 第三方源在剧名外加平台层，重名剧才追加 `-<hash12>`

### 封面固定命名

- JPEG 封面存成 `poster.jpg`，PNG / WebP 保留真实后缀（硬改后缀会让刮削器误判）
- 放在剧根目录，不再受 `download_metadata` 开关控制，默认就存
- 封面失败只写 `task.metadataWarning`，不阻断视频下载
- `tvshow.nfo` / `简介.txt` 只在剧根没有 `tvshow.nfo` 时才调 `prepareNasExport`——
  多季共用剧名目录时，它的「剧号唯一」校验会把第二季误判为别人的目录

### 下载管理按剧聚合

- 默认视图从「逐集」改为「按剧」：卡片显示封面、剧名、`已下/总集`、`缺 N 集`、进度条
- 点开按季列出缺失集号，一键「补齐本季」，自动跳过锁定集
- 分集详情走 `get-local-library-detail`，每季一次，**一次只并发拉 3 部**

### 版本号规则变更

历史规则是「公开两段 + 内部 `.0`」（`8.6` / `8.6.0`）。本次起允许维护补丁号：

- 公开版本 `X.Y.Z`（Z>0）用于同一个小版本内的修复，不再为纯修复开新小版本
- 桌面构建号继续比公开版本多一位（`8.7.1` → 构建 `8.7.2`）
- `check-release-version.cjs` 的正则从 `^\d+\.\d+\.0$` 放宽为 `^\d+\.\d+(?:\.\d+)?$`，
  并补了 `v8.7.1` 的等价性与降级断言（`v8.7.0` 不应被 8.7.1 视为可升级）

## 平台状态

| 平台 | 附件 | 状态 |
|---|---|---|
| Windows x64 | `hongguo-downloader-8.7.1-win-x64-setup.exe`<br>`hongguo-downloader-8.7.1-win-x64.zip`<br>`latest.yml` / `*.blockmap`<br>对应媒体源码 / `WINDOWS-SHA256SUMS.txt` | 由 Actions 构建并验收 |
| Docker amd64 | `chensict/hongguo-drama:8.7.1` / `:latest` | 由 Actions 推送 Docker Hub |
| macOS arm64 / x64 | — | **未发布**，需 macOS 本机构建 + 签名公证 |
| Linux x64 | — | **未发布** |

Windows 构建沿用 `skip_playback=true`：托管 CI 出口被上游限流，真实取源必失败。
打包、安装、同版本重装、8.7 → 8.7.1 升级继承、启动冒烟照常执行。

## 验证记录

| 项目 | 结果 |
|---|---|
| 版本门禁 `check-release-version` | PASS 5041 组 |
| 发行配置 `check-windows-installer --config` | PASS |
| 下载安全 `check-download-safety` | PASS（132 → 133 项，含多季目录断言） |
| 下载管理 `check-download-manager` | 25/25 |
| NAS 导出 `check-nas-export` | 16/16 |
| 取源路由 `check-source-routing` | 4/4 |
| Windows 候选 run | `47632533387` success（打包 / 安装 / 同版本重装 / 8.7→8.7.1 升级继承 / 启动冒烟） |
| Docker 候选 run | `47632558627` success |
| 冻结源码 | `17a6d665879b4ffa73fb71eeab3aeae58057254a` |
| Release | ID `471061834`，10 份附件，已公开并设 Latest |
| Windows SHA256 | 9 份全部与 `WINDOWS-SHA256SUMS.txt` 一致 |
| 匿名下载核验 | setup.exe / zip / latest.yml 均 200；setup.exe SHA256 `10a99fda…` 与公布值一致 |
| Docker digest | `sha256:548f8776fd17280dc3bd17a257a958eb85de3cb413f6f16da5e27d0ec1698291`，`8.7.1` / `latest` 同一 digest |

已知基线失败两项，与本次无关：

- `src/native/download-temporary.test.cjs` — Node 26 的 FileHandle GC 报错（CI 用 Node 22 通过）
- `scripts/check-player-online-quality.cjs` — 画质阶梯只到 1080p→720p，缺 `auto`（E-4，接管前即失败，需真机验证）

## 已知限制

- 真实片源搜索 / 下载 / 合并未在 CI 中执行，需在目标主机上验证
- Windows EXE 未签名
- 8.7.0 → 8.7.1 的应用内自动更新走 `latest.yml`；便携版仍需手动替换

## 许可

GPL-3.0，与上游 `jackotom/hongguo-drama` 一致。
