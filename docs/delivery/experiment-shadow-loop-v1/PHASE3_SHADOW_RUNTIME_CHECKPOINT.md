# Phase 3 Shadow Runtime Checkpoint

时间基线：2026-08-21（Asia/Shanghai）

执行仓：`dsh-fleet-worktrees/experiment-shadow-loop-v1`

起始分支 / HEAD：`codex/experiment-shadow-loop-v1` / `b93aaca19ab2d57bf1d66427990564658b58651a`

## 本轮边界

本轮只把 Phase 2 的一次性 frozen bundle 接成一个可恢复的离线 Shadow campaign。没有读取凭据，没有调用模型或 provider，没有连接 m5，没有重启或激活 live 服务，没有碰 Production，也没有把 7–14 天观察、真实成本或人工 blind review 说成已经完成。

开工时 `get_goal` 返回原有长期目标为 `blocked`；收尾再次复核时，同一目标由工具返回 `active`。其范围仍包含 B0/O1 对照、长期 Shadow、成本和人工评审。本轮没有调用 `create_goal` 或 `update_goal`，没有虚假关闭、重建或改写目标；这里记录的是该长期目标下一个边界明确、已经完成的 Phase 3 checkpoint。

## 只读 live 基线

- Host：`m3-mac.local`
- Live 仓：`dsh-fleet`
- Live 分支 / HEAD：`codex/agent-runtime-v1` / `c8497b7108d3c57a8ca2830a75f92d3a4225a49d`
- Live 工作树：预检时 clean
- launchd：`com.ruby.aibaji-agent-platform`，PID `6429`，实际程序 `<live-repo>/platform.mjs`
- 监听：唯一 `127.0.0.1:3214`
- 无凭据 `/health`：HTTP 401；这只证明认证边界生效，不能冒充已完成 authenticated health

## 最小纵切片

`src/platform/shadow-campaign.ts` 提供：

- 冻结的 Release identity 与可追加的 Deployment revision history；
- 由 suite 的 candidate × case × seed 动态生成的确定性 schedule；
- campaign / window / cycle / observation 的 append-only digest chain；
- 相同 cycle 重放幂等，冲突重放、重复 observation、乱序 sequence 拒绝；
- 可接受 partial cycle 的 partial scorecard；
- 在真实时长、真实成本、独立人工 review 未满足时强制 `productionPromotionAllowed=false`；
- 只含 identity、sequence、digest 和 truth metadata 的 outbox，不含原始 prompt、response、日志、业务原文、凭据或 ingress endpoint。

## 首个 checkpoint

- Campaign：`aibaji-business-auditor-shadow-v1`
- Window：`phase3-window-20260821`
- Cycle：`phase3-cycle-0001`，sequence `1`
- 数据真相：`live=false`、`recorded=true`、`simulated=false`、`basis=frozen-fixture`
- Schedule：1 candidate × 2 cases × 3 seeds = 6 observations
- 结果：6/6 deterministic hard gates passed；模型调用 0；token usage 与 cost 均为 `not-applicable`
- 计划：14 cycles；当前 1/14
- 已通过 gate：`experiment.automatic`
- 保持 hold：cycle coverage、真实 7 天 Shadow、真实成本、human blind review、Production promotion
- State digest：`de1c3be0e5a042fcbb57e6be8e7c90e6332ec9cf34567f2c2b607112f5de24df`

## 脱敏 outbox

Outbox 只表示“已准备可传输”，不表示“已经认证或传输”：

- `transferPrepared=true`
- `authenticatedTransfer=false`
- ingress 为 `required-external` / `authenticated=false`
- sequence `1`
- envelope digest：`468204bf6ba18f042d768609e5eea4357cee3cb159cda08fd577f41dd97d9a28`
- manifest digest：`f609693d139efbced881231afa29f71647292556d33fb6e6621b76329a41d107`

Manifest 用 implementation 文件 SHA 与起始 source base commit 分开绑定 producer，避免把尚未存在的最终 commit 写进自身产物形成循环依赖。它不包含 m5 endpoint、认证材料或“已发送”声明。

## 产物与文件 SHA-256

- `src/platform/shadow-campaign.ts`：`9b653057647994410ce130364481c62827125d5dc8013425517ba216a549325b`
- `scripts/shadow-campaign-checkpoint.mjs`：`e7fe0fbff273c9826d826cf85bbe78ceb539481a54f0d40376b836942e49940b`
- `docs/delivery/experiment-shadow-loop-v1/shadow-campaign-checkpoint.json`：`993b0be4bd41c90445e730bde02d1e39a0e0fd3b138d03bc21dca2a93c5d132d`
- `docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox.json`：`1d22b593f3e85013b630b9013e9a461874aefe5d383b0a33bea471dd583ac1e9`
- `docs/delivery/experiment-shadow-loop-v1/shadow-campaign-outbox-manifest.json`：`575957e520ce65b7273e4512524ac9eef81387820938da614890de3297de12f7`

## 确定性续跑

先在同一 worktree 构建当前 `testing.mjs`，随后追加下一轮 frozen-fixture observation：

```bash
rtk pnpm build
rtk node scripts/shadow-campaign-checkpoint.mjs phase3-cycle-0002 2 2026-08-22T03:36:46.201Z 2026-08-22T03:36:46.209Z b93aaca19ab2d57bf1d66427990564658b58651a
```

相同 cycle、sequence、时间与 fixture 重跑不会改变三个 JSON 文件。换 sequence 或 cycleId 必须严格递增；冲突、重复、乱序会 fail closed。该命令仍是 frozen-fixture 机制验证，即使跨过七天也不能满足真实 Shadow 时长 gate。

## 验收证据

- 聚焦测试：`tests/platform-shadow-campaign.test.ts`，7/7 通过
- Full check：25 个测试文件、164/164 测试通过；typecheck 与 build 通过
- Full-check evidence manifest SHA：`42d5c6ba4c228d8889d81c92fd16b5c7a80f25e7c503653b339d6f4e2352e37e`
- Raw check log SHA：`8ff7562a698ee8c8e6ee9edb0fe742572acbcba2701ab5a51fe48497f78cda66`
- 原始日志只保存在 repo 外的受限 evidence 目录，不纳入 handoff 或 Git

仍需独立完成的 gate：真实 7–14 天 Shadow observation、provider usage/cost、独立 human blind review、受认证 ingress 接收与回执、Production promotion decision。
