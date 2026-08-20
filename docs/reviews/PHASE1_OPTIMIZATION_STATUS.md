# 第一阶段 Agent 优化状态

更新时间：2026-08-20

## 结论

第一阶段的工程优化已经落地到 Shadow 试运行，但不能写成“全部完成”或“生产成熟”。当前状态是：日志查询的确定性路径已验证，成本审计的闭合 fixture 计算已验证，四个 Agent 的运行、A2A、审计和发布闸可用；模型/Harness 的效果与成本优选仍未完成。

## 已完成并有运行证据的部分

- `aibaji-log-reader` 的结构化查询经过 Controller 队列，调用受限的 `read_logs` MCP，生成 Evidence Bundle，并记录 `executionMode=deterministic`、`modelInvoked=false`、`toolCallCount=1`；真实 Shadow 生产只读探针已成功。
- `aibaji-cost-auditor` 的闭合 fixture 由确定性公式计算，覆盖缓存命中率、成本节省率、peak 流量占比、实际成本和全 miss 基线；零 token、零调用和价格快照边界有测试。线上自由 SQL 尚未迁移成固定指标服务。
- 确定性路径和 Agent 路径共用同一 Controller、任务存储、状态历史、取消、幂等、A2A 和 hash 链审计，没有旁路执行。
- 发布系统已实现 Dev -> Eval -> Shadow 的顺序闸、版本化 manifest、Benchmark 身份绑定、生产只读探针、冻结和逐级回滚；生产 promotion 仍被 human review 与 shadow scorecard gate 阻断。
- 控制台已展示 Agent 执行模式、模型是否调用、工具调用数和 Evidence Bundle 标识；Playwright 桌面/`393x852` 手机回归无布局阻断。
- 当前代码验证：`pnpm typecheck` 通过，Vitest `21` 个文件、`132` 个测试通过，六个构建目标通过；重启后 healthz 200、审计有效、四个 Agent ready，A2A registry 返回四个 Agent Card。

工具契约另有版本边界：`dsh-aibaji-plugins` 的 `read_logs` 参数映射和模式化必填校验已在 `86df83b` 修正并通过 6 个测试，但该提交晚于当前 Shadow manifest。它必须进入下一份 release manifest，并重新跑 Eval/Shadow 证据，不能回写成当前 release 已验收。

## 尚未完成的部分

1. 评测设计中的 B0/O1 完整对照尚未执行。还缺两个目标 Agent 各 6 个 case、两种路径、每 case 三次重复的 72 次结果，以及结构化 hard gate 和盲审记录。
2. 当前 Kimi Code K3 是可运行的 incumbent，不是经过同任务模型对照后的胜者。尚无同模型 Kimi Code/DSH SDK Harness 对照，也没有 challenger 模型结果。
3. Kimi Code 当前没有向平台提供 task-level input/cached/output token 和费用明细，因此只能记录“模型是否调用”；不能声称具体金额节省或成本最优。usage 不可得必须保持 `unavailable`。
4. 四个 Agent 的人工 Benchmark review 仍需独立业务 reviewer；Shadow 仍需 7-14 天 scorecard，才能讨论 7x24 可靠性或 Production promotion。
5. A2A 仍是单一 tailnet owner 的共享 bearer/principal，任务正文保留、留存和多调用方配额尚未达到多人生产标准。

## 下一阶段入口

先补真实 provider 调用计量和冻结 fixture 的 B0/O1 结果，再做模型对照；Harness 对照必须固定模型路由、工具契约、Evidence Bundle 和输出 schema。任何结果都要同时报告 hard-gate 通过率、人工接受率、p50/p95、usage 可得性和每个接受结果的成本，不能用事件数或通知数代替 token/工具调用。
