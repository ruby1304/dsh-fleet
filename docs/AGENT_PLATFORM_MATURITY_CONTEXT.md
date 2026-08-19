# Aibaji Business Agent Maturity Review Context

Date: 2026-08-19

## Review question

Decide whether the four current business Agents are demonstrably fit for their jobs, whether Kimi Code K3 and the selected harness are evidence-based choices, and what minimum operating system is still required before calling the platform mature.

## Current system

The platform runs four read-only Agents: `aibaji-log-reader`, `aibaji-incident-triage`, `aibaji-cost-auditor`, and `aibaji-quality-reviewer`. Each has a separate workspace, profile, task contract, MCP allowlist, and Benchmark suite. All four currently use the Kimi Code CLI harness, model `kimi-code/k3`, managed provider `managed:kimi-code`, and the Kimi Code Token Plan. Public web search is disabled. The controller persists tasks, maintains a per-Agent queue, supports cancellation and restart recovery, exposes an official A2A v1.0 JSON-RPC surface, and appends a hash-chained JSONL audit log.

The service is live through `launchd`, binds to `127.0.0.1:3214`, and is exposed only through Tailscale Serve at `https://m3-mac.tailccf079.ts.net/`. Funnel is not part of the intended path.

## Evidence already available

- 18 test files and 121 tests passed in the V2 acceptance run; typecheck and build passed.
- The official A2A client completed a real task and read it back.
- Five persisted smoke tasks succeeded: two log-reader tasks and one task for each of the other three Agents. Their durations were 22.480s, 23.311s, 33.125s, 40.559s, and 65.062s.
- The audit log currently contains 81 valid chained events, including five queued/started/succeeded task lifecycles.
- Desktop and 393x852 Playwright checks passed. A real iPhone check is still missing because that device was offline in Tailscale.

These facts prove deployability and a basic execution path. They do not prove sustained business quality or optimal model/harness selection.

## Benchmark evidence gap

There are four suites and 17 cases: log reader 2, incident triage 5, cost auditor 5, and quality reviewer 5. No persisted Benchmark run exists yet.

The current suite format sends an owner-written free-form `prompt` directly to the runner. Assertions are limited to `contains`, `not-contains`, regex, minimum length, and maximum duration. This is useful for contract refusal and obvious semantic traps, but cannot establish factual correctness, evidence-reference correctness, false-accept rate, privacy leakage rate, repeatability, or unit economics.

Benchmark runs currently do not freeze or persist the suite hash, Agent config hash, profile hash, model/provider/harness version, tool contract version, data snapshot, token usage, monetary cost, or repeated-run variance. Human review exists, but there is no sampling rule, rubric, reviewer identity policy, inter-reviewer agreement, or release gate.

No same-case comparison has been run between models. No same-model comparison has been run between the Kimi Code harness and the supported DSH SDK runner. Kimi Code K3 was selected because managed OAuth, Token Plan billing, MCP integration, and live execution were available. That is a practical deployment choice, not evidence that it is the best effect/cost choice.

## Operations and audit gap

`launchd` KeepAlive, runtime preflight, queues, cancellation, restart recovery, private file modes, and hash-chain validation provide a useful first operating baseline. Missing pieces include:

- service and Agent SLOs, success/latency/queue/failure dashboards, alerting, and dependency health;
- scheduled regression runs, challenger comparison, promotion/freeze/rollback rules, and configuration drift detection;
- task-level token/cost accounting, budget limits, and cost-per-approved-result reporting;
- audit fsync or durable transaction semantics, damaged-tail recovery, rotation, retention, external anchoring, and export verification;
- data minimization, retention/deletion policy, incident response, credential rotation, and backup/restore drills;
- multiple A2A principals, scoped authorization, rate limits, and tenant isolation;
- owner/on-call identity, runbook, deprecation policy, and controlled migration of task/schema versions.

The current audit is tamper-evident inside one file, not independently tamper-resistant or non-repudiable.

## Historical task selection boundary

Strong always-on candidates are repeated, bounded, observable, fail-closed, and realistically benchmarkable. The current four fit that shape. Cache-contract and workflow-contract auditing are plausible next candidates.

Deterministic monitoring, artifact rendering, release checklists, draft regression packs, and fleet/usage collection should remain workflows or services; an Agent may explain anomalies but should not replace deterministic machinery. Production workflow mutation/publication, private-user repair, store upload/signing, compliance submission, and remote execution remain explicitly human-authorized.

## Questions for independent review

1. What business metrics and case design are required to demonstrate fitness for each Agent, and what minimal model/harness challenger experiment is statistically useful?
2. Which historical task families were wrongly omitted, wrongly promoted to Agents, or should be split into deterministic workflow plus judgment Agent?
3. What is the smallest credible maintenance, audit, security, privacy, and cost system for a first production-grade release?
4. What low-cost controls are missing from this review itself, especially controls that prevent silent quality drift or a misleading pass result?

