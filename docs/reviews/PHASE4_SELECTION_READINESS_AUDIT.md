# Agent 第一阶段选型优化：Phase 4 完成度审计

日期：2026-08-21

当前基线：`codex/experiment-shadow-loop-v1` / `cd524854146784a2b3c4355fd4c854efce7b2d20`

## 审计结论

长期目标尚未完成。当前证据已经证明 O1 的两块确定性能力可行：日志查询能由平台校验范围并只调用一次 `read_logs`，闭合成本 fixture 能由固定公式计算；Phase 1–3 又补齐了 Release/Deployment 分离、重复实验记录、严格 native contract、Shadow campaign、脱敏 outbox 和崩溃恢复。

这些证据仍不能推出“O1 已优于 B0”，更不能推出 Kimi K3、Kimi Code 或某个 Harness 最优。规划中的两个 Agent × 6 cases × B0/O1 × 3 repeats 共 72 条同任务结果没有执行；真实 provider 请求数、token、费用、盲审和 7–14 天 Shadow 也没有完成。

## 逐项完成度

| 目标要求 | 当前直接证据 | 判定 |
| --- | --- | --- |
| 日志查询的确定性输入校验、只读取证和 Evidence Bundle | `src/platform/log-query.ts`、`src/platform/deterministic.ts`、`aibaji-log-reader` 0.1.5 Shadow probe | 已有纵切片；黄金集不足 |
| 成本审计的事实计算从模型移出 | 闭合 cost fixture、公式断言和 0 模型调用记录 | 已有纵切片；仅覆盖闭合 fixture |
| 模型只保留跨证据解释和取舍 | `PHASE1_OPTIMIZATION_EVAL.md` 的 D0/A1 边界 | 只有设计；A1 未形成同任务对照 |
| B0/O1 公平前后对照 | 12-case/72-result 方案 | 未执行；没有同 fixture 的 B0 结果 |
| 效果 | O1 frozen fixture hard gate；旧 Benchmark 字符串断言 | 只能证明局部契约，不证明业务非劣 |
| 延迟 | 零散任务 wall time；Experiment RunRecord timing | 没有 B0/O1 同条件 p50/p95 |
| 模型调用与 token usage | O1 `modelInvoked=false`；Kimi task-level token 未暴露 | O1 可证明为 0；B0 请求数和 token 不可得 |
| 成本 | 闭合业务成本公式；Kimi Token Plan 事实 | 不能计算模型成本或每个接受结果成本 |
| 安全性 | 只读工具 allowlist、无外网、脱敏 native/transaction、Promotion hold | 离线与只读边界较强；多人 principal/留存仍不足 |
| 模型/Harness 选型 | Kimi K3/Kimi Code 当前可运行 | 只是 incumbent，不是 Benchmark 胜者 |
| 7×24 成熟度 | launchd、恢复、审计链、A2A、Shadow checkpoint | 仍缺长期 scorecard、恢复演练和多调用方隔离 |

## 当前 P0 缺口

1. `EvidenceBundle` 使用随机 UUID 和当前时间，`inputHash` 使用非 canonical `JSON.stringify`；任务里保存的 `bundleSha256` 实际是 `resultHash`，不是整包 digest。
2. Agent 路径没有把模型请求数、token、费用和重试的“不可得”作为结构化事实保存；`eventCount`、`notificationCount` 仍容易被误读为调用计量。
3. 成本 fixture 使用二进制浮点做 golden 计算，尚未完全落实评测方案要求的 decimal/最小货币单位边界。
4. 现有 Benchmark 仍以少量自由文本和字符串断言为主，未落地 12 个结构化 case 的集合、数值、证据引用和禁止字段 hard gate。

## 本阶段最小但不缩水的实施范围

Phase 4 先完成所有 B0/O1 对照都依赖的公共底座：

- Evidence Bundle 改为 exact-key、canonical、内容寻址、可复算的 V2；只保存事实、覆盖、来源 digest 和脱敏引用，不保存原始 prompt/response/log。
- `TaskEvidence` 对 model invocations、tool calls、usage、cost、runner retries 分别记录 `available`、`unavailable` 或 `not-applicable`；不可得绝不写 0。
- O1 的日志/成本路径给出真实的零模型、工具预算和 usage/cost 不适用证明；B0 Agent 路径明确写 provider/task-level 计量不可得。
- 下一步再把 12 个结构化 case 接到同一个 Experiment Runner。没有真实 B0 provider 运行和盲审前，只能形成 selection-ready contract，不能宣布优化胜出。

## 成熟度结论

平台当前仍是约 L1.5/4 的单 owner、只读 trial 平台。Phase 3 提升了 Shadow checkpoint 的可恢复性，但没有改变业务效果、单位经济和长期可靠性的证据边界。完成上述 P0 后，可称“具备可复现选型实验的计量与证据底座”；只有 72 条同任务结果、独立盲审、真实 usage/cost（或明确可接受的替代口径）和长期 Shadow gate 都闭合后，才可更新为“第一阶段选型优化成立”。
