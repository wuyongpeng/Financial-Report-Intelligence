# 财报智析台 V1：单 VM 部署

这是一个可单机交付的 V1：网页、增量采集 Worker 和本地 PDF 归档运行在同一台虚机上；PostgreSQL 复用宿主机已有实例上的独立库 `financial_report`（用户 `finance_app`），默认 compose 不再启动自带 Postgres，也不映射宿主机 5432。PDF 保存在虚机的 `data/reports` 目录。

## 架构

```
交易所 / 巨潮公告 → worker（每 10 分钟） → PostgreSQL + VM 本地 PDF
                                                ↓
                                           Next.js Web → Caddy :80
```

- 公告发现：上交所、深交所为主源，巨潮为交叉兜底；按公告 ID 与逻辑 ID 去重，已入库公告跳过。
- 下载策略：低频小批量、明确 `User-Agent` 和来源页 `Referer`；默认每次最多下载 2 份、解析 1 份，源页/PDF 之间有可配置暂停（`PAGE_PAUSE_MS` / `DOWNLOAD_PAUSE_MS`），三源顺序拉取；不绕过验证码或访问控制。遇到失败会记录，下一轮再试。
- 短链详情：`/[六位代码]`（如 `/300750`），仍兼容 `/?code=`。
- 解析：PDF 文本/表格解析后以规则提取营收、归母净利润、EPS、ROE，数值、字段名和页码存库。
- 存储：数据库通过 `.env` 的 `DATABASE_URL` 连接已有 Postgres 上的 `financial_report`（角色 `finance_app`，勿写入其他项目库）。PDF 在 `data/reports`，app/worker 共享运行时状态在 `data/runtime`（挂到容器 `/app/.data`）。

产品与评测文档见 `/docs`（手动访问；首页无入口），对外四篇：

- [产品介绍](docs/产品介绍.md)
- [设计理念](docs/设计理念.md)
- [财报分析说明](docs/财报分析说明.md)（含指标联动 v1；扩展目录见 `docs/_archive/`）
- [技术架构](docs/技术架构.md)

`docs/功能评测.md`、`docs/用户调研.md` 仍保留在仓库，但不进入 `/docs` 公开目录。

历史与内部材料归档在 [docs/_archive/](docs/_archive/)，不进入对外列表。

## 在 Ubuntu VM 启动

前提：安装 Docker Engine 和 Docker Compose Plugin，并在云安全组/防火墙放行 TCP 80、443。

```bash
git clone git@github.com:wuyongpeng/Financial-Report-Intelligence.git
cd Financial-Report-Intelligence
cp .env.example .env
```

编辑 `.env`，至少设置 `DATABASE_URL`（指向已有实例上的 `financial_report` / `finance_app`）、`INTERNAL_INGEST_TOKEN`、`APP_USERNAME`、`APP_PASSWORD`、`APP_SESSION_SECRET`、`ADMIN_PASSWD` 和 `ADMIN_SESSION_SECRET` 为长随机值。

共用已有 Postgres 时（推荐，默认 compose 不再启动 `db` 服务）：

```bash
# 1) 仅创建 financial_report + finance_app（需要超级用户；勿动其他库）
psql "postgresql://postgres@127.0.0.1:5432/postgres" -v ON_ERROR_STOP=1   -v finance_app_password='REPLACE_WITH_LONG_RANDOM'   -f scripts/provision-shared-db.sql

# 2) 只向 financial_report 导入结构（不会自动跑 docker-entrypoint-initdb.d）
export DATABASE_URL='postgresql://finance_app:REPLACE_WITH_LONG_RANDOM@127.0.0.1:5432/financial_report'
./scripts/import-financial-report-schema.sh
```

随后启动 app/worker/caddy（不要 `docker compose down -v`）：

```bash
mkdir -p data/reports data/runtime
docker compose up -d --build
docker compose ps
docker compose logs -f worker
```

本地开发仍可用 `npm run local:db` 起本机临时 Postgres（端口 55432，不参与默认部署）。

首次 Worker 启动会写入 50 家绿色通道公司和官方公告元数据，再进行本轮发现、下载与解析。当前快照包含 50 家公司的 74 份官方报告，其中 8 家黄金样本各覆盖 4 个报告期。用下面命令确认：

```bash
curl http://127.0.0.1/api/status
curl http://127.0.0.1/api/reports?limit=10
```

浏览器访问 `http://<VM公网IP>/` 即可作为普通用户使用：列表整行进入详情页；只有 `PDF ↗` 打开 PDF 原文。Worker 会在启动时先跑一轮，之后每 10 分钟只增量处理未入库公告和失败/待解析项。

核心阅读与问答默认对普通用户开放。管理员复核入口只在 URL 带 `?admin=1` 时出现，复核 API 仍要求独立管理员会话。

管理员在财报详情点击“管理员复核上线”，首次操作输入正确密码（来自环境变量 `ADMIN_PASSWD`）。系统会将四项指标标为已复核、记录复核事件并正式上线。升级到本版后，Worker 会按小批次为历史已解析 PDF 补建原文检索索引。

## 模型网关与积分

compose 里的 `ai-gateway` 是 Eva 专用的模型网关（new-api）。它把模型请求转发给上游服务商并记录 token 用量，不对公网开放，也不给 Eva 用户单独建账号。登录、积分和证据链仍由 Eva 自己管理。

首次使用时在网关控制台里完成三件事：创建管理员账号，添加上游渠道和密钥并配置模型单价，再创建一个供 Eva 使用的密钥。控制台发布在 8888 端口，地址是 `http://<虚机IP>:8888`，使用网关自己的管理员账号登录。`docker-compose.yml` 里 `AI_GATEWAY_CONSOLE_URL` 的默认值就是这个地址，控制台地址不同时在 `.env` 里覆盖它。

管理端的「模型管理」页显示网关状态并提供控制台入口。Eva 通过 HTTPS 访问时，HTTP 的控制台只能在新窗口打开。想在页面内直接显示控制台，需要给它配一个 HTTPS 地址并写入 `AI_GATEWAY_CONSOLE_URL`。

随后在 `.env` 里把模型请求指向网关：`LLM_BASE_URL=http://ai-gateway:3000/v1`，`LLM_API_KEY` 填网关签发的密钥，`LLM_MODELS` 列出网关开放的模型名。

模型用量按积分计算，界面上称为「今日积分」：

- 每天发放，当天有效，按北京时间零点清零。新账号的发放额度由 `USER_DAILY_CREDIT` 决定。
- 按实际用量扣除：输入 token 乘以该模型的输入单价，加上输出 token 乘以输出单价。单价在 `LLM_CREDIT_RATES` 里按模型配置，未列出的模型使用 `default`。
- 用户自己配置的模型不扣积分。

发给模型的内容里，用户自己写的部分（问题、历史对话、读者记忆）会先做 PII 脱敏，手机号、身份证号、银行卡号和邮箱替换为占位符。这一步在模型请求的统一出口完成，使用自己模型的用户同样生效。财报原文和结构化数据保持原样。
- 积分用完后提示明天恢复，或联系管理员。管理员在「账号管理」里调整某个用户的每日积分，也可以设为不限。不做充值。

## P0 验收

```bash
npm test
npm run lint
npm run audit:p0
```

`audit:p0` 会检查 50 家覆盖、四项指标完整度、人工复核覆盖、8 家黄金样本四期数据、官方真值回归和标准问题集。只有全部显示 `PASS` 才视为比赛数据闭环完成；机器提取成功不等同于人工复核通过。当前已录入贵州茅台与招商银行两种不同版式的官方真值样本，后续人工复核时继续扩充 `data/metric-ground-truth.json`。

## 运行与排障

```bash
docker compose logs -f app worker
docker compose restart worker
psql "$DATABASE_URL" -c "select status, count(*) from announcements group by status;"
```

如果某个公开源短暂限流或变更格式，Worker 会保留失败原因并继续处理其他源；不要通过提高频率或伪造浏览器特征来规避限制。生产时先将域名 A/AAAA 记录指向 VM，再在 `.env` 设置 `DOMAIN=你的域名`、`COOKIE_SECURE=true`，执行 `docker compose up -d`；Caddy 会自动申请并续期 HTTPS 证书。以 IP + HTTP 做内网验证时可设置 `COOKIE_SECURE=false`，但不应作为公网正式环境的配置。可选设置 `ALERT_WEBHOOK_URL` 接收任务或数据源失败告警。


## 行业标签纠偏（可选）

监控池以 `data/companies.json` 的二级行业为准（如中芯国际 `688981` → `半导体`）。若库里仍是粗标签「电子」导致深度归因徽章错成「消费电子视角」，可在 VM 上执行：

```bash
docker compose exec db psql -U "$POSTGRES_USER" -d "$POSTGRES_DB" -c "UPDATE companies SET industry='半导体', updated_at=NOW() WHERE code='688981';"
```

然后对该公司最新报告 **重新智析**。Worker / `bootstrapLiveData` 也会在下次种子同步时用监控池行业覆盖粗标签。

## 后续平移边界

应用只有两处基础设施适配：`lib/db.ts`（PostgreSQL 连接）和 `lib/storage.ts`（本地文件系统）。迁移到公司 PostgreSQL 与 S3 时替换这些适配层、迁移数据目录即可；采集、解析、API 和页面不需要重写。

## 温和抓取 Worker（演示推荐）

不要一次拉满 60 家 PDF。默认限流：

```bash
INGEST_INTERVAL_MS=600000 \
INGEST_DOWNLOAD_LIMIT=2 \
INGEST_PARSE_LIMIT=1 \
INGEST_MAX_PAGES=8 \
PAGE_PAUSE_MS=1000 \
DOWNLOAD_PAUSE_MS=1200 \
npm run worker
```

也可在「数据运营 → 数据采集」(`/admin/sources`，旧 `/crawl` `/sources` 会跳转) 点「触发温和抓取」（`POST /api/crawl/trigger`，每次 backlog 仅下载 1 + 解析 1；日常操作开放；删除/剔除另需服务端密码校验）。

## 本机开发与真实数据验收

本机 PostgreSQL 16 安装后，执行 `npm run local:db`，会创建项目独立数据库（仅监听 `127.0.0.1:55432`），将连接配置写入被 Git 忽略的 `.env.development.local`。该文件还需配置 `APP_USERNAME`、`APP_PASSWORD` 和至少 24 位的 `APP_SESSION_SECRET`。

- 快速准备四家公司样本：`LOCAL_SAMPLE_ONLY=true npm run local:import`
- 导入全部官方快照：`npm run local:import`
- 启动网页：`npm run dev`
- 对运行中的服务验收：`npm run test:integration`

样本包含茅台、招商银行及同行的历年中报，用于真实趋势、同比和原文溯源。每项指标均由 PDF 解析，导入不会标记为人工复核。未配置模型接口时，问答以结构化指标和原文检索模式运行，不能视为已完成模型问答准确率验收。

## A 股识别名录（全量）维护

首页搜索认领使用 `data/ashare-universe.json`（识别名录），与监控池 `data/companies.json` 分离：

- **识别名录**：用于把「三一重工」「三一重工(600031)」等解析成代码；不代表已在抓取。
- **监控池**：真正启用采集与首页卡片列表；未在池内时会提示「已识别…加入监控池」，确认后 `POST /api/companies/watch`。
- **新上市 / 名录外**：`POST /api/companies/watch` 接受 `{ code, name? }`；六位代码合法且提供简称（或交易所 best-effort 查名）时可 upsert 入库，即使不在 `ashare-universe.json`。名录未命中时首页走公司区空态（不弹阻塞框）；空态可「上报管理员」（`POST /api/companies/report-missing` → `data/missing-company-reports.json`），已知代码可直接搜六位码再走「加入监控池」。

刷新识别名录（优先拉取上交所公开列表，深交所可达时合并；失败则保留本地种子并确保 essentials）：

```bash
npm run refresh:ashare
# 或
npx tsx scripts/refresh-ashare-universe.ts
```
