# BuildSignal · 筑

**从一份通知，追到它的征求意见稿、正式文件和后续解读。**

BuildSignal 汇集住房和城乡建设部及地方住建部门的公开信息。你可以按天读日报，按地区和业务领域筛选发文，也可以沿着同一事项的时间线回到政府网站核对原文。

[**在线浏览**](https://buildsignal.capx-ai.com/) · [住建日报](https://buildsignal.capx-ai.com/daily/) · [热点追踪](https://buildsignal.capx-ai.com/clusters/) · [专题标签](https://buildsignal.capx-ai.com/tags/) · [本地预览](#本地预览)

[![热点追踪实景，左侧选择事项，右侧按时间查看既有建筑改造消防审查的相关文件](docs/images/clusters.png)](https://buildsignal.capx-ai.com/clusters/)

## 从哪里开始

| 想了解什么 | 怎么查 |
| --- | --- |
| 今天有哪些新文件？ | 打开[全部动态](https://buildsignal.capx-ai.com/)，按原文发布日期浏览，从「原文」进入发布部门网站。 |
| 某天有哪些重要变化？ | 查看[日报示例](https://buildsignal.capx-ai.com/daily/2026-12-31/)，先读速览，再展开感兴趣的政策。 |
| 只看智能建造相关的征求意见稿？ | 在[站内检索](https://buildsignal.capx-ai.com/search/?q=%E6%99%BA%E8%83%BD%E5%BB%BA%E9%80%A0)输入关键词，勾选「只看征求意见」，再按地区或时间缩小范围。 |
| 想核对信息从哪里来？ | 查看[部门信源](https://buildsignal.capx-ai.com/sources/)或[信源配置](src/sources/whitelist.ts)。当前启用 49 个信源、81 个栏目。 |

| [按日期浏览](https://buildsignal.capx-ai.com/) | [阅读日报](https://buildsignal.capx-ai.com/daily/) |
| --- | --- |
| [![全部动态与检索条件](docs/images/home.png)](docs/images/home.png) | [![日报速览和关注事项](docs/images/daily.png)](docs/images/daily.png) |

<details>
<summary>查看专题标签页截图</summary>

[![从智能建造、绿色建筑、城市更新等领域进入专题](docs/images/tags.png)](https://buildsignal.capx-ai.com/tags/)

</details>

截图来自在线站点，点击小图可放大。公开源码默认关闭个人赞赏入口。需要订阅时，将 [全部动态 RSS](https://buildsignal.capx-ai.com/feed.xml)、[日报 RSS](https://buildsignal.capx-ai.com/daily/feed.xml) 或 [AI 精选 RSS](https://buildsignal.capx-ai.com/featured/feed.xml) 添加到阅读器。

## 本地预览

只想看最新内容，直接访问 [BuildSignal 在线首页](https://buildsignal.capx-ai.com/)。要在自己的电脑上运行示例，先安装 Git、Node.js 24 或更高版本及 npm，再执行以下命令。

```sh
git clone https://github.com/caaaptaintop/buildsignal.git
cd buildsignal
npm ci
npm run demo
```

看到终端输出的 **Local** 地址后，在同一台电脑的浏览器中打开该地址。默认地址为 `http://127.0.0.1:8080/`。保持终端运行，按 `Ctrl+C` 停止。示例使用 [37 篇样例文章](test/fixtures/sample-site-snapshot.json) 和已有分析结果，无需 Python、数据库或 API 密钥，不会覆盖正式构建目录。

| 遇到的问题 | 处理方法 |
| --- | --- |
| 浏览器提示拒绝连接 | 确认 `npm run demo` 仍在运行。8080 被占用时，使用终端实际打印的端口。手机上的 127.0.0.1 指向手机本身。 |
| 只看到示例文章 | 本地演示读取固定快照。最新发文见在线站点，自行采集请按下节操作。 |
| 首次运行找不到 tsx 或 vite | 在仓库根目录执行 `npm ci --include=dev` 后重试。 |

## 采集自己的数据

准备 PostgreSQL 16，确认目标为独立的空数据库。以下命令适用于 macOS 或 Linux，使用本机 PostgreSQL 默认账号，先试采住建部的第一页。

```sh
createdb construction_watch
export DATABASE_URL=postgres://localhost:5432/construction_watch
export MODEL_CALLS_ENABLED=false
npm run db:migrate
npm run collect -- --source official-mohurd --max-pages 1 --dry-run
```

检查试采报告后，去掉 `--dry-run` 写入数据库，再构建静态站。

```sh
npm run collect -- --source official-mohurd --max-pages 1
npm run build:site
npm run verify:privacy
```

页面输出到 `dist-site/`。省略 `--source` 将访问全部启用信源，请遵守各网站访问规则，保留请求间隔。基础采集和建站可以关闭模型调用。启用 AI 加工前，请先检查[模型配置与调用限额](.env.example)，模型服务可能计费。

## 代码与运行机制

| 环节 | 实现 |
| --- | --- |
| 采集 | [信源白名单](src/sources)限定部门、栏目和访问域名，[适配器](src/adapters)解析各站列表与详情。 |
| 入库 | [数据库迁移](db/migrations)和[数据层](src/db)处理去重、补采与公开快照。 |
| 内容处理 | [AI 模块](src/ai)提供可选的分类、精读与摘要。原文链接用于核对文件内容和效力。 |
| 生成页面 | [静态站生成器](src/site)输出文章、热点时间线、检索索引和 RSS。 |
| 发布 | [调度器](src/scheduler)处理缺失班次和退避重试，[发布流程](src/publish)负责隐私检查、部署和远端核验。 |

### 测试

```sh
npm run typecheck
npm test -- --no-file-parallelism
```

数据库测试会启动临时 PostgreSQL 实例。以普通用户运行，确保可执行 `initdb` 和 `pg_ctl`。非 Homebrew 环境可先设置 `export PG_BIN_DIR="$(pg_config --bindir)"`。

### 独立部署

- 通过进程环境提供配置，参考 [.env.example](.env.example)。替换站点地址、分享图及 Cloudflare Pages 项目，检查图片中的二维码和默认链接。
- 默认调度模板使用 macOS launchd，按北京时间 07:00、12:00、20:00 检查出刊。外部凭据助手和服务账号不随仓库分发。部署前按[取密接口](src/scheduler/credentials.ts)配置自己的只读凭据来源。
- 取密超时、钥匙串不可用或 CLI 读取失败时，调度器会退避重验。绑定、条目或字段校验失败时会暂停自动发布。请勿提交密钥、环境文件、数据库备份或运行日志。

## 开源协议与内容来源

BuildSignal 的原创代码采用 [MIT 协议](LICENSE)，版权归 caaaptaintop 所有。使用、修改或分发代码时，请保留版权和许可声明。

政府原文、附件及第三方素材不在本项目的 MIT 授权范围内。复用这些内容时，请核对原始来源及其使用条件。

政府文件和解读以发布部门原文为准。本站生成的分类、摘要与关联仅供检索参考。项目参考 [AIHOT](https://github.com/KKKKhazix/AIHOT/tree/727dde4)，详见[上游许可声明](THIRD_PARTY_NOTICES.md)。
