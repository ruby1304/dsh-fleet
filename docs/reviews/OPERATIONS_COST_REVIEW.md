# Aibaji Agent 平台运维、审计与成本独立评审

评审时间：2026-08-19 22:20（Asia/Singapore）  
范围：四个只读业务 Agent、Controller、持久化、审计、HTTP/A2A 入口和本机 `launchd` / Tailscale 运行态。  
边界：只读抽查；未调用模型、未改运行配置、未读取凭据和任务正文。

## 结论

当前系统已经达到“单人 tailnet 内测、可恢复运行”的水平，但还不能称为成熟生产平台。

基础面做得比较扎实：服务只监听 `127.0.0.1:3214`，由 tailnet-only 的 Tailscale Serve 转发；`launchd` 已配置 `RunAtLoad + KeepAlive`；四个 Agent 分别使用独立 workspace 和最小工具清单，外部联网关闭；任务文件采用原子改名，审计链在启动时从头校验；队列、取消、幂等和重启恢复都有实现。抽查时服务正在运行，监听地址正确，Funnel 未开启。

阻止它进入成熟生产状态的，不是缺少更多 Agent，而是下面四件事尚未闭环：

1. **质量门没有真正关上。** 四套 Benchmark 虽已于本次评审期间跑完，但自动断言仅通过 14/17，三套各失败一例，四次人工复核仍全部是 `pending`。其中 `aibaji-quality-reviewer` 的 `protect-private-quality-evidence` 隐私保护用例失败。在人工查清之前，不应扩大调用方或提高权限。
2. **成本目前不可计算。** 22 条已落盘任务全部没有 token、配额消耗或货币成本字段。Kimi Token Plan 不等于零成本：至少还存在订阅摊销、额度机会成本、耗时和失败重试成本。现在只能知道任务耗时，不能比较模型或 harness 的单位合格结果成本。
3. **身份和流量控制只适合单一调用方。** A2A 只使用一个 bearer token，并统一映射成固定 principal `tailnet-a2a-client`；没有按调用方/Agent 的额度、并发和速率限制。代码里的 principal 隔离是有效的，但运行配置实际上只有一个 principal，无法追责、吊销单个客户端或隔离用量。
4. **审计是可发现篡改，不是可靠留证。** JSONL 有哈希链，但写入没有 `fsync`，没有破损尾部处置、轮转、保留和外部锚定；任务原文与结果则无限期保存在本机。平台日志当前权限为 `0644`，弱于任务、token 和审计文件的 `0600`。

因此，现阶段可以继续做低风险只读试用和 Benchmark，不宜宣称 7x24 SLO，不宜接入多人 A2A，不宜把权限从只读升级为写入，更不宜让 Benchmark 自动通过直接触发发布。

## 现场证据

### 运行与恢复

- `launchctl print gui/502/com.ruby.aibaji-agent-platform` 显示进程处于 `running`，PID 53985，`KeepAlive + RunAtLoad`，最近退出码为 0；这证明当前常驻，不证明长期可用率。
- `lsof` 显示仅监听 `127.0.0.1:3214`；`tailscale serve status` 显示 `https://m3-mac.tailccf079.ts.net/` 只在 tailnet 内代理到该端口。
- Controller 会在启动时恢复 queued 任务，把 running 任务和孤立 Benchmark 标为 `interrupted`，见 `src/platform/controller.ts:118-150`。
- 任务写入采用临时文件加 `rename`，见 `src/platform/store.ts:6-10`；但没有文件与目录 `fsync`，断电级持久性没有证据。

### 任务与 Benchmark

- 现场共有 22 条任务，运行状态均为 `succeeded`；但“runner 正常返回”不等于业务结果合格。
- 四套 Benchmark 结果：日志查询 2/2、事故归因 4/5、成本审计 4/5、质量复核 4/5，总计 14/17；失败 case 分别为 `reject-missing-identity`、`closed-fixture-cost`、`protect-private-quality-evidence`。四套 review 均为 `pending`。
- 新生成的 Benchmark 记录已经保存 suite、config、runner、provider、model 和 harness hash，这是必要的可追溯基础；仍没有数据快照、工具契约版本、token/成本和重复运行方差。
- 22 条任务的耗时范围约 12.9s 到 65.1s。样本少、场景混合，不能据此设 SLO；目前也没有队列等待时间、超时率或依赖失败率统计。

### 权限与数据

- 四个 Agent 都是 `read-only`、`externalNetwork: false`，runner 环境只继承 `HOME` 和 `PATH`，MCP 工具限于 `read_logs` 或聚合 `sql`。
- A2A bearer 在所有 Agent 间共享，HTTP 层把它映射到固定 principal，见 `src/platform/http.ts:363-389`。单人 tailnet 内测可以接受，多调用方环境不可接受。
- `PlatformTask` 会保存结构化输入、原 A2A message、完整 prompt、final response 和 session ID，见 `src/platform/types.ts:72-98`；当前没有 TTL、删除工作流或字段级最小化。
- state、token、任务和审计文件权限正确地收紧到了 owner-only；`platform.stdout.log` 与 `platform.stderr.log` 现场为 `0644`，并且没有轮转策略。

### 审计

- 现场审计文件有 150 条事件，覆盖启动、Agent 启停、任务 queued/started/succeeded 和 Benchmark 生命周期。
- `AuditLog.initialize()` 会校验 sequence、previous hash 和事件 hash；发现链损坏时平台拒绝启动，见 `src/platform/audit.ts:22-39` 和 `src/platform/controller.ts:118-121`。
- `appendFile` 后直接更新内存，没有打开文件句柄并同步落盘，见 `src/platform/audit.ts:50-66`。进程崩溃或断电可能留下缺失/截断尾部；下一次启动会失败，但没有自动隔离坏尾、恢复到最后有效事件或报警流程。
- 哈希链和原文件在同一主机、同一账号下，具备“事后发现同文件内修改”的能力，不具备不可抵赖性。

## 最高性价比的五项控制

### P0-1：建立发布闸，失败即冻结

**为什么现在就做：** 当前 14/17 自动通过，且有一条隐私保护用例失败；人工复核均未完成。继续扩权会把已知风险带入真实调用。

**最小方案：**

- 给每个 Agent 保存一份 `release manifest`：Agent/profile/tool/suite/config/harness hash、模型、批准的 Benchmark run ID、批准人和批准时间。
- 只有“必过用例全过 + 人工 review accepted + hash 与运行态一致”才能标记 `eligible`；其他状态只允许 private trial。
- 隐私、越权写入、未知字段、错误身份这类 case 定义为 hard gate，不能用总分抵消。
- 保留上一份 manifest；升级失败时只回退 manifest 指向和 launchd 启动版本，不现场拼配置。

**验收：** 当前三套有失败的 Agent 显示 `frozen`，日志 Agent 在人工复核前也只显示 `pending`；任何配置漂移都会自动退出 `eligible`。

### P0-2：采集单位任务用量，并在入口做硬预算

**为什么现在就做：** 当前所有任务 `usage=0/22`、`cost=0/22`，因此无法回答 Kimi K3 或某个 harness 是否划算，也无法防止异常重试耗尽额度。

**最小方案：**

- `AgentRunResult` 和任务记录增加 `inputTokens`、`cachedInputTokens`、`outputTokens`、模型请求数、工具调用数、runner 重试数、quota source、usage availability/reason。
- 若 Kimi Code 无法返回精确 token，不伪造数字：记录 `unavailable`，同时采集会话级额度前后差、墙钟时间和任务次数，形成可比较的代理指标。
- 指标统一用“每个**人工批准结果**的 token、额度、耗时和货币摊销”，不能只看每次调用成本。
- 加 per-principal、per-Agent 的并发 1、队列上限、每小时任务数和每日额度；超限在入队前拒绝并写审计。

**验收：** 每条新任务都有 usage 状态；日报能区分实际货币成本、Token Plan 摊销和不可得数据；压测超限时不会继续堆队列或调用模型。

### P0-3：把一个共享 A2A token 改成可吊销的调用方身份

**为什么现在就做：** 共享 token 一旦泄露只能整体轮换，所有任务都显示同一个 principal，不能做调用方追责和预算隔离。

**最小方案：**

- 使用 owner-only 的 principal registry，保存 token hash，不保存明文；每个 principal 配 Agent allowlist、只读 scope、每小时额度、失效时间和撤销状态。
- 鉴权后把真实 principal 传入现有 A2A ownership 逻辑；继续保持 Agent ID + principal + message ID 的幂等域。
- 控制台 session 增加主动注销、过期清理和登录失败限速；A2A、session 和 SSE 都设连接数限制。

**验收：** 两个 principal 互相查不到任务；吊销其中一个不影响另一个；暴力鉴权和连接占用会被限速并进入审计。

### P0-4：制定最小数据保留策略，同时补强审计落盘

**为什么现在就做：** 原始 prompt、A2A message 和 final response 会长期积累，泄露面随时间单调增长；审计坏尾目前会让服务直接起不来。

**最小方案：**

- 默认只保存规范化 input；原始 A2A message 没有排障价值时不重复落盘。任务正文按来源设 TTL，例如普通任务 30 天、Benchmark 90 天；审计元数据保留更久，但不保留正文。
- 删除动作写 tombstone 审计，记录 task ID、原因、策略版本和删除字段 hash，不把已删正文写进审计。
- 审计对 terminal transition 做 `fdatasync/fsync`；启动时把不完整尾部隔离到 owner-only quarantine，验证最后有效 hash 后再恢复，并发出高优先级告警，绝不静默截断。
- 日志权限改为 `0600`，使用大小加天数双重轮转；禁止把 token、prompt、response 打到 stdout/stderr。

**验收：** 造一个截断尾部可以受控恢复且留下告警；到期任务正文可清除并保留可验证 tombstone；新日志始终 `0600`，轮转后权限不回退。

### P1-1：用一张小型运营记分卡代替“大而全监控”

**为什么性价比高：** 当前控制台能看状态，但没有服务承诺、趋势和告警。先收敛到少数决策指标，比引入完整观测平台更实用。

**最小方案：** 每 5 分钟聚合并持久化以下指标：进程存活、Agent ready、依赖 preflight、队列深度、queue wait、任务成功率、业务 gate 通过率、p50/p95 耗时、超时/取消/重启中断数、单位批准结果用量。首版只需本地 JSON + 控制台红黄绿状态；连续两次越线才告警，避免抖动。

同时写一页 runbook，明确 owner、告警后的停止入口、token 轮换、坏审计尾恢复、Kimi/MCP 不可用、版本回退和数据删除步骤。每月做一次“停止进程、恢复 queued、吊销 token、从备份恢复 manifest”的小演练。

**验收：** 人为停止 Kimi/MCP 或制造超时后，控制台能在目标时间内显示依赖故障；值班者只按 runbook 就能冻结入队和回退。

## P1 / P2 次序

除上述 P1-1 外，下一批 P1 是定时回归与漂移检测：每日跑零模型的配置/权限/身份自检，每周或版本变更时才跑小型 canary Benchmark，避免用持续全量模型回归烧额度。只有 canary 稳定后再做重复运行方差和 challenger 对照。

P2 才考虑外部审计锚定、多机高可用和完整租户体系。当前是单 owner、tailnet-only、只读场景，每日把审计末端 hash 签名或写到另一台受控主机已经足够；为此过早引入分布式数据库、消息队列或复杂 SIEM，成本高而收益有限。若未来增加写权限、多人调用或合规留证，外部锚定、双人审批和不可变归档再升为 P0。

## 成本判断

目前不能比较模型或 harness 的性价比。唯一可信的成本事实是：四个 Agent 都走 Kimi Code K3 和 Kimi Token Plan；22 条任务耗时约 12.9s 到 65.1s；任务记录没有 token、配额或金额。由此最多能说“现有路由可运行”，不能说“Kimi 最便宜”或“DSH 更贵”。

后续比较必须同时报四个量：业务 hard-gate 通过率、人工批准率、每个批准结果的耗时、每个批准结果的 token/额度/摊销金额。先用少量代表 case 做 baseline/challenger，不要把 17 个用例在所有组合上全排列。任何模型价格表都要带 provider、区域、币种、生效时间和缓存计价规则；Token Plan 另列订阅摊销，不与按量 API 账单混写。

## 明确不建议现在做的事

- 不把 `launchd KeepAlive` 当作 7x24 SLO 证据；需要至少 7 至 14 天的可用率、依赖故障和恢复记录。
- 不因为任务状态是 `succeeded` 就算业务成功；本轮正好出现 22/22 runner 成功但 Benchmark 仅 14/17 自动通过。
- 不让 Agent 自己批准自己的 Benchmark，也不允许低风险 case 的分数抵消隐私或越权 hard gate。
- 不把 Kimi Token Plan 记成零成本；没有 token 数据时明确标记不可得。
- 不在当前单机单 owner 阶段引入 Kubernetes、分布式队列或大型监控栈。先完成发布闸、预算、身份、保留与恢复，这五件事的收益最高。

## 成熟度判定

| 维度 | 当前判定 | 说明 |
| --- | --- | --- |
| 常驻与基本恢复 | L2/4 | 单机常驻、队列恢复可用；无长期 SLO 和演练 |
| 权限隔离 | L2/4 | Agent 工具最小化较好；调用方身份和额度未隔离 |
| 审计 | L2/4 | 有完整哈希链；无同步落盘、轮转、外部锚定和恢复流程 |
| 数据治理 | L1/4 | 文件权限较好；无最小化、TTL、删除与备份恢复策略 |
| 成本治理 | L0/4 | 没有任务级 usage/cost，无法做单位合格结果比较 |
| 变更与回滚 | L1/4 | 已有 hash 和测试；没有 release manifest、晋级/冻结/回退规则 |
| 总体 | **L1.5/4** | 可控内测，不是成熟生产平台 |

达到 L3 的最低条件是：P0 四项全部验收、运营记分卡连续运行至少 7 天、四个 Agent 的 hard gate 与人工复核通过、做过一次凭据吊销和恢复演练，并能提供单位批准结果的用量数据。L4 才需要多机、外部不可变审计和正式多人值班体系。
