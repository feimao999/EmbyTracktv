# EmbyTracktv · 轻量自托管 Emby 多服观影仪表盘

[![Build and Push Docker Image](https://github.com/feimao999/EmbyTracktv/actions/workflows/docker.yml/badge.svg)](https://github.com/feimao999/EmbyTracktv/actions/workflows/docker.yml)

一个单容器、低内存占用、支持多用户与多台 Emby 汇聚的自托管观影记录与追更面板（无需 Emby 插件、无需 Emby Premiere、无需管理员权限即可接入外部 Emby）。

## 核心特性

- **单账号绑定多台 Emby（1 对 N）**：可同时接入本地 NAS Emby 与第 2 台/多台外部 Emby，系统通过 `TMDB / IMDB / TVDB ID` 自动跨服合并同一部剧集与电影的追更和观看记录。
- **Emby 端零改动**：默认使用「账号密码」向 Emby 换取个人 `AccessToken`（不落盘明文密码），也兼容「EMBY API KEY」模式（强制指定单个 Emby 用户）。
- **日历滑条 + 16:9 横版剧照历史流**：观影历史页支持按周左右切换、点击日期定位，以 16:9 剧集横版剧照/海报卡片流直观浏览每天看了什么（默认优先使用 Emby 自带剧照与海报，缺图时可选用 `TMDB_API_KEY` 兜底）。
- **媒体库同步与动态显隐分离**：后台保留已同步媒体库的数据，在首页/历史/统计顶部可一键隐藏或恢复任意媒体库（如隐藏库 3 只看库 1、2），随时切回无需重新同步。
- **精准历史与二刷**：首次添加支持按 Emby 的 `LastPlayedDate` 还原历史日期；无日期的手动标记不会污染每日热力图；运行期间二刷会自动按实际观看时间追加记录。
- **后台可视化配置 Authentik / Google OIDC & 角色权限**：
  - 全新部署仅允许创建 1 个本地管理员兜底账号，之后不再开放本地注册；
  - 在「管理员设置」里直接可视化配置 **Authentik** 和 **Google** 登录，且两者均配有独立的**「允许新用户注册」防公网乱注册开关**；
  - 新通过 OIDC 登录的用户默认为普通账号，管理员可在用户列表中手动授权提升为管理员，随后可一键关闭本地管理员登录。
- **极简轻量 Docker 部署**：基于 `node:24-alpine` + 内置 SQLite（WAL 模式），无外部数据库容器；所有数据与缓存海报全部存放在 `./data` 目录，备份迁移只需复制该目录。

## Docker Compose 一键部署

在 Docker 服务器（或 Portainer / Dockge / 群晖 / 飞牛）中直接使用以下 `docker-compose.yml`：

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
      - PUBLIC_URL=http://192.168.1.10:3080
      - SYNC_INTERVAL_MINUTES=60
      - ALLOW_LOCAL_AUTH=true
      # 可选：Emby 缺图时的 TMDB 兜底 Key
      - TMDB_API_KEY=
```

启动与更新：

```bash
docker compose pull && docker compose up -d
```

## 首次使用与配置 Authentik / Google

1. 浏览器访问 `http://<服务器IP>:3080`，创建第一个本地管理员兜底账号（如 `admin`）。
2. 进入「设置 → 管理员设置 · OIDC 登录与注册控制」：
   - 填写 Authentik 的 Issuer、Client ID、Client Secret（回调地址页面已自动生成，直接复制填到 Authentik 即可），打开「启用登录」与按需开启「允许新用户自动注册」。
   - 如需 Google 登录，同理填写 Google Client ID 与 Secret（公网部署建议关闭「允许新用户注册」防止陌生人注册）。
3. 用你的 Authentik / Google 账号登录一次后，回到本地管理员账号的「设置 → 用户与管理员权限管理」，把你的 OIDC 账号点一下「设为管理员」，随后即可安全关闭「允许本地管理员账号密码登录」。
