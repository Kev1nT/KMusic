# KMusic 部署说明

## 当前状态（已部署）

- 项目目录：`/path/to/kmusic`
- 镜像：`kmusic:0.1.0`（约 481 MB，已内置网易云 API）
- 容器：仅 `kmusic` 一个
- 端口：`8090 → 8080`
- 访问：`http://<NAS-IP>:8090`
- 默认密码：`admin`（在 `.env` 修改 `ADMIN_PASSWORD` 后 `docker compose up -d`）
- 默认音乐目录：`/path/to/music`（容器内 `/music`）
- 数据目录：`/path/to/kmusic/data`

健康检查（2026-11-03 单容器验证）：

```bash
curl http://your-host:8090/api/health
# {"ok":true,"version":"0.1.0",...}
```

已迁移账号：QQ（Kian）、网易云（Kevin-T，VIP）、汽水（抖音扫码账号）。
三个平台搜索均在单容器内实测通过（QQ 30 条、网易云 30 条、汽水 30 条；合并搜索 90 条无报错）。

## 日常操作

```bash
cd /path/to/kmusic

docker compose ps          # 状态
docker compose logs -f kmusic
docker compose restart kmusic
docker compose down        # 停止
docker compose up -d       # 启动（已构建镜像时）
```

## 喜马拉雅（2026-11-09 接入）

新增平台 `ximalaya`，源码在 `server/src/providers/ximalaya/`，无需新增依赖，lock 文件未变。

重建并生效：

```bash
cd /path/to/kmusic
sudo docker compose up -d --build
```

生效后在「账号 → 添加账号 → 喜马拉雅」导入 Cookie（必须含 `1&_token`），
搜索页平台标签会出现「喜马拉雅」。

## Apple Music（2026-11-15 接入，原生实现）

kmusic **自带** Apple Music 下载能力，不依赖外部 amdl-web 服务：

- 引擎：`vendor/apple-music-dl`（zhaarey/apple-music-downloader 静态二进制，构建时 COPY 到 `/usr/local/bin/apple-music-dl`）
- 解密：`apple-wrapper` 容器（wrapper-lite，FairPlay key 服务，监听 127.0.0.1:12340）
- **网络方向（0.1.1 起反转）**：由 **kmusic 本体拥有网络命名空间**（`ports` / `dns` 都挂在 kmusic 上），`apple-wrapper` 用 `network_mode: service:kmusic` 反向加入，从而访问只绑回环的 12340。这样单独更新/重建 wrapper 时不会再把 kmusic 拖成 `Exited (255)`（旧版是 wrapper 当 owner，wrapper 一重建，kmusic 就报 `joining network namespace ... No such container` 起不来）。
- 8090→8080 的端口映射写在 kmusic 上

首次登录（已完成，token 缓存在 `apple-wrapper/mpl_db`）：
1. Apple ID / 密码写在 `.env` 的 `APPLE_ID` / `APPLE_PASSWORD`
2. 2FA 验证码写入 `apple-wrapper/2fa.txt` 后重启 wrapper
3. 成功后 wrapper 日志出现 `token cache loaded` + `listening on 127.0.0.1:12340`

已知坑：
- wrapper 的 `--host 0.0.0.0` 会导致服务模式初始化后退出，必须 `--host 127.0.0.1`（故 wrapper 与 kmusic 共享同一网络命名空间）
- 不要传 `--device-info` 参数（同样会让服务模式退出）
- docker 内网 DNS(127.0.0.11) 会导致 Apple 登录鉴权失败；`dns: 223.5.5.5 / 114.114.114.114` 配在 netns 所有者（现在的 kmusic）上，wrapper 共享生效

可配置项（设置页）：音质(alac/atmos/aac)、歌词粒度(逐字/逐句)、歌词格式(lrc/ttml)、内嵌/另存歌词、封面尺寸、storefront、wrapper 地址，以及 **ALAC / Atmos / AAC 三个独立落盘目录**。

在线播放（2026-11-15 追加）：
- 后端接口：`GET /api/apple/lyrics?trackId=`（wrapper 的 TTML 逐字歌词）、`POST /api/apple/prepare` + `GET /api/apple/prepare/status`（未缓存时用引擎下到 `/data/playcache`）、`GET /api/apple/stream?trackId=&t=<jwt>`（把缓存 m4a 转 FLAC 后流式返回，支持 Range）
- 鉴权：`<audio>` 不能带 Authorization，stream 允许 `?t=` 传 JWT（见 index.ts onRequest）
- 前端：`web/src/stores/player.ts`（播放/队列/上下首）+ `web/src/components/PlayerBar.vue`（迷你条 + 全屏仿 Apple Music 页）。播放页按 amll 官方 Vue playground（`packages/playground/vue/src/TestApp.vue`）落地：
- 背景 `BackgroundRender`（默认 MeshGradientRenderer，Apple Music 风格动态流体渐变；必须 `position:absolute;inset:0` 给尺寸）
- 歌词 `LyricPlayer`（`:lyric-lines` + `:current-time` + `:playing`，`mix-blend-mode:plus-lighter`，`@line-click` 点击跳转）
- 时间用 requestAnimationFrame 平滑推进（timeupdate 只有 ~4Hz，弹簧动画会顿）
- 歌词解析用官方 `@applemusic-like-lyrics/lyric` 的 parseTTML（返回 {lines}）；异常时本地 `web/src/lib/ttml.ts` 兜底映射

无损转 FLAC 默认开（appleConvertFlac），仅对 alac 产物转码，atmos 不动。

双下（2026-11-15 追加）：设置 `appleDualDownload=true`（默认）时，Apple 任务会对同一 URL 依次跑 `alac` 和 `atmos` 两遍引擎，各自的 config 目录不同 → 同时存在的两版分别落 Lossless / Atmos。某首没有 Atmos 时那一遍 0 产出、不算失败（任务备注提示"无可用全景声资源"）。实测 Taylor Swift - Anti-Hero：Lossless=ALAC 2ch 1.8Mbps / Atmos=E-AC-3 5.1 825kbps。

首页与交互（2026-11-15 追加）：
- 左侧菜单「Apple Music」→ 曲库首页（热门专辑/歌单/歌曲，支持搜索、30s 试听）
- 专辑/歌单详情复用专辑页；「全部下载」对 Apple 一次提交整张 URL（引擎一次下完）
- 「热门歌曲」列表可直接单曲下载；曲目封面悬停可试听

落盘：`/music/Apple/{Lossless,Atmos,AAC}/<Artist>/<Album>/NN. Song.m4a`（带完整 tag、内嵌逐字歌词、cover.jpg、.lrc）

## 重新构建## 重新构建

```bash
cd /path/to/kmusic
docker compose up -d --build
```

注意：本机 Docker 镜像代理（docker.fnnas.com）对 `node:24-alpine` 会返回 401，首次构建前需要先确保基础镜像存在：

```bash
docker pull node:24-alpine
```

（本机已经拉取过，正常增量重建不需要再拉。）

## 目录说明

- `./data`：`kmusic.db`、`secret.key`、临时文件；不要删 `secret.key`，否则账号 Cookie 无法解密
- `/path/to/music`：媒体库，Emby / Jellyfin 直接指向这里
- `DEPLOY.md`：本文件
- `docker-compose.yml`：Compose 定义（项目名 `kmusic`）

## 常见问题

- **8090 被占用**：修改 `docker-compose.yml` 的 `"8090:8080"`。
- **权限问题**：`.env` 中 `PUID/PGID` 改成 NAS 实际用户；音乐目录需要容器用户可写。
- **网易云无响应**：查看容器内日志 `data/netease-api.log`；内置 API 启动需要几秒。
- **汽水封面为空**：汽水接口需要抖音签名模板，当前由前端占位。
- **kmusic 起不来、`docker compose ps` 显示 `Exited (255)`**：`docker inspect kmusic` 或日志里若是
  `joining network namespace of container: No such container: <id>`，就是共享 netns 的引用失效（常见于
  wrapper 被单独重建 / 换镜像 / 非正常重启之后）。整项目重建一次即可恢复：

  ```bash
  cd /path/to/kmusic
  docker compose up -d
  ```

  **不要单独 `docker compose up -d apple-wrapper` 或 `docker rm` 其中一个却不动另一个**；改 wrapper 的
  配置/镜像后请整项目 `docker compose up -d`，让两个容器一起对齐 netns。开机/重启后也执行一次
  `docker compose up -d`（或用 systemd/cron 在 docker 就绪后自动跑），避免只起了 wrapper、kmusic 没跟上。
- **kmusic 的 `network_mode` 为什么是「kmusic 当 owner」**：见上文 Apple Music「网络方向」说明。主服务
  kmusic 拥有网络，辅助的 wrapper 加入它——这样最常被更新的 wrapper 重建时，主服务不受影响。

## 权限修复记录（2026-10-29）

首次部署时 `.env` 里 `PUID=982`，而媒体目录 `/path/to/music/music` 属主是 `root:root`、其他子目录属主是 `youruser:users`，容器用户没有写权限，下载在最后落盘时报：

```text
EACCES: permission denied, copyfile ... -> /music/music/...flac.part
```

已修复：

- `.env` 改为 `PUID=1000`、`PGID=1001`（对应 NAS 用户 `youruser:users`）
- 已把 `/path/to/music/{music,musicjw,kian,kx}` 递归 `chown 1000:1001`
- `kmusic` 已重建运行；重试一首失败任务成功写入 58MB FLAC

以后如果换账号下载目录，确保该目录属主是 `PUID:PGID`，或执行：

```bash
docker compose exec kmusic chown -R "$PUID:$PGID" /music
```

> 注意：账号里配置的下载目录是容器内路径。例如账号目录填 `/music/music`，实际落盘就是 `/path/to/music/music`，所以路径里会出现 `/music/music`，这是正常的。

## 音质降级策略（2026-10-29）

下载按 `Hi-Res → FLAC → 320K → 128K` 逐档尝试：

- 账号没有 Hi-Res 权益、但能拿到 FLAC 时，会自动下载 FLAC，不报错
- 某档只返回试听片段/无效音频时，会清理临时文件并继续降一档，而不是直接失败
- 任务记录的是**实际下载到的音质**（不会再拿 320K 冒充 Hi-Res）
- 所有档位都没有 URL 时，提示：「无版权/已下架/需单独购买，或账号没有对应音质权限」

注意：网易云部分歌曲（例如周杰伦《等你下课》）即使账号是 VIP，在网易云也没有任何可播地址，这是版权下架，不是 VIP 问题，换平台（QQ）可下载。

## 重复歌曲清理（2026-10-30）

媒体库页「查找重复」：

- 分组：歌手 + 标题 + 时长（±5 秒）+ 版本特征（Instrumental / Remix / Live / feat. / Explicit 等），避免误合并不同版本
- 同尺寸候选文件会计算 MD5，标记“MD5 相同”
- 自动按 `FLAC/DSF > WAV/APE > M4A > MP3` 排序，保留音质最好的一份
- 支持勾选多个文件删除，或「自动清理（保留最佳）」
- 默认移到 `data/trash/<时间戳>/`，也可选「彻底删除」

## 文件管理器 / 标签 / 转码（2026-10-30）

- 媒体库页签改成懒加载文件管理：进入不扫描，点击目录才调用 `/api/files/list`
- 文件操作：重命名、复制、移动、删除到回收站/彻底删除、新建目录
- 标签：单曲读取/写入 ffmpeg 元数据（标题/歌手/专辑/年份/音轨）
- 查缺：扫描目录下缺失 `year / lyric / cover / nfo`，自动从 QQ/网易云搜索匹配并补封面、歌词、NFO、标签
- 简繁：`/api/files/convert-names`（支持 s2t/t2s）与 `/api/files/convert-lyrics`（GB18030/BIG5/UTF-16 → UTF-8，可选简繁）
- 歌单导入：`POST /api/playlists/resolve` 支持 QQ/网易云/汽水链接或 ID

## 2026-10-30 交互与文件管理修复

- 站内弹窗：确认/输入/提示统一走 `web/src/components/DialogHost.vue`，不再使用浏览器原生弹窗
- 下拉框：`styles.css` 统一深色 `select/option` 样式，解决白底白字
- 加载反馈：全局顶部进度条（`GlobalLoadingBar`）+ 目录/查缺/刮削/导入等按钮 loading
- 查缺：按当前选中目录或当前打开目录执行，支持勾选 `标签 / 歌词 / 封面 / NFO`
- 汽水歌单：修正 `base_info.title`、`resource_cnt`、`owner_id`；登录过期时自动尝试刷新，无法刷新提示重新扫码

## 自动整理目录（2026-10-30）

文件管理器工具栏「整理」：

- 可对选中的文件/目录，或当前目录执行
- 目标根目录默认是当前目录，也可改成任意媒体库路径
- 命名规则默认取设置页模板，例如 `{artist}/{album}/{track:02d} - {title}`
- 先「预览」列出每条源路径 → 目标路径，确认后「开始整理」
- 不会覆盖已存在目标文件，冲突会单独统计
- 自动同步同目录 `.lrc`，并复制 `cover.jpg` / `album.nfo` 到新专辑目录
- 会更新媒体库索引并清理空的源目录

## 歌手分隔符说明（2026-10-30）

旧库里的 FLAC 标签经常是 `ARTIST=本兮;李魏西`（分号是标签层的多歌手分隔符），不是文件名里的 `&`。自动整理此前直接使用标签值，所以目录会变成 `本兮;李魏西`。

已修正整理逻辑：生成目标路径时把标签中的 `; / ；` 统一显示为 ` & `，例如：

```text
本兮&李魏西-那天午后 - 本兮;李魏西.flac
→ /music/other/本兮&李魏西/Run Away/02 - 本兮&李魏西-那天午后.flac
```

注意：这只影响**整理后的路径**，不会自动改写音频内的 `ARTIST` 标签；如果需要改标签，可在文件管理器选中该歌曲 →「标签」里编辑。

## 标题带歌手前缀的整理修正（2026-10-30）

部分老文件的 `TITLE` 标签是 `本兮&韦琪-超速度`（歌手名被写进了标题），即使模板是 `{artist}/{album}/{title} - {artist}`，歌曲名前面也会再次出现歌手。

整理时现在会去掉标题开头的歌手前缀（匹配完整合作歌手名或单个歌手名 + `- / – / — / :` 分隔符），预览结果：

```text
/music/other/本兮&韦琪/超速度/超速度 - 本兮&韦琪.flac
```

只影响整理后的路径，不修改音频标签。

## 账号登录态失效后的重新登录（2026-11-03）

账号卡片新增 **「重新登录」** 按钮：

- 会自动选中该账号对应的平台（QQ / 网易云 / 汽水）
- 直接打开扫码登录弹窗，重新扫码后按同一 `provider + uid` 更新原账号
- 保留原备注名、下载目录、默认下载账号设置
- 账号检测失败不再返回 401 把管理员踢下线，而是标记 `登录态失效` 并保留管理页面

汽水音乐登录态过期时，会先尝试 access-code 自动刷新；刷新失败再通过「重新登录」重新扫码。

## QQ 账号重复修复（2026-11-03）

QQ 的 `musicid` 是 19 位数字，直接 `JSON.parse` 会丢精度：

```text
1152921504735055032 → 1152921504735055000
```

导致扫码登录时 `provider + uid` 对不上，原账号被当成新账号插入。

已修复：

- QQ 扫码 / 微信扫码都从原始 JSON 文本中用正则提取精确 `musicid`
- 同一 QQ 号重新登录会更新原账号，不再新建
- 已把本次产生的重复账号合并回原账号，并迁移：
  - 订阅 `account_id`
  - 任务 `account_id`
  - `settings.downloadAccountId`
  - 原备注名、下载目录、默认下载账号

## 变更记录（CHANGELOG）

> 更新日志格式（2026-12-17 起）：只写「新增」「修复」两个小节，每条一句话简单描述，不写具体实现细节。

### 0.2.0（2026-12-17）

**新功能**
- **下载队列多选与批量停止**：任务页新增「多选」模式，每行复选框 + 整行点击选中，选中行高亮；
  顶部吸顶操作栏支持全选 / 只选进行中 / 已选计数。「停止下载」只作用于进行中任务，
  「清除记录」只作用于已结束任务（进行中提示先取消）。
  新增接口 `POST /api/tasks/cancel-batch`、`POST /api/tasks/delete-batch`，
  均对 ids 做类型校验、去重、非法值过滤，并返回跳过项及原因。
- **Apple Music 版权歌回退**（`appleFallback`，默认关）：主平台各音质均无可用地址时，
  按「歌名 + 艺人 + 时长」严格匹配 Apple Music，只下 ALAC 再转 FLAC。
  匹配器宁可匹配不到也不乱配：繁简归一、去括号附注后须完全相等，
  Live / 伴奏 / Remix 等版本标记不一致直接拒绝。
- **ALAC → FLAC 兼容降规格**（`appleFlacCompat`，默认开）：转码降为 16bit / 44.1kHz，
  兼容无法解码 24bit FLAC 的播放器。

**修复**
- **QQ**：兼容新版资料结构，通过 VipLogin 修复 VIP 与昵称头像获取；
  下载失败时按歌曲详情区分 VIP / 付费 / 下架 / 受限原因。
- **网易云**：`/song/url/v1` 显式使用 weapi 加密，规避 -460 风控。
- **汽水**：播放信息缺失时按歌名 + 歌手走 `/search/` 恢复音源；
  按抖音图片字段拼出封面地址并用于刮削补缺；取真实头像。
- **任务队列**：接口优先返回进行中任务，启动时恢复全部进行中任务。
- **账号头像**：Apple / 汽水缺头像时使用本地默认图标。
- **版本号**：`config.version` 改为从 `package.json` 读取，不再硬编码
  （此前 `/api/health` 一直上报旧版本，发版后无法据此判断实际版本）。

### 0.1.1（2026-12-14）
- 修复：`apple-wrapper` 被单独重建 / 换镜像 / 非正常重启后，`kmusic` 报
  `joining network namespace of container: No such container` 并以 `Exited (255)` 起不来的问题。
- 方案：网络命名空间所有者由 `apple-wrapper` 反转为 `kmusic`（`ports` / `dns` 挂到 kmusic，
  `apple-wrapper` 用 `network_mode: service:kmusic` 加入）。主服务不再受 wrapper 生命周期影响。
- `apple-wrapper` 的 `restart` 由 `on-failure:3` 改为 `unless-stopped`，与 kmusic 一致。
- DEPLOY.md 增补该故障的排查与「整项目 `docker compose up -d`」的操作约定。

### 0.1.0
- 首版：QQ / 网易云 / 汽水 / 喜马拉雅 / Apple Music 搜索下载、刮削、在线播放。

### 0.3.0（2026-12-17）

**新平台**
- **酷我音乐**（`kuwo`）：免登录全功能。搜索/专辑/艺人、FLAC/320K/128K 取链、
  歌词（自家接口不稳定时走 LRCLIB 兜底）。
- **咪咕音乐**（`migu`）：免登录。搜索/专辑/艺人、免费曲目可取链（VIP 曲目自动降级）、
  歌词（搜索结果自带 lyricUrl）。
- **酷狗音乐**（`kugou`）：搜索/专辑/艺人/歌词免登录可用；
  **取播放直链必须登录**（酷狗匿名直链已失效，需在账号页导入 Cookie 拿 token/userid）。

**前端**
- 新增 `web/src/lib/providers.ts` 统一平台元数据（名称/品牌色/登录方式/是否支持专辑艺人），
  搜索页与账号页的平台列表改为由它动态生成，不再散落硬编码。
- `TrackList` 平台徽标改用品牌色动态渲染，修复新平台被误显示成「汽水」的问题。

**已知限制**
- 酷我搜索接口不返回专辑封面，用艺人图兜底，缺失时由跨平台刮削补全。
- 酷狗未登录时下载会明确提示「需要登录酷狗」，不会误报为「无版权」。

### 0.4.0（2026-12-17）

**扫码登录**
- 酷我 / 咪咕 / 酷狗 三家新平台接入扫码登录，交互与其他平台一致（`POST /api/accounts/<p>/qr` + `GET /api/accounts/<p>/qr/:key` 轮询）。
- 酷我：`i.kuwo.cn/qrlogin/*`（token → qrcode/pc/<token> → check / checkScan / checkCancel）。
- 咪咕：`passport.migu.cn/api/qrcWeb/qrcLogin` → `qrcquery`（2000 成功拿 token）→ 换 Cookie → queryUserInfo。
- 酷狗：先 `r_register_dev` 设备注册拿 dfid（AES+RSA+android 签名）→ `login-user.kugou.com/v2/qrcode`（web 签名）→ `get_userinfo_qrcode`（status 4 拿 token/userid）。
- 三家账号页的登录方式由 `login: 'none'/'cookie'` 统一改为 `'qr'`，与 QQ/网易云一样只显示扫码 tab。
- 三家的昵称/头像/uid 从扫码回包写入账号；`getProfile` 同步改为读 cookie / 调 queryUserInfo。

### 0.4.1（2026-12-17）

- 酷狗未登录下载提示改为「请先在账号页扫码登录酷狗（或导入 Cookie）」。

### 0.5.0（2026-12-17）

**下载页筛选**
- 下载队列（任务中心）新增筛选：**平台**（按当前任务里出现过的平台动态生成，带数量）、**音质**（Hi-Res 24bit / 无损 FLAC / 320K / 128K / 自动，带数量）、**关键词**（歌名 / 歌手 / 专辑，大小写不敏感）。
- 与原有状态分段（全部 / 进行中 / 已完成 / 失败）叠加生效；有筛选时显示「清空筛选」按钮和「共 N 条 · 当前显示 M 条」。
- 筛选条件变化时清空多选选中，避免选到看不见的任务。

### 0.6.0（2026-12-17）

**新增**
- 主平台下载失败时，自动到其他平台搜索同名同歌手曲目兜底下载。
- 所有平台均失败时，提示已尝试的平台及原因。

**修复**
- 修复 QQ 音乐搜索无结果的问题。
- 修复合并搜索未包含酷我 / 咪咕 / 酷狗的问题。

### 0.7.0（2026-12-17）

**新增**
- 移动端底部导航改为悬浮胶囊：左侧首页 / 歌单 / 下载 / 设置，右侧搜索圆球。
- 向下滚动时左侧胶囊收起为首页圆球，向上滚或回顶时展开。

**修复**
- 无

### 0.7.1（2026-12-17）

**新增**
- 无

**修复**
- 优化移动端底部胶囊滚动收起的响应。

### 0.8.0（2026-12-17）

**新增**
- 支持深色 / 浅色 / 跟随系统三种外观，顶栏一键切换，设置页可固定选择。
- 桌面端改为左侧导航与顶栏连成一体、右侧内容独立圆角卡片的布局。
- 移动端底部导航改为悬浮胶囊，含首页、歌单、下载、媒体库、Apple Music、设置，右侧为搜索圆球。

**修复**
- 移动端底部导航不再遮挡设置页的保存按钮。
- 统一下载、搜索、设置等页面的按钮与卡片样式，移除彩色光晕与渐变按钮。

### 0.9.0（2026-12-17）

**新增**
- 深色与浅色主题按 Apple 设计规范整体重做。
- 新增项目 Logo，用于顶栏、登录页与浏览器图标。

**修复**
- 修复浅色模式下侧边栏选中图标、筛选选中态和账号标签看不清的问题。
- 修复顶部 Logo 与页面标题未放在一起、大小不合适的问题。
- 修复内容卡片与外壳背景同色、没有层次的问题。

### 0.10.0（2026-12-17）

**新增**
- 新增 Spotify 支持：搜索、专辑、艺人、歌单，无账号即可导入歌单。
- 新增酷狗音乐概念版平台，支持概念版扫码登录后播放。
- 新增个人中心，可修改头像、昵称、登录账号与密码。
- 设置页新增「关于」，显示版本信息与免责声明。

**修复**
- 修复咪咕音乐扫码确认后取不到账号、登录不上的问题。
- 修复账号登录弹窗里平台名称竖排换行、弹窗过窄的问题。

### 0.11.0（2026-12-17）

**新增**
- 新增企业微信推送，下载完成、下载失败和订阅更新可发送到企业微信。
- 设置页新增「通知推送」，可配置企业应用信息、通知事件并发送测试消息。
- 微信扫码登录的 QQ 账号在账号页标识为微信。

**修复**
- 修复移动端设置页横向滚动、内容被裁切的问题。
- 修复移动端设置页底部保存按钮遮挡内容的问题。

### 0.11.1（2026-12-18）

**新增**
- 下载队列任务卡片新增平台标签，显示在音质标签前面。

**修复**
- 无

### 0.11.2（2026-12-18）

**新增**
- 首页快捷入口卡片改为液体丝绸流光样式，支持深色与浅色模式。

**修复**
- 无
