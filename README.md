# BuildSignal · 筑

[在线浏览](https://buildsignal.capx-ai.com/) · [住建日报](https://buildsignal.capx-ai.com/daily/) · [公共信源清单](src/sources/whitelist.ts)

BuildSignal 汇集住房和城乡建设部门公开发布的政策、通知、解读和行业动态。读者可按地区、部门、日期和专题检索，并从文章页回到政府网站核对原文。

## 本地预览

使用 Node.js 24 或更高版本和 npm。在项目根目录运行以下命令，用随仓库提供的示例数据生成静态站。此步骤无需数据库、模型密钥或部署账号。

```sh
npm ci
npm run build:site -- --input test/fixtures/sample-site-snapshot.json --include-saved-ai
python3 -m http.server 8080 --bind 127.0.0.1 --directory dist-site
```

打开 [本地首页](http://127.0.0.1:8080/)。示例附带已生成的分析结果，构建时不会调用模型。

## 使用公共信源

准备 PostgreSQL 16 和独立的空数据库。以下示例使用本机 PostgreSQL 默认账号，数据库名称可通过环境变量调整。请先核实数据库目标，再执行迁移。

```sh
createdb construction_watch
export DATABASE_URL=postgres://localhost:5432/construction_watch
export MODEL_CALLS_ENABLED=false
npm run db:migrate
npm run collect -- --source official-mohurd --max-pages 1 --dry-run
```

去掉 `--dry-run` 后采集结果会写入数据库。省略 `--source` 会采集已启用的全部信源。运行 `npm run build:site` 从数据库构建页面。请遵守来源网站的访问规则并保留请求间隔。

## 目录和验证

| 目录 | 内容 |
| --- | --- |
| [src/sources](src/sources) 和 [src/adapters](src/adapters) | 信源白名单、栏目入口和解析规则 |
| [db/migrations](db/migrations) 和 [src/db](src/db) | 表结构、去重、补采和公开快照 |
| [src/ai](src/ai) | 可选的分类、精读和日报处理 |
| [src/site](src/site) | 静态页面、检索、专题和 RSS |
| [src/scheduler](src/scheduler) 和 [src/publish](src/publish) | 定时调度、失败重试、隐私检查及 Cloudflare Pages 发布 |

```sh
npm run typecheck
npm test -- --no-file-parallelism
```

数据库测试需要能运行 PostgreSQL 的 `initdb` 和 `pg_ctl`。非 Homebrew 环境可将 `PG_BIN_DIR` 指向 PostgreSQL 可执行文件目录，以普通用户运行。

## 部署与隐私

[环境变量示例](.env.example) 列出配置项。运行时通过进程环境注入配置，独立部署请使用自己的站点地址、Pages 项目和账号，检查分享图及默认站点链接。不要提交真实环境文件、密钥、数据库备份或运行日志。

定时发布模板依赖 macOS launchd 和外部凭据助手。仓库不含该助手、服务账号或生产配置。接入前请检查 [取密接口](src/scheduler/credentials.ts) 并配置自己的只读凭据来源。读取超时、钥匙串暂不可用及 CLI 调用失败会触发退避重验，条目或字段核验失败会暂停发布。公开版默认关闭个人赞赏入口。

政府文件的内容和效力以各发布部门原文为准。项目参考 [AIHOT](https://github.com/KKKKhazix/AIHOT/tree/727dde4)。
