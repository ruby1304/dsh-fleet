# Phase 3 Shadow Runtime Checkpoint（P1 修复版）

时间基线：2026-08-21（Asia/Shanghai）

执行仓：`dsh-fleet-worktrees/experiment-shadow-loop-v1`

分支：`codex/experiment-shadow-loop-v1`

Phase 3 原提交：`6db814ea7d75dfaa3ce1eb145a3a7872ed110172`

## 结论与边界

独立验收证明原提交 `6db814e` 存在跨 cycle 重复计分、嵌套 measurement 夹带、RunRecord 自封后语义漂移、跨 Deployment 重放失效，以及三文件顺序 rename 不可恢复等 P1。该提交只能视为 candidate，不能作为已验收 checkpoint。

本修复把这些 P1 收口，但仍只是一份离线 frozen-fixture Shadow checkpoint：没有读取凭据，没有调用模型或 provider，没有连接 m5，没有重启或激活 live 服务，没有触碰 Production，也没有把 7–14 天观察、真实成本、人工 blind review 或认证传输说成已经完成。

旧长期 Goal 仍覆盖 B0/O1 对照、长期 Shadow、成本和人工评审，本轮没有调用 `create_goal` 或 `update_goal`，没有虚假关闭长期目标。

## Live 只读基线

- Host：`m3-mac.local`
- Live 仓 / 分支 / HEAD：`dsh-fleet` / `codex/agent-runtime-v1` / `c8497b7108d3c57a8ca2830a75f92d3a4225a49d`
- Live 工作树：预检时 clean
- launchd：`com.ruby.aibaji-agent-platform`，PID `6429`，实际程序 `<live-repo>/platform.mjs`
- 唯一监听：`127.0.0.1:3214`
- 无凭据 `/health`：HTTP 401；只证明认证边界生效，不冒充 authenticated health

本轮没有对 live 仓或服务执行写入、restart、activate。

## P1 修复

- Campaign 冻结完整 suite/case/output RunContract；append 不再只相信可自行重封的 `recordDigest`。
- 每条 RunRecord 独立校验 suite、case、fixture、Release、Deployment、truth、lifecycle、timing、status、hard gate、output 和 evidence 引用。
- count/token 必须是非负 safe integer；cost 必须是非负整数字符串、三位大写 currency 和合法逻辑 source ref；所有 measurement value 都是 exact-key。
- 同一 Campaign 内 `sourceRunId` 和 `recordDigest` 全局唯一。只有同一个完整 cycle 的逐字节等价重放幂等；换 cycleId/sequence 重复使用旧 RunRecord 必须拒绝。
- 旧完整 cycle 的重放先按它冻结的 `deploymentRevisionDigest` 解析，不再错误绑定当前 Deployment revision。
- `experiment.automatic` 只有完整 cycle 且每条 expected output/hard gate 都通过时才通过；`usage.cost-observed` 必须同时满足需要的 usage 与 cost，不能只看 cost。
- Deployment history 校验 ID、digest 唯一性、revision 连续性、时间顺序和嵌套 exact-key；cycle/observation 的时间和 primitive 类型闭合。
- Manifest 对 producer、implementation、artifacts、checkpoint、outbox、ingressMetadata 全部 exact-key，并固定 project 与仓内相对路径。

## 可恢复事务

`shadow-campaign-transaction.json` 是唯一权威提交点。脚本先原子 rename transaction，再物化 checkpoint、outbox、manifest；transaction 同时记录目标 SHA 和上一代允许的 SHA。

启动时脚本必须读取并验证 transaction 与 manifest：

- 派生文件缺失，或仍是 transaction 明确记录的上一代 SHA，才允许恢复；
- 任意其他漂移 fail closed，不会静默覆盖；
- 首次从 `6db814e` 迁移时，旧三件套必须逐字节等于 Git HEAD 中已跟踪产物，并通过旧 manifest 的结构、digest、producer、artifact、ingress 和脱敏闭合检查；
- `transaction`、`checkpoint`、`outbox`、`manifest` 四个中断点都有真实子进程故障注入测试，重启后恢复且再次重放不改字节。

## 当前 checkpoint

- Campaign：`aibaji-business-auditor-shadow-v1`
- Window：`phase3-window-20260821`
- Cycle：`phase3-cycle-0001`，sequence `1`
- Truth：`live=false`、`recorded=true`、`simulated=false`、`basis=frozen-fixture`
- Schedule：1 candidate × 2 cases × 3 seeds = 6 observations
- 结果：6/6 deterministic hard gates passed；模型调用 0；token usage 与 cost 均为 `not-applicable`
- 计划：14 cycles；当前 1/14
- 已通过 gate：`experiment.automatic`
- 保持 hold：cycle coverage、真实 7 天 Shadow、真实 usage/cost、human blind review、Production promotion
- State digest：`0e4047cfd7e2de49a389ab719b9d7c8c0b652d317f3f1ff5710a62db18f4fd46`
- Outbox envelope digest：`92878f474533bf2865c83ecf39df27ca2a535339e4fb863dc82255f043c2a27f`
- Manifest digest：`897c6c071c3e27d2a4821b9e9cc8384b7b3c1607894c97fa98ad59890cd8ca17`
- Transaction digest：`a5b746efeb81a8aa698b990290d0bfea751e659009c23e547419919a160506e4`

Outbox 只表示 `transferPrepared=true`、`authenticatedTransfer=false`；没有 ingress endpoint、认证材料或“已发送”声明。

## 确定性续跑

同一完整 cycle 的精确重放保持幂等：

```bash
rtk pnpm build
rtk node scripts/shadow-campaign-checkpoint.mjs phase3-cycle-0001 1 2026-08-21T03:36:46.201Z 2026-08-21T03:36:46.209Z b93aaca19ab2d57bf1d66427990564658b58651a
```

新 cycle 不能再使用 native bundle 中那 6 条旧 RunRecord。必须提供仓内相对路径下、已脱敏、sourceRunId/recordDigest/lifecycle 均为本轮新产生的 RunRecord 数组：

```bash
rtk node scripts/shadow-campaign-checkpoint.mjs phase3-cycle-0002 2 2026-08-22T03:36:46.201Z 2026-08-22T03:36:46.209Z b93aaca19ab2d57bf1d66427990564658b58651a fixtures/cycle-0002-run-records.json
```

该命令仍只证明 checkpoint 机制。即使离线时间戳跨过七天，也不能满足真实 Shadow 时长 gate。

## 产物 SHA-256

- `src/platform/shadow-campaign.ts`：`65b7f3c93b1357b48471d24cd2af42c03c0c728f1c0230c2a2dfc8fdf38c0b16`
- `scripts/shadow-campaign-checkpoint.mjs`：`d40e31cf1e9bf42dcc38f7b2c8cfb0fb7a17e6f330d802984fbb726b483f5a33`
- `shadow-campaign-checkpoint.json`：`793a8bfb221764f8a6e6ba0f4236f675508ae9bfb743ed9dad3a9c8673a6eb7f`
- `shadow-campaign-outbox.json`：`ae97eef22f1417debbf2c85d03436e25d2c7fe1bc62e5314a55a6b4c2e7f2274`
- `shadow-campaign-outbox-manifest.json`：`1df60532791b6d0a2fef14d8f1493bf3c97e962c84d90a412497c7d79cd9a32d`
- `shadow-campaign-transaction.json`：`b0fb8d53f0bbe3f0721f7756d79cb0ab228b9553bb777943dd7966aa77bf4778`

## 验收证据

- 聚焦测试：`tests/platform-shadow-campaign.test.ts`，17/17 通过。
- Full check：25 个测试文件、174/174 测试通过；typecheck 与 build 通过。
- Full-check evidence manifest SHA：`9d3eb28c19a4f1a243ef69e71e0156aa8448f48565e4541e2bfcb513c99b7bea`
- Raw check log SHA：`8496b9679815798085ae4b35ac1ff9ab62e966615b35815892ea97593ba4c44c`
- 原始日志只保存在 repo 外的受限 evidence 目录，不进入 handoff 或 Git。

仍需独立完成：真实 7–14 天 Shadow observation、真实 provider usage/cost、独立 human blind review、受认证 ingress 接收与回执、Production promotion decision。
