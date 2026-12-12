# EmbyTracktv · 轻量自托管 Emby 多服观影仪表盘

[![Build and Push Docker Image](https://github.com/feimao999/EmbyTracktv/actions/workflows/docker.yml/badge.svg)](https://github.com/feimao999/EmbyTracktv/actions/workflows/docker.yml)

一个单容器、低内存占用、支持多用户与多台 Emby 汇聚的自托管观影记录与追更面板（无需 Emby 插件、无需 Emby Premiere、无需管理员权限即可接入外部 Emby）。

## 核心特性

- **单账号绑定多台 Emby（1 对 N）**：可同时接入本地 NAS Emby 与第 2 台/多台外部 Emby，系统通过 `TMDB / IMDB / TVDB ID` 自动跨服合并同一部剧集与电影的追更和观看记录。
- **Emby 端零改动**：默认使用 Emby 客户端登录接口（账号密码换取个人 `AccessToken`，不落盘密码），也兼容管理员 API Key 模式（强制指定单个 Emby 用户，不会混入全服记录）。
- **媒体库同步与动态显隐分离**：后台保留已同步媒体库的数据，在首页/历史/统计顶部可一键隐藏或恢复任意媒体库（如隐藏库 3 只看库 1、2），随时切回无需重新同步。
- **精准历史与二刷**：首次添加支持按 Emby 的 `LastPlayedDate` 还原历史日期；无日期的手动标记不会污染每日热力图；运行期间二刷会自动按实际观看时间追加记录。
- **多用户安全登录**：原生支持 **Authentik（通用 OIDC）** 与 **Google OIDC**（首次登录自动注册），并保留可关闭的本地账号登录兜底。
- **极简轻量 Docker 部署**：基于 `node:24-alpine` + 内置 SQLite（WAL 模式），无外部数据库容器；所有数据与本地缓存海报全部存放在 `./data` 目录，备份迁移只需复制该目录。

## Docker 快速部署（推荐：直接拉取 GHCR 预构建镜像）

> 本仓库已配置 GitHub Actions 自动构建 `linux/amd64` 与 `linux/arm64` 多架构镜像至 `ghcr.io/feimao999/embytracktv:latest`。

在你的 Docker 服务器上新建一个目录，只需放 `docker-compose.yml` 和 `.env` 两个文件即可（无需下载源码）：

```bash
mkdir -p embytracktv && cd embytracktv
curl -fsSL https://raw.githubusercontent.com/feimao999/EmbyTracktv/main/docker-compose.yml -o docker-compose.yml
curl -fsSL https://raw.githubusercontent.com/feimao999/EmbyTracktv/main/.env.example -o .env
```

按需编辑 `.env` 后一键启动：

```bash
docker compose pull
docker compose up -d
```

浏览器访问 `http://<服务器IP>:3080`：
- 若尚未配置 OIDC，首次注册的本地账号自动成为管理员；
- 登录后进入「设置」→「添加 Emby 服务器」，填地址与账号密码即可自动开始定时轮询同步。

### 或者：本地源码构建部署

```bash
git clone https://github.com/feimao999/EmbyTracktv.git
cd EmbyTracktv
cp .env.example .env
docker compose -f docker-compose.build.yml up -d --build
```

## 配置 Authentik / Google 登录（OIDC 自动注册）

> 确保 `.env` 中的 `PUBLIC_URL` 已改为你的实际访问地址（例如 `https://watch.example.com`）。

### Authentik 配置
1. 在 Authentik 后台新建 **OAuth2/OpenID Provider** 与 **Application**（假设 slug 为 `embytracktv`）。
2. Redirect URI 填写：
   ```text
   https://watch.example.com/api/auth/oidc/authentik/callback
   ```
3. 将 `Issuer`、`Client ID`、`Client Secret` 填入 `.env`：
   ```env
   OIDC_NAME=Authentik
   OIDC_ISSUER=https://auth.example.com/application/o/embytracktv
   OIDC_CLIENT_ID=...
   OIDC_CLIENT_SECRET=...
   ```
4. 重启容器：`docker compose up -d`。

### Google 登录配置
1. 在 Google Cloud Console 创建 OAuth 2.0 Web 客户端。
2. Authorized redirect URI 填写：
   ```text
   https://watch.example.com/api/auth/oidc/google/callback
   ```
3. 将 `GOOGLE_CLIENT_ID` 和 `GOOGLE_CLIENT_SECRET` 填入 `.env` 并重启容器。

配好 OIDC 并成功登录后，管理员可在网页「设置 → 管理员认证安全设置」里一键关闭本地密码登录。

## 备份与迁移

所有持久化内容（SQLite 数据库、自动生成的加密密钥、本地缓存海报）都在挂载目录 `./data` 中：

```bash
tar -czf embytracktv-backup.tar.gz ./data
```

将 `docker-compose.yml`、`.env` 与 `./data` 复制到新服务器，执行 `docker compose up -d` 即可完整恢复。
