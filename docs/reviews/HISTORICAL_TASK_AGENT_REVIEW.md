# 历史业务任务的 Agent 化独立评审

日期：2026-08-19  
评审范围：当前四个 Aibaji 业务 Agent，以及历史工作区中与 Aibaji、WF、日志、成本、质量、缓存、发布、报告、备案、机队相关的任务族。  
评审方式：只读检查 `docs/AGENT_PLATFORM_MATURITY_CONTEXT.md`、`docs/AGENT_PLATFORM_V2_CONTEXT.md`，并按任务族索引抽取 `MEMORY.md` 的最小片段；没有读取原始私密数据，没有查询线上，没有修改 `src`。

## 结论

当前四个 Agent 的方向基本正确，拆分也有业务依据，但只能说是**第一批只读判断型 Agent 的合理切面**，不能说已经覆盖历史工作的主要能力，更不能把四者直接视为四个完整闭环。

关键原因是：日志读取、SQL 聚合、成本计算、图谱 diff、浏览器渲染、健康采集，本质上应是可重复的确定性服务；Agent 的价值是理解任务范围、选择受限能力、组织证据、处理不确定性和给出下一步。当前四个 Agent 都应坚持“确定性证据层 + 判断层”的结构，不能让模型临时编 SQL、猜字段、自己决定数据范围。

从 `MEMORY.md` 的 114 个 Task Group 中，按标题可识别出约 49 个与本次业务边界直接相关的任务族。它们反复证明了四条边界：

1. 日志查询和事故归因高频、边界稳定，适合常驻。
2. 成本和质量复核高频，但底层事实必须由确定性管道提供，最终业务判断仍需校准。
3. WF 修改、私有用户修复、发布、备案和商店操作不能变成无审批自治 Agent。
4. 大量交付其实是项目型工作或流水线，不应为了“Agent 化”而常驻。

## 分类准则

### Always-on Agent

同时满足：高频重复、输入契约稳定、权限能收窄、失败可关闭、输出可观察、存在真实 Benchmark、长期在线能降低响应成本。

### Deterministic service / workflow

规则和计算明确，可由固定程序完整复现；模型最多解释异常，不应取代采集、计算、校验、调度或渲染。

### Approval-gated copilot

需要判断和提案，但会触及生产写入、私人数据、发布、法律/合规责任、签名上传或不可逆动作。Agent 可以准备证据包、草稿、diff 和验证计划，执行必须逐次授权。

### One-off project

目标、资料、交付形式随项目变化，结束后没有稳定任务流；适合项目工作流或临时团队，不适合常驻 Agent。

## 历史任务族分类

| 历史任务族 | 建议形态 | 理由 |
| --- | --- | --- |
| 近期日志、覆盖率、节点日志、单次 execution 证据查询 | Always-on Agent + 确定性日志 API | 高频、只读、范围可限定；但取数、分页、去重和 execution 定位必须由固定接口完成。历史 WF101/WF18/WF45/WF26 事故都要求 exact execution、节点和时间范围。 |
| 生产事故归因、错误聚类、慢调用与硬失败区分 | Always-on Agent | 历史上反复出现“MIS 错误标签不等于 JS 语法错”“最终节点失败不等于上游根因”“HTTP 500 仍可能提交成功”等判断，规则无法覆盖全部情况，但证据链可被约束和评测。 |
| 成本、缓存命中、峰谷占比、流量口径和分支成本 | Always-on Agent + 版本化指标服务 | 业务问法需要判断，但 SQL 聚合、时区、价格快照、公式必须固定。历史任务多次出现缓存命中率、节省率、流量占比混淆，以及同 WF 不同分支被错误平均。 |
| 用户可见生成质量、连续性、角色适配、重复、时间节奏 | Always-on 评审 Agent，但无最终批准权 | 历史 WF101/WF102/WF18/WF29 证明 `status=1`、`generation_mode=model` 和局部样本都不能代表质量。适合常驻抽样与坏例归类，但需要人工校准集和隐私最小化，不能自行批准上线。 |
| 缓存身份隔离、writer/reader、字段语义、污染风险 | 下一批 Always-on 候选 | `user_id + member_id` 隔离、member-only 读取、错误 output contract、缓存保留与前缀复用反复出现；任务稳定且适合只读图谱/契约审计。 |
| WF 输入输出契约、字段流、节点/边拓扑、变量来源 | 下一批 Always-on 候选 | 历史上有 `result.deepthinking` 丢失、错误 selector、双重 JSON、未注册系统变量、Code 节点 output typing 等重复问题。可使用图快照和 trial fixture 建立强 Benchmark。 |
| 线上问题 intake、issue card、状态流转 | Deterministic workflow，事故 Agent 辅助 | 卡片创建、状态枚举、必填字段和关闭条件是确定规则；Agent 可补充归因，但不应拥有另一套问题台账。 |
| Fleet/usage/服务健康、配额、进程、Tailscale/launchd 状态 | Deterministic monitoring service，Agent 解释异常 | 采集、阈值、去重、告警和历史曲线应完全确定。历史 RigWatch、818 和 app-server 任务说明“服务健康”与“业务任务成功”是不同层，Agent 不能代替监控。 |
| Benchmark 调度、fixture replay、hash、diff、回归门槛 | Deterministic evaluation service | 同一输入、同一配置、重复次数、hash、统计和晋级规则必须可复现；评审 Agent只能处理开放式语义评分。 |
| 成本报表生成、HTML/DOCX/PDF 渲染、隐私扫描、移动端页面检查 | Deterministic workflow，必要时 Agent 解读 | 数据管道、构建、字体、页数、overflow、console error 都有明确断言。Agent 可总结异常，但不应手工改最终 HTML 取代数据源。 |
| 背景 ID 到真实 provider prompt、身份映射等固定证据链 | Deterministic CLI/service | 查询链已经稳定，历史上也明确要求固化成脚本；继续包装为 Agent 会增加延迟、成本和幻觉面。 |
| 音频格式、响度、true peak、近静音、loop 边缘风险 | Deterministic QA service | 可测的是声学事实。BGM 情绪、角色适配和最终标签仍需人听；不能让 Agent 把生成目标当成“机器听到的事实”。 |
| WF 修复方案、草稿 patch、trial、回归包 | Approval-gated copilot | 可以准备最小 diff、候选和验证包，但每次必须绑定 WF/node/版本/授权；历史多次证明 draft、trial、production readback 是不同门槛。 |
| 私有用户缓存清污、角色记录修复、身份相关查询 | Approval-gated copilot | 涉及真实身份和私人内容，只能本地最小化处理，需逐次授权、明确回滚和生产 readback；不适合作为 A2A 默认能力。 |
| 模型替换、prompt 修改、缓存架构优化 | Approval-gated copilot | 可以做候选比较和影响分析，但不能依据一次试跑自动晋级。需冻结 Benchmark、成本和语义门槛。 |
| 发布 WF、商店签名上传、真实设备安装、服务重启和远程执行 | Approval-gated copilot，执行保持人工或专用确定性工具 | 权限高、外部状态多、失败影响大。Agent 可生成检查单和证据包，不应在通用任务入口中自行执行。 |
| 算法备案、合规材料、飞书文档和门户提交 | Approval-gated copilot | 可以查证、比对当前 revision、生成草稿和布局 QA；最终事实口径、法律判断、门户提交必须由责任人确认。 |
| 竞品调研、商店创意、PRD、独立网页、LoRA 数据清理、平台迁移 | One-off project | 交付随项目变化，需要阶段性研究、设计和人工验收。可复用 skill/workflow，但常驻一个“万能 Agent”没有稳定 Benchmark，也会扩大权限和维护面。 |

## 当前四个 Agent 的拆分评审

### `aibaji-log-reader`

结论：保留，但要明确它不是日志数据库本身。

合理之处是它承担自然语言范围解析、查询类型选择、结果压缩和“查成/未查成”边界。底层 recent/coverage/node/execution 查询必须继续由受限工具实现。建议任务输出固定包含 environment、app/workflow、时间窗、limit、execution IDs、证据覆盖和失败原因。

不建议把固定的 background prompt lookup、identity map、单纯 list/latest 等脚本继续塞进它；这些应作为确定性能力供它调用，或直接暴露给上层系统。

### `aibaji-incident-triage`

结论：保留，和 log-reader 分开是合理的。

两者使用相似证据，但成功标准不同：日志查询成功是“范围和记录正确”，事故归因成功是“没有把相关性、标签或慢调用误判成根因”。历史 WF101、WF26、WF18/WF45 任务提供了大量真实反例，适合形成独立黄金集。

需要避免两个 Agent 各自维护一套日志解释逻辑。建议共享版本化 evidence bundle，由 log-reader 或确定性 evidence service 产出；triage 只消费 bundle 并输出 fingerprint、severity、affected scope、confidence、替代解释和下一证据步骤。

### `aibaji-cost-auditor`

结论：保留，但当前名字容易让人误以为模型直接审计任意 SQL。

历史成本任务高度重复，也非常容易口径错。Agent 应负责澄清“按用户、按日程、按轮次还是按成功结果”、识别峰谷/缓存/分支和解释不确定性；SQL、价格、时区、公式和分母应交给版本化 metrics service。建议权限只允许命名指标和参数，不允许自由 SQL。

它还应覆盖“成本优化是否伤害质量”的联合结论，不能只报告 token 下降。若保持当前名称，任务契约中应把效果门槛写成硬条件。

### `aibaji-quality-reviewer`

结论：保留为常驻评审者，不得成为自动批准者。

这是四个 Agent 中最依赖人工校准、也最容易漂移的一个。历史证据反复显示：局部样本通过、模型输出存在、执行成功，都不能证明用户可见质量。它应使用脱敏且有明确来源的样本包，输出逐 case 证据、标签和不确定性；不能自行抓取无限范围的原始对话，也不能修改 prompt、草稿或生产内容。

建议把“声学 BGM 质量”排除在该 Agent 外；声学检测归确定性服务，语义/角色适配另建校准任务，不与文本质量 rubric 混用。

## 当前拆分的共同缺口

1. **缺少共享的 Evidence Bundle 契约。** 四个 Agent 若各自读取、裁剪和解释原始证据，会产生范围漂移、重复成本和难以复现的差异。应固定 `source/version/window/query/record_ids/redactions/hash`。
2. **缺少契约/缓存审计能力。** 历史高频故障不只来自日志里的报错，而来自字段流、变量来源、身份隔离和缓存语义。当前四个 Agent 只能看到症状，无法系统检查结构性风险。
3. **缺少“任务是否可受理”的入口判定。** 很多线上问题只有一句“WF18 有问题”。没有 execution、截图或角色+时间时，Agent 应先返回缺失字段，不应猜根因或扩大查询。
4. **缺少跨 Agent 编排规则。** 事故 Agent 什么时候调用日志 Agent、成本 Agent 什么时候需要质量 Agent 复核，目前没有正式依赖图和总预算。A2A 可通信不等于编排正确。
5. **缺少从真实 badcase 回灌 Benchmark 的闭环。** 历史任务中大量“看似成功但其实错误”的案例正是最有价值的资产，应该脱敏、冻结、标注后进入回归集。

## 下一批候选

### P0：`aibaji-workflow-contract-auditor`

第一版合并“WF I/O 契约”和“缓存契约”做一个只读 Agent，底层使用确定性图谱 inventory、字段流和 cache writer/reader 索引。

适用问题：某字段在哪里丢失、为什么 selector 取错、变量是否注册、缓存键是否按 `user_id + member_id` 隔离、writer/reader 类型是否一致、生产和草稿契约是否漂移。

拒绝能力：不改 workflow、不写缓存、不运行真实用户 trial、不发布。

为什么优先：它填补当前四个 Agent 的结构性盲区，历史复用率高，权限能收窄，Benchmark 可用冻结图和已知字段流精确判定，性价比高于再做一个泛化“修复 Agent”。

### P1：`aibaji-release-evidence-copilot`

不是常驻自治执行器，而是审批型证据助手。它聚合 candidate hash、验证结果、失败样本、生产未变证明、回滚基线和人工批准状态，生成可签字的 release pack。

为什么有价值：历史任务中最常见的管理错误不是完全没测试，而是把本地测试、草稿 trial、用户手点发布和生产 readback 混成一个“完成”。这个助手可以低成本防止门槛塌缩，但没有发布权限。

### P2：`aibaji-benchmark-curator`

仅负责把已关闭事故和人工确认 badcase 变成脱敏候选 fixture，检查重复、覆盖和标签冲突；正式进入黄金集仍需人工批准。它适合作为定期工作流，不必 7×24 常驻。

## 明确拒绝的 Agent 化方向

- 通用“自动修复并发布 WF” Agent。
- 能读取任意私人对话、任意用户缓存的 A2A Agent。
- 能自由执行 SQL、shell、浏览器、远程控制的“万能 Aibaji 运维 Agent”。
- 把 fleet/usage 采集、hash/diff、成本公式、渲染检查改成模型驱动。
- 把合规提交、商店签名上传、真实设备结果或人工听感审批交给模型最终决定。
- 为一次竞品研究、一次 PRD、一次报告或一次创意制作长期维护专用常驻 Agent。

这些方向的问题不是“模型暂时不够聪明”，而是任务没有稳定契约、权限面过大、结果难以客观评测，或者确定性实现明显更便宜、更可靠。

## 对平台设计的建议

最稳的抽象不是“一个业务名词对应一个 Agent”，而是四层：

1. **确定性事实层**：日志、SQL 指标、图谱、diff、hash、文件和健康快照。
2. **Evidence Bundle**：冻结来源、版本、范围、脱敏、记录 ID 和 hash。
3. **窄职责 Agent**：只在 bundle 上做解释、归因、评审或方案比较。
4. **审批与执行层**：所有写入、发布、私有修复和外部提交由明确 principal 逐次授权。

这比不断增加带工具的 Agent 更稳定，也更容易回答“本次结论基于什么”“换模型后是否退化”“哪个环节花钱”“出了问题能否重放”。

## 来源

- `docs/AGENT_PLATFORM_MATURITY_CONTEXT.md`：当前平台、Benchmark、运行、审计和选型缺口的蒸馏事实。
- `docs/AGENT_PLATFORM_V2_CONTEXT.md`：Agent 选择规则、首批四个场景、A2A 和权限边界。
- `/Users/qudian/.codex/memories/MEMORY.md`：114 个历史 Task Group 的索引；本评审只读了与 Aibaji/WF/日志/成本/质量/缓存/发布/报告/备案/机队直接相关的最小片段。重点证据族包括：WF101 事故归因、WF101/WF102 质量与成本、WF18/WF29 字段流、WF26 路由/缓存、WF29 clothing replay、DeepSeek cache、RigWatch/818 运维、算法备案、BGM machine-review boundary 和 DeepSeek Harness maturity。

## 独立评审边界

本报告证明的是历史任务形状与架构适配度，不证明当前四个 Agent 已经胜任。胜任结论仍需冻结黄金集、真实 Benchmark、人工盲审、重复运行、成本记录和模型/Harness 对照。没有这些证据时，四个 Agent 应保持只读候选状态。
