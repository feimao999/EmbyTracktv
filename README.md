<p align="center">
  <img src="web/public/favicon.svg" alt="EmbyTracktv Logo" width="72" height="72" />
</p>

# EmbyTracktv · 轻量自托管 Emby 多服观影仪表盘

[![Build and Push Docker Image](https://github.com/feimao999/EmbyTracktv/actions/workflows/docker.yml/badge.svg)](https://github.com/feimao999/EmbyTracktv/actions/workflows/docker.yml)

一个单容器、低内存占用、支持多用户与多台 Emby 汇聚的自托管观影记录与追更面板（无需 Emby 插件、无需 Emby Premiere、无需管理员权限即可接入外部 Emby）。

## 核心特性

- **单账号绑定多台 Emby（1 对 N）**：可同时接入本地 NAS Emby 与第 2 台/多台外部 Emby，系统通过 `TMDB / IMDB / TVDB ID` 自动跨服合并同一部剧集与电影的追更和观看记录。
- **Emby 端零改动**：支持「账号密码」换取个人 `AccessToken`（不落盘明文密码），也兼容「EMBY API KEY」模式（强制指定单个 Emby 用户）。
- **纯净首页 & 最新入库**：概览页展示核心统计、正在追更与继续观看（原生最近观看倒序，最多 12 部）、最新入库（最多 12 部）与最近观影记录（最多 10 条），海报画面纯净无多余角标。
- **12 个月年度热力日历 + 16:9 剧照历史流**：观影历史页内置 12 个月完整日历墙（保留热力颜色深浅、支持年份切换，手机端横向滑动并默认定位本月），点击任意一天即可筛选当日观看记录，搭配 16:9 剧集剧照卡片流。
- **丰富观影统计维度**：包含个人观影纪录（最长连续天数、最肝的一天、活跃日均、二刷累计）、星期与 24 小时观影习惯柱状图、月度趋势、作品发行年代分布以及支持「按集数 / 按时长」切换的常看剧集 Top 10。
- **只记录真实新观影，不污染数据**：绑定 Emby 时仅建立基线，不再导入 Emby 里缺少日期的旧标记；绑定后每次新看完与二刷都会按真实日期自动记录。
- **后台可视化配置 Authentik / Google OIDC & 角色权限**：
  - 全新部署仅允许创建 1 个本地管理员兜底账号，之后不再开放本地注册；
  - 管理员可在网页后台随时配置 **Authentik** 与 **Google** 登录及独立的「允许新用户注册」开关、调整全站轮询间隔（默认 10 分钟）、授权管理员或彻底删除用户及其全部记录；
  - 本地管理员登录开关仅通过 Docker Compose 环境变量 `ALLOW_LOCAL_AUTH` 控制，本地管理员不可撤销权限也不可删除；**每次重启容器会自动清空全部历史登录会话**，确保权限变更或禁用本地登录后所有浏览器立即退出并需重新登录。
- **极简轻量 Docker 部署**：基于 `node:24-alpine` + 内置 SQLite（WAL 模式），无外部数据库容器；所有数据与缓存图片存放在 `./data` 目录。

---

## Docker Compose 一键部署

在 Docker 服务器（或 Dockge / Portainer / 群晖 / 飞牛）中使用以下 `docker-compose.yml`：

```yaml
services:
  embytracktv:
    image: ghcr.io/feimao999/embytracktv:latest
    container_name: embytracktv
    restart: unless-stopped
    ports:
      - "3080:3080"
    volumes:
      - ./data:/app/data
    environment:
      - TZ=Asia/Shanghai
      - DATA_DIR=/app/data
      # 外部访问地址（配置 Authentik / Google 时请填真实访问域名，末尾不要加 /）
      - PUBLIC_URL=https://track.example.com
      # 本地管理员账号密码登录开关（仅由 Compose 控制；授权 OIDC 管理员后可改为 false 禁用）
      - ALLOW_LOCAL_AUTH=true
      # 可选：Emby 缺图时的 TMDB 兜底 Key
      - TMDB_API_KEY=
```

启动与更新：

```bash
docker compose pull && docker compose up -d
```

---

## 教程：如何接入 Authentik 与 Google 登录

> **前置准备**：请务必先在 `docker-compose.yml` 中把 `PUBLIC_URL` 改成你实际访问 EmbyTracktv 的地址（例如 `https://track.example.com`，末尾不要带 `/`），然后重启容器。EmbyTracktv 会自动据此生成回调地址（Redirect URI）。

### 一、配置 Authentik（推荐自建家庭/小圈子使用）

#### 第 1 步：在 Authentik 中创建 OAuth2 / OpenID Provider
1. 登录你的 Authentik 管理后台（Admin Interface）。
2. 左侧菜单进入 **Applications（应用程序） → Providers（提供者）**，点击 **Create（创建）**。
3. 选择 **OAuth2/OpenID Provider**，点击 Next。
4. 按下面填写关键字段：
   - **Name**：例如 `EmbyTracktv`
   - **Authentication flow**：选择你常用的登录流（如 `default-authentication-flow`）
   - **Authorization flow**：选择授权流（推荐 `default-provider-authorization-implicit-consent`，免每次弹窗确认）
   - **Client type**：选择 **Confidential**
   - **Client ID** 和 **Client Secret**：Authentik 会自动生成，**复制保存备用**
   - **Redirect URIs / Origins (RegEx)**：选择 Strict（严格匹配），填入：
     ```text
     https://你的域名/api/auth/oidc/authentik/callback
     ```
     > 可直接去 EmbyTracktv「设置 → 管理员设置 · OIDC 登录与注册控制 → 修改配置」里一键复制准确地址。
   - **Signing Key**：选择一个签名密钥（如 `authentik Self-signed Certificate`），**不要留空**，否则无法签发 ID Token。
5. 点击 **Finish** 保存。

#### 第 2 步：在 Authentik 中创建 Application 并绑定 Provider
1. 左侧菜单进入 **Applications → Applications**，点击 **Create**。
2. 填写：
   - **Name**：`EmbyTracktv`
   - **Slug**：`embytracktv`（这个 slug 会出现在 Issuer URL 里）
   - **Provider**：选择刚刚创建的 `EmbyTracktv` Provider
   - **Launch URL**（可选）：填你的 `PUBLIC_URL`（如 `https://track.example.com`）
3. 点击 **Create** 完成。
4. 回到刚才创建的 Provider 详情页，复制 **OpenID Configuration Issuer**（形如 `https://auth.example.com/application/o/embytracktv/`，粘贴到 EmbyTracktv 时末尾带不带 `/` 均可）。

#### 第 3 步：在 EmbyTracktv 后台填入配置
1. 用初始本地管理员登录 EmbyTracktv，进入 **设置 → 管理员设置 · OIDC 登录与注册控制 → 点击「修改配置」**。
2. 在 **Authentik（通用 OIDC）** 卡片中：
   - 勾选 **启用登录**；
   - 按需勾选 **允许新用户自动注册**（Authentik 通常只有自己人账号，建议开启）；
   - **Issuer URL**：填入上一步复制的 Issuer 地址（例如 `https://auth.example.com/application/o/embytracktv`）；
   - **Client ID / Client Secret**：填入第 1 步保存的值；
   - **Scopes**：保持默认 `openid profile email`。
3. 点击 **保存配置**，立即生效，无需重启容器！

---

### 二、配置 Google 账号登录

#### 第 1 步：在 Google Cloud Console 创建 OAuth 客户端
1. 打开 [Google Cloud Console](https://console.cloud.google.com/)，新建或选择一个项目。
2. 左侧菜单进入 **API 和服务（APIs & Services） → OAuth 同意屏幕（OAuth consent screen）**（新版界面叫 **Google Auth Platform**）：
   - 如果还没配置过，按引导填写应用名称（如 `EmbyTracktv`）、用户支持邮箱、开发者联系邮箱；
   - 受众类型（Audience）选 **外部（External）**；
   - 若处于「测试（Testing）」状态，请在 **测试用户（Test users）** 里把允许登录的 Gmail 地址加进去（这样既不用通过 Google 审核，又能防止外人登录）。
3. 左侧进入 **凭据（Credentials） → 创建凭据 → OAuth 客户端 ID（OAuth client ID）**：
   - **应用类型（Application type）**：选择 **Web 应用（Web application）**
   - **名称**：`EmbyTracktv`
   - **已获授权的重定向 URI（Authorized redirect URIs）**：点击添加，填入：
     ```text
     https://你的域名/api/auth/oidc/google/callback
     ```
     > ⚠️ 注意：Google 要求生产环境回调地址必须使用 `https://`（本地测试除外），且与 `PUBLIC_URL` 严格一致。
4. 点击 **创建**，复制弹窗中生成的 **客户端 ID（Client ID）** 和 **客户端密钥（Client Secret）**。

#### 第 2 步：在 EmbyTracktv 后台填入配置
1. 登录 EmbyTracktv，进入 **设置 → 管理员设置 · OIDC 登录与注册控制 → 点击「修改配置」**。
2. 在 **Google 登录** 卡片中：
   - 勾选 **启用登录**；
   - **允许新用户注册**：
     - 如果你是**首次用 Google 登录建号**，先临时勾选此项，登录完成后立刻回来取消勾选；
     - 公网部署强烈建议平时保持**关闭**，防止任何陌生 Google 账号注册。
   - 填入上一步获取的 **Client ID** 和 **Client Secret**。
3. 点击 **保存配置**，退出登录后即可在登录页看到 Google 登录按钮。

---

### 三、推荐安全收尾：把自己的 OIDC 账号设为管理员并禁用本地登录

1. 用你的 **Authentik** 或 **Google** 账号登录一次 EmbyTracktv（此时它是普通用户）。
2. 切回本地管理员账号，进入 **设置 → 用户与管理员权限管理**，把你的 Authentik / Google 账号点击 **「设为管理员」**。
3. 退出登录，用你的 Authentik / Google 账号重新登录，确认能正常看到「管理员设置」。
4. 修改 `docker-compose.yml` 中的：
   ```yaml
   - ALLOW_LOCAL_AUTH=false
   ```
   重新 `docker compose up -d` 后，系统会清空全部历史登录会话，登录页将不再显示本地账号密码输入框，且在「用户与管理员权限管理」中本地管理员一行会显示 **`已禁用`** 状态标识。
   > 日后若 OIDC 临时故障需要应急登录，只需改回 `ALLOW_LOCAL_AUTH=true` 重启容器即可恢复。

---

### 四、忘记本地管理员账号 / 密码（或误删后恢复）

如果忘记了本地管理员的用户名或密码（或者在旧版本中误删了本地管理员），只需通过 Dockge / `docker-compose.yml` 临时加入环境变量即可一键重置，无需清空 `./data` 数据：

1. 编辑 `docker-compose.yml`，确保 `ALLOW_LOCAL_AUTH=true`，并临时增加重置环境变量：
   ```yaml
   environment:
     - ALLOW_LOCAL_AUTH=true
     # 临时设置：至少 6 位，容器启动时会自动重置本地管理员密码（若本地管理员不存在则自动重建）
     - RESET_LOCAL_ADMIN_PASSWORD=你的新密码
     # 可选：同时指定/修改本地管理员用户名（不填则保持原用户名，重建时默认为 admin）
     # - RESET_LOCAL_ADMIN_USERNAME=admin
   ```
2. 保存并重启容器（`docker compose up -d`）。
3. 查看容器日志，会明确打印重置结果以及当前本地管理员用户名，例如：
   ```text
   [INFO] [auth] 已通过环境变量重置本地管理员密码，当前用户名: admin（登录成功后请尽快从 docker-compose.yml 移除 RESET_LOCAL_ADMIN_PASSWORD）
   ```
4. 使用该用户名和新密码登录成功后，**请立即从 `docker-compose.yml` 中删除 `RESET_LOCAL_ADMIN_PASSWORD`（以及 `RESET_LOCAL_ADMIN_USERNAME`）并保存重启**，避免每次启动都重复重置。
