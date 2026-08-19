# 第一阶段混合执行架构评审

日期：2026-08-19

## 结论

第一阶段不应继续把四个业务 Agent 都当作“收到输入后启动 Kimi，再自行调用工具”的同一种任务。当前平台已经有足够好的边界，可以把确定性事实采集和计算提前到 Controller 一侧，再让模型只做真正需要判断的部分。

本阶段建议先改两条链路：

1. `aibaji-log-reader`：结构化日志查询全部走确定性适配器，直接返回查询边界、原始 CLI 结果的脱敏摘要、execution 标识和证据哈希；这类请求不启动模型。
2. `aibaji-cost-auditor`：把自然语言 SQL 改成固定的成本查询契约。确定性服务生成并校验聚合 SQL、执行查询、计算缓存命中率/成本节省率/峰谷流量占比，再把版本化 Evidence Bundle 交给模型解释；只要调用方已经提交完整结构化指标请求，计算本身不启动模型。

`incident-triage` 和 `quality-review` 暂不做同样的旁路：它们需要跨证据归纳或语义判断，先继续使用模型，但应改为消费 Evidence Bundle，而不是直接自由调用日志或 SQL 工具。

这是一项实现级优化，不是把 Agent 改成脚本。Agent 仍然负责意图理解、异常解释、置信度和下一步建议；脚本负责事实、口径、边界和可复算结果。所有请求仍经过同一个 Controller、任务存储、审计和 A2A 服务，因此不会破坏 A2A。

## 当前实现证据

- `src/platform/task-input.ts` 已经把四类任务解析成封闭的结构化输入，但 `controller.ts` 在 `submit()` 中随后统一构造 prompt，并在 `drain()` 中无条件调用 `runner.run()`。因此“参数校验”和“事实执行”目前仍由模型承担。
- `src/platform/log-query.ts` 对 `latest`、`coverage`、`execution`、`node` 做了必要字段和数量限制，但 `buildLogQueryPrompt()` 仍要求模型调用 `mcp__aibaji-ops__read_logs`。
- MCP 的 `t_read_logs()` 只是把四种子命令映射到 `bin/aibaji-log-*`，并返回 CLI 的文本结果；没有统一的环境、范围、记录数、证据来源和结果哈希结构。
- MCP 的 `t_sql()` 接受原始 `sql` 字符串，并可选择 `allow_no_limit`。工具描述虽然要求聚合和只读，但这些约束不是成本 Agent 的业务契约，也无法单独证明计算口径正确。
- 现有 `PlatformTask.evidence` 只记录最终回答的哈希、事件数和通知数，不能证明 Agent 看到的事实结果、查询参数、SQL 模板、价格快照或计算公式。
- A2A 服务把结构化 `payload` 原样交给 `Controller.submit()`，以 Agent、principal、messageId 做幂等和权限隔离；因此旁路应放在 Controller 的任务执行阶段，不应在 A2A 层另起一条执行路径。

## 第一阶段目标形态

```text
A2A/Console 结构化请求
        |
        v
Controller: parse + policy + route
        |
        +-- deterministic fact adapter -- Evidence Bundle --+
        |                                                     |
        +-- model runner (only when judgment is needed) <----+
        |
        +-- task store + audit + A2A result
```

### Evidence Bundle 最小契约

建议在平台类型中增加独立的 `EvidenceBundle`，至少包含：

```text
schemaVersion, bundleId, taskKind, createdAt
source: { adapter, command/template, environment, scope }
inputHash, sourceHash, resultHash
facts: 脱敏、结构化、有限行数的事实
coverage: { requested, returned, complete, error }
calculation: { formulaVersion, priceSnapshot, timezone }
redactions: string[]
```

原始 prompt、完整日志和 SQL 结果继续留在受保护的任务目录；Evidence Bundle 只放能交给模型和 A2A 结果的最小事实。Bundle 的哈希写入任务证据和审计事件，模型回答必须引用 `bundleId/resultHash`，没有 Bundle 就不能声称“查成”。

## 两条链路的具体方案

### 日志查询：完全确定性旁路

`LogQuery` 已是封闭结构，可以建立 `LogQueryFactAdapter`：

- `latest/coverage/execution/node` 分别固定到现有四个 `bin/aibaji-log-*` 命令；`environment` 映射为 `--mis-env`，`limit` 映射为受限 `--size`。
- 适配器只接受 `parseLogQuery()` 的结果，不接受 prompt、命令、URL 或 SQL。
- 统一解析成功/失败、查询范围、execution_id、记录数、脱敏错误，并计算原始输出哈希。
- 对 A2A 的 JSON DataPart 和 Console 的结构化表单，直接执行后返回结果；不会启动 Kimi/DSH，因此这类请求的模型用量为零。
- 对 Console 的自然语言“查最近日志”，只在意图尚未形成合法 `LogQuery` 时调用模型做一次意图抽取；抽取后重新经过 `parseLogQuery()`，抽取失败则拒绝，不能让模型直接调用工具。

这条旁路不需要给 Agent 增加工具，也不改变 MCP allowlist。旧的模型日志 Agent 可以保留作为兼容路径，但新结构化 API 应默认走确定性路径，并在审计中记录 `executionMode=deterministic`。

### 成本审计：确定性事实与计算，模型只解读

不要把 `t_sql(sql=...)` 直接暴露为成本 Agent 的业务接口。新增窄契约 `CostAuditInput` 到模板的映射：

- 输入只允许环境、appId、时间窗、时区、节点/场景和指标集合；禁止调用方传 SQL、表名、价格或任意 `allow_no_limit`。
- Controller 根据 `formulaVersion` 生成固定聚合 SQL；适配器检查 SELECT-only、时间窗、聚合列和结果行数，再通过现有 `bin/aibaji-sql` 执行。
- 价格来自版本化本地价格快照，缓存命中率、相对全 input miss 的节省率、peak 流量占比和实际成本由确定性代码计算，不能让模型从文本重新算。
- SQL 失败、价格缺失、窗口/时区不完整时，返回结构化 `coverage.complete=false`，不启动模型，也不输出猜测金额。
- 完整 Bundle 生成后，才可选择启动成本 Agent，把 Bundle 作为只读上下文让模型解释口径、覆盖范围和不确定性。只要请求仅要求“计算指标并返回数值”，可以完全不调用模型；只有“解释为什么、给出建议、比较异常”才调用模型。

这会保留现有 `sql` MCP 工具给受控的研发/兼容场景，但四个业务 Agent 的成本接口不再依赖任意 SQL。后续可将 `sql` 从成本 Agent 的 `allowedTools` 移除，完成迁移后再删旧路径。

## Controller 与 A2A 迁移边界

建议新增一个平台内部接口，而不是在 A2A 服务中复制逻辑：

```ts
interface TaskExecutor {
  execute(input: ValidatedTaskInput, ctx: ExecutionContext):
    Promise<{ mode: 'deterministic' | 'hybrid'; bundle?: EvidenceBundle; response?: string }>
}
```

`drain()` 的顺序改为：校验后的输入 -> `TaskExecutor` -> 若返回 `needsModel` 才调用现有 runner -> 保存统一的 `evidence`。A2A 的 `submit/get/list/cancel/stream` 保持不变；任务状态仍是 queued/running/terminal，确定性执行也必须经过队列、超时、取消、幂等、审计和相同的 task store。

需要明确记录：`executionMode`、`bundleId`、`bundleHash`、`modelInvoked`、`adapterVersion`。模型未调用时，不伪造 sessionId 或模型用量，使用 `usage: unavailable`/`reason: model_not_invoked`。

## 测试与 Benchmark 迁移

第一阶段至少增加以下测试，不需要访问线上数据：

- `LogQueryFactAdapter` 四种模式的参数映射、环境隔离、size 上限、CLI 错误和脱敏；断言 runner 未被调用。
- `CostFactAdapter` 的固定 SQL 模板、禁止任意 SQL、价格缺失、时区边界、三种百分比公式和小数精度；断言 runner 未被调用。
- Controller 的确定性任务仍产生完整状态历史、任务证据和审计，A2A 客户端仍可查询、取消和读取结果。
- Evidence Bundle 相同输入得到相同 `resultHash`；Bundle 变更会被审计发现。
- 兼容性测试：旧的自然语言 prompt 仍走原有 Agent 路径，结构化 `data`/`payload` 走旁路。

Benchmark 应从“模型回答包含几个字符串”迁移为两层：

1. `fact-contract`：固定 fixture 下精确比较结构化 facts、公式、覆盖状态和 Bundle hash；这部分应 `modelInvoked=false`。
2. `judgment-quality`：把同一 Bundle 给 Kimi/候选模型，盲评解释、证据引用和不确定性；不得重新查询工具。

第一批可完全不调用模型的 case：

- 日志查询四种合法结构化模式、缺少范围、未知字段、超限和明确错误回显。
- 成本审计的闭合聚合 fixture、缺价格/时区/窗口、指标口径分离和隐私拒绝。

需要模型的 case：事故严重度和候选归因、质量维度语义判断、成本异常解释和自然语言意图抽取。即使这些任务使用模型，也应只读 Bundle，不再让模型自由拼 SQL 或日志参数。

## 权限、风险与暂不做事项

- 不给 Controller 新增生产写权限，不开放外部联网，不改变 Tailscale/loopback/A2A bearer 边界。
- 适配器调用现有只读 CLI/MCP；其工作区路径、环境枚举、时间窗和输出大小必须继续封闭。
- 不把事实适配器扩展成通用 SQL 引擎，不让模型提交“可执行查询计划”。
- 不在本阶段引入分布式队列、第二套 task store、复杂观测栈或自动发布。
- 成本计费仍需 provider usage 接口支持；确定性旁路只能准确记录“模型是否调用”和计算结果，不能凭 wall time 猜 token 费用。

## 实施顺序与验收

1. 先加 `EvidenceBundle`、`TaskExecutor` 类型和内存/fixture 适配器，跑单元测试。
2. 接入日志旁路，新增结构化 Console/A2A case，确认四种模式零模型运行。
3. 接入成本固定模板和计算器，完成闭合 fixture Benchmark；保留旧 Agent 作为回滚开关。
4. 把 incident/quality 改成 Bundle-only 输入，再做同 Bundle 的模型对照。
5. 观察 7 天：确定性成功率、模型调用率下降、p50/p95、失败原因和人工接受率。

阶段完成条件：日志结构化请求 `modelInvoked=false` 且 facts 可复算；成本闭合 fixture 的事实层 100% 精确；A2A 协议测试全绿；旧自然语言路径仍可回滚；权限、审计和任务状态没有回归。

## 评审结论

当前最有性价比的优化不是换 Kimi K3，也不是换 harness，而是先缩小模型的责任范围。把能确定的事实和公式拿回程序，能直接降低用量、减少幻觉、让 Benchmark 有明确真值，也为之后比较模型和 harness 提供同一份输入。完成这一阶段后，才有资格用“每个被接受业务结果的成本和质量”比较 Kimi、其他模型和 DSH SDK。
