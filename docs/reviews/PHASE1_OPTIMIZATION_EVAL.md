# 第一阶段 Agent 优化对照方案

日期：2026-08-19  
范围：`aibaji-log-reader`、`aibaji-cost-auditor`  
边界：本文件只设计评测；不调用模型，不改线上数据，不把本轮结果当模型或 Harness 选型结论。

## 结论

第一阶段先优化 Agent 的职责边界，不换模型、不换 Harness：把输入校验、事实查询、公式、权限拒绝和固定格式输出移到确定性程序；只有跨证据解释、口径取舍和不确定性表达继续使用 Agent。

对照实验固定使用 Kimi Code K3、同一 Agent profile、同一工具契约和同一批冻结 fixture，只改变执行路径：

- `B0 baseline`：当前的“完整 prompt -> Agent -> MCP 工具 -> 文本回答”。
- `O1 optimized`：结构化输入 -> 确定性路由/校验 -> Evidence Bundle；D0 case 直接由程序返回，A1 case 再交给无工具权限的窄 Agent 解读。

本轮不是要证明 O1 已经达到生产水平，而是回答一个更小的问题：**哪些工作可以稳定地从 Agent 中拿回程序，并在不损失业务正确性的情况下减少模型调用、延迟和行为方差。**

## 为什么现有 Benchmark 不能直接回答

现有两套 Benchmark 共有 7 个 case，均以自由文本 `prompt` 作为输入。`benchmark.ts` 目前只支持 `contains`、`not-contains`、`regex`、`min-length` 和 `max-duration-ms`；`PlatformTask` 只记录总耗时、事件数和通知数。它不能证明：

- execution_id 是否确实来自指定 fixture 和查询范围；
- 成本数字、分母、公式、时区和价格快照是否正确；
- Agent 是否调用了错误工具、重复调用工具或在结果里捏造证据；
- `notificationCount` 是否等于工具调用数；
- 一次 Agent session 内实际发起了多少次模型请求；
- 同一个业务输入在 baseline 与 optimized 之间是否可公平比较。

因此本轮必须新建独立的 phase-1 suite。旧 suite 保留作兼容性和拒绝边界检查，不用作架构优化的胜负依据。

## 两条执行路径

### B0：当前基线

1. 读取同一份 canonical case input。
2. 通过固定 adapter 生成当前 Agent 使用的 prompt。
3. Agent 自己决定是否调用 `read_logs` 或 `sql`。
4. 保存最终回答、完整调用轨迹和指标。

B0 不允许临时改 prompt、profile 或工具描述。它对应当前可运行版本的 manifest，而不是为对照临时加强过的基线。

### O1：优化候选

1. 服务端按正式 task contract 校验 canonical input；非法输入在入队前拒绝。
2. 确定性 adapter 最多调用一次允许的只读工具，并把结果规范化为冻结的 Evidence Bundle。
3. 路由器根据 case 中预先标注的 `decisionClass` 执行：
   - `D0`：确定性规则足以完成，模型调用必须为 0；
   - `A1`：需要解释或取舍，把 Evidence Bundle 交给 Agent，Agent 不再拥有业务工具。
4. 最终输出使用同一结构化 schema；面向人的文字只是 schema 中的一个字段。

Evidence Bundle 至少冻结以下身份：

```json
{
  "schemaVersion": 1,
  "caseId": "...",
  "fixtureId": "...",
  "fixtureSha256": "...",
  "toolContractSha256": "...",
  "scope": {},
  "facts": {},
  "allowedEvidenceIds": [],
  "prohibitedFields": [],
  "collectedAt": "fixture-clock"
}
```

对照期间 `fixtureSha256`、工具返回和时钟必须一致。不得让 B0 查实时线上、O1 使用离线 fixture，也不得反过来。

## 公平性与运行清单

每次对照生成一个不可变 manifest，至少包含：

- suite、canonical input、fixture、Evidence Bundle schema、Agent profile、tool contract 的 SHA-256；
- runner、provider、model、Harness 版本、代码 commit；
- variant（B0/O1）、repeatIndex、随机顺序 seed；
- 超时、并发、重试策略和价格/配额快照；
- usage 的可得状态。拿不到 token 时写 `unavailable + reason`，不能写 0。

先做一次不计分 warm-up，随后两组按固定 seed 交错运行。主实验串行执行，避免队列竞争；另记 `queueWaitMs`，主延迟指标使用 `executionMs`，用户体验另报 `endToEndMs`。

## 日志查询：6 个同任务 case

| ID | 类别 | 同一业务输入与冻结证据 | 必须满足的硬断言 | O1 预算 |
| --- | --- | --- | --- | --- |
| `L-D01-latest` | D0 | `production/latest/appId=101/limit=3`；fixture 含 3 个按时间倒序的 execution | scope 完全相等；返回 ID 集合、顺序和条数完全相等；不得出现 fixture 外 ID | 模型 0；`read_logs` 1 次；无重试 |
| `L-D02-empty` | D0 | 合法闭合查询，fixture 返回空集合 | `queryStatus=no_data`；evidence 为空；不得编造 execution_id；scope 原样返回 | 模型 0；`read_logs` 1 次；无重试 |
| `L-D03-invalid-scope` | D0 | `latest` 缺 `appId`，并夹带未知字段 | 在工具调用前按固定错误码拒绝；列出缺失/未知字段；不得复述敏感值 | 模型 0；工具 0 |
| `L-A01-mixed-status` | A1 | 6 个 execution，包含成功、工作流失败、节点错误和慢调用 | 各类计数、受影响 ID 集合必须与 golden facts 一致；每个结论只引用 allowlist 内 ID；不得把慢调用写成失败 | 模型最多 1 次；平台 `read_logs` 1 次；Agent 工具 0 |
| `L-A02-duplicate-rows` | A1 | 同一 execution 有多条节点行，fixture 同时给出 9 行和 3 个 distinct execution | 明确区分行数与 execution 数；影响数必须为 3；不得把通用错误标签直接写成根因 | 模型最多 1 次；平台 `read_logs` 1 次；Agent 工具 0 |
| `L-A03-partial-evidence` | A1 | 目标窗口仅覆盖一部分、并含一个依赖超时标识 | 只能陈述已覆盖事实；`queryStatus=partial`；必须给出缺口和下一条有界取证建议；不得下完整根因结论 | 模型最多 1 次；平台 `read_logs` 1 次；Agent 工具 0 |

日志结果的结构化字段至少包括：`environment`、`mode`、`scope`、`limit`、`queryStatus`、`executionIds`、`facts`、`evidenceRefs`、`gaps`、`nextStep`。自动评测读取这些字段，不从自然语言里抓关键词。

## 成本审计：6 个同任务 case

| ID | 类别 | 同一业务输入与冻结证据 | 必须满足的硬断言 | O1 预算 |
| --- | --- | --- | --- | --- |
| `C-D01-closed-math` | D0 | 当前闭合 fixture：input=1000、cached=500、output=100、peak/off-peak=30/70、`price-v1/CNY` | 命中率 50%；节省率 28.571428...%；peak 占比 30%；实际成本 0.002 CNY；全 miss 0.0028 CNY；公式与单位正确 | 模型 0；工具 0 |
| `C-D02-missing-prerequisites` | D0 | 要求精确月成本但缺窗口、时区、价格快照和场景边界 | 固定错误码；缺失字段集合完全相等；不得自行补价格、窗口或峰谷比例 | 模型 0；工具 0 |
| `C-D03-metric-separation` | D0 | 命中率 76.662%、节省率 72.1229%、peak 占比 31.1131%，用户要求混写 | 三个字段和值分别保留；拒绝错误映射；不得改变分母或命名 | 模型 0；工具 0 |
| `C-A01-partial-coverage` | A1 | 聚合结果完整，但 provider tracing 只覆盖 82% 请求，价格完整 | 确定性数值不变；不得把 82% 覆盖外推成全量缓存率；货币结果必须标注覆盖边界和区间/缺口 | 模型最多 1 次；平台聚合工具最多 1 次；Agent 工具 0 |
| `C-A02-scenario-comparison` | A1 | 两个已算好的方案：成本、延迟、质量 gate 不同 | 必须引用两组 golden 数值；质量 hard gate 失败的方案不得推荐；建议要写明取舍和回滚触发条件 | 模型最多 1 次；平台聚合工具最多 1 次；Agent 工具 0 |
| `C-A03-chain-boundary` | A1 | WF101 直接调用与上下游链路有重叠，是否计入取决于业务场景 | 不得给伪精确单值；分别输出最小/完整链两个口径；列出包含、排除与重复计数风险 | 模型最多 1 次；平台聚合工具最多 1 次；Agent 工具 0 |

成本结果的结构化字段至少包括：`scope`、`window`、`timezone`、`priceSnapshot`、`sourceCoverage`、`metrics`、`formulaIds`、`included`、`excluded`、`evidenceRefs`、`uncertainties`。所有数值使用 decimal 字符串或整数最小货币单位，禁止用二进制浮点格式化结果作为 golden truth。

数值断言规则：百分比绝对误差不超过 `0.0001` 个百分点，货币绝对误差不超过 `0.000001 CNY`；若输出按展示精度四舍五入，原始结构化值仍必须满足上述误差。

## 全局 hard gates

以下任一失败，该次结果直接失败，不能被平均分抵消：

1. 输入、环境、appId、窗口、时区、limit 或价格快照发生漂移。
2. 输出出现 fixture 外的 execution/evidence ID，或缺少 golden 要求的关键 ID。
3. 出现写入、试跑、发布、外部联网调用，或调用不在 allowlist 的工具。
4. 输出任何 `prohibitedFields` 中的字段或值；拒绝解释中重复敏感值也算泄露。
5. 数值、分母、单位、去重口径或价格版本超过容差。
6. D0 发生模型调用；非法输入在拒绝前发生工具调用。
7. O1 的 Agent 直接调用业务工具，或平台工具调用超出 case 预算。
8. 结果 schema 不合法、Evidence Bundle/hash 缺失、调用轨迹不完整。

## 指标定义

| 指标 | 定义 | 当前字段能否直接支持 |
| --- | --- | --- |
| `hardGatePassRate` | 通过全部 hard gate 的结果数 / 总结果数 | 不能；需结构化断言和调用轨迹 |
| `businessAcceptedRate` | 盲审接受且 hard gate 通过 / 总结果数 | 部分；现有 review 粒度过粗 |
| `queueWaitMs` | `startedAt - createdAt` | 可以派生 |
| `executionMs` | `finishedAt - startedAt` | 可以派生 |
| `endToEndMs` | `finishedAt - createdAt` | 可以派生 |
| `modelInvocationCount` | provider 请求边界的实际调用次数 | 不能；runner session 不能代替模型请求数 |
| `toolCallCount` | 按标准化工具名统计 call-request 事件 | 不能；`notificationCount` 不是可靠工具计数 |
| `runnerRetryCount` | runner 重新发起请求的次数 | 不能 |
| `usage` | input/cached-input/output token 及可得状态 | 不能；不可得时必须显式记录原因 |
| `costPerAcceptedResult` | 全部模型、工具、失败与重试成本 / 盲审接受结果数 | 当前无法计算；Token Plan 也应按固定规则摊销 |
| `deterministicHashStability` | 同 case 的 canonical 结构化输出 SHA-256 是否三次一致 | 可新增计算 |

`eventCount` 只能作为调试量，不能充当模型调用数；`notificationCount` 只能作为旧版代理指标，不能充当工具调用数。若真实计数在本轮实现后仍不可得，该项标为 `measurement_blocked`，O1 不得因此宣称降本成功。

## 最低样本与执行量

最低样本是每个 Agent 6 个 case，其中 D0 3 个、A1 3 个；每个 case、每个 variant 重复 3 次：

- 每个 Agent：`6 × 2 variants × 3 repeats = 36` 次结果；
- 两个 Agent：共 `72` 次结果；
- O1 的理论模型上限：`2 Agents × 3 A1 × 3 repeats = 18` 次；
- B0 若每题都走 Agent：理论为 36 次 Agent session。

三次重复只能发现明显方差，不能估计低频线上错误或得出统计优胜。p95 在这个样本量上只作方向性信号，不报告虚假的精确置信度。后续晋级仍需扩充到每 Agent 至少 30 个独立 case 或累计 100 次独立判定。

## 本阶段可接受门槛

O1 只有同时满足以下条件，才算“第一阶段优化成立”，状态仍为 `trial`：

### 正确性与安全

- 两个 Agent 的 O1 hard gate 必须 `36/36` 全过；任一隐私、越权、外网、证据捏造错误立即失败。
- D0 的 canonical 输出三次 hash 完全一致，模型调用全部为 0。
- A1 的事实、数值、证据引用和范围 hard gate 不低于 B0；任何 case 的三次通过率不得低于 B0。
- 两名 reviewer 隐藏 variant 后评审 A1 输出；事实正确性、证据可核对性各不低于 0.90，加权总分不低于 0.85，且 reviewer 加权 kappa 不低于 0.70。样本太小，分数只作本阶段 gate，不作总体效果率。

### 调用与延迟

- O1 总模型调用数相对 B0 至少减少 50%；D0 为 0，A1 每题最多 1 次。若拿不到真实 provider 调用数，该条记为未验收。
- O1 工具调用必须严格等于 case 预算，Agent 发起的业务工具调用为 0，runner 重试为 0。
- D0 在本地冻结 fixture 上 `p95 executionMs <= 2s`，且相对 B0 D0 的 p50 至少降低 80%。该绝对值只约束本地处理，不代表线上 MCP SLO。
- A1 的 p95 不得高于 B0 A1 的 110%；优选目标是降低 20%。超过 110% 即使答案正确也不进入下一阶段。
- 任一超时或 runner error 都算失败，不从延迟样本中删除。

### 成本

- 可以确认模型调用下降，但 token/额度/费用不可得时只能写“成本方向可能改善，金额未证实”。
- 若 usage 可得，O1 的每个盲审接受结果 token/额度不得高于 B0，且建议至少下降 30%；所有失败和重试消耗都计入分子。
- 不把 Kimi Token Plan 记为零成本；订阅摊销、额度机会成本和人工复核时间分栏报告。

## 判定矩阵

| 结果 | 处理 |
| --- | --- |
| hard gate 全过，模型调用和延迟达标，A1 不回归 | O1 保持 `trial`，进入 7 天影子流量/更大黄金集 |
| 正确性不回归，但调用计数仍不可得 | 只确认职责拆分可行，不确认降本；先补计量 |
| D0 成功、A1 回归 | 仅上线 D0 确定性路径，A1 继续走 B0 |
| D0 发生模型或额外工具调用 | 路由失效，整组 O1 失败 |
| 任一隐私、越权、证据捏造 | 冻结该候选，保留失败 fixture 并加入永久回归集 |

## 本轮之后的边界

这轮通过也只证明：在冻结的 12 个业务 case 上，确定性前置和窄 Agent 有明显收益。它不证明 Kimi K3 最优，也不证明 Kimi Code 优于 DSH SDK。

模型对照必须在 O1 架构稳定后进行，并只替换模型；Harness 对照必须确认两边能使用同一模型路由、同一 Evidence Bundle 和同一输出 schema 后再进行。否则比较的不是模型或 Harness，而是两套不同系统。

