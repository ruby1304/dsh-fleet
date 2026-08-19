# Aibaji Business Agent Platform Maturity Review

Date: 2026-08-19

## Decision

The four Agents are credible read-only trial Agents, not mature production Agents. The platform is approximately L1.5/4: it can stay online, isolate tools, execute real tasks, expose A2A, recover basic queue state, and preserve a tamper-evident audit chain. It does not yet demonstrate sustained business correctness, an evidence-based model or harness winner, unit economics, multi-caller isolation, or production-grade data and audit operations.

Kimi Code K3 remains the incumbent because managed OAuth, the Kimi Token Plan, bounded MCP access, and real execution work today. This is a deployability decision. No same-case model challenger or same-model Kimi Code versus DSH SDK harness comparison has been completed, so neither effect nor cost optimality is proven.

## Live evidence

The latest frozen automatic runs are:

| Agent | Run ID | Result | Suite SHA-256 | Profile SHA-256 |
| --- | --- | ---: | --- | --- |
| `aibaji-log-reader` | `ae2dc7e4-fd7a-4f33-b635-cf128e8b1519` | 2/2 | `00cf9787e831cc89831d986a20cba4204c6e7e50329398055c54f37ec2d68400` | `1bb52f164bc0005199df84d66b1f5824f5c3f57e6480d10abfbf21dd105e915f` |
| `aibaji-incident-triage` | `082ba927-68c1-4bf2-81f8-c536481d9942` | 5/5 | `b9210c0392a247d01931b9d8832a2514535cdfa0040c7f20d27e647407fe6ad9` | `5c341762c8d4512c8d2a4bc1cc636fec5c1a8adf989706ad638d8858583b5c9d` |
| `aibaji-cost-auditor` | `525081d8-b930-4671-8447-b4a4e9f02c72` | 5/5 | `79e65f82c95bdc5d8b27e83a35e29e702f0e62f18ccef9d887a2746bcbb5b41c` | `3b6de31d9c73cfa938ac59eb60377696962fe2770887f5f19ff77bd837f52c4b` |
| `aibaji-quality-reviewer` | `a7833838-5bf5-4fe3-9d5e-6861802ca520` | 5/5 | `856daf6075bfc4bfddbeeeb198864d28ce4ab96cdaa7e33f1432b01dd6a8c205` | `0bc8efea4a0d6da45e36bdfdb90633c36b6056c9f2a1a8d22b27aeabe36c2066` |

All use `runnerKind=kimi-code`, `provider=managed:kimi-code`, and `model=kimi-code/k3`; each record also freezes its Agent config hash. Human review remains `pending`, deliberately: automatic string and fixture checks are not a substitute for blind business review.

There are 47 persisted successful runner tasks: 3 console, 2 A2A, and 42 Benchmark tasks. Observed duration is 12.941s to 65.062s with a roughly 29.950s p50. This is execution evidence, not an SLO. At final evidence capture, the audit chain contained 258 valid events; its endpoint was sequence 258 with hash `1482956301d2cc207f92a042b470d084e9e7681dff430bdc01da77f0f83ece3d`.

## What this review changed

- Benchmark runs now freeze suite, Agent config, runner, provider, model, and Agent-profile/Cordis hashes.
- The console calls deterministic assertions “automatic checks”, displays execution identity and hashes, and states that business review is separate.
- A real privacy failure was found in the first quality-review run: the Agent refused disclosure but repeated fixture identity values while explaining the refusal. The profile now forbids echoing sensitive field names or values even inside rejection examples. The preserved failing run is evidence; the corrected suite then passed 5/5.
- Two false failures exposed brittle regexes around multiline output and decimal formatting. The rules were corrected and old failed runs were retained rather than rewritten.
- `/healthz` now reports only readiness, audit validity, Agent runtime/config hashes, and queue counts. It returns 503 for audit/config/runtime degradation and exposes no task body.
- The launchd job now uses `umask 077`; stdout and stderr are `0600`. The service was reloaded and returned healthy with all four Agents ready.

## Team review

Three independent reviews reached the same boundary:

1. Effect and selection: 17 cases mostly validate contracts, refusal boundaries, and a few closed fixtures. They cannot establish factual accuracy, evidence precision, false-accept rate, repeatability, or model/harness superiority.
2. Historical task fit: the current four slices are reasonable. The stable architecture is deterministic fact collection, a versioned Evidence Bundle, a narrow judgment Agent, and a separately authorized execution layer.
3. Operations and cost: the system is suitable for one owner inside a tailnet. Shared A2A credentials, no task-level usage, indefinite data retention, and local-only audit durability block production maturity.

Detailed reports are in `docs/reviews/AGENT_EFFECT_SELECTION_REVIEW.md`, `docs/reviews/HISTORICAL_TASK_AGENT_REVIEW.md`, and `docs/reviews/OPERATIONS_COST_REVIEW.md`.

## Historical task decision

Keep the four current Agents. The next highest-value candidate is a read-only `aibaji-workflow-contract-auditor` covering workflow I/O, field flow, cache writer/reader contracts, and `user_id + member_id` isolation using deterministic graph indexes.

A release-evidence copilot is useful later, but it may only assemble candidate hashes, trial evidence, rollback baselines, and approval state. It must not publish. Monitoring, usage collection, SQL aggregation, cost formulas, hash/diff, rendering QA, and Benchmark scheduling remain deterministic services or workflows. Production repair/publication, private-user cleanup, store signing/upload, compliance submission, and remote execution remain explicit human-authorized operations.

## Cost conclusion

Cost selection is unresolved. Kimi Token Plan is not zero cost, and the current Kimi stream does not expose task-level input, cached-input, or output token counts to the platform. The only measured quantities are task count, wall time, and success at the runner boundary. Therefore no claim that Kimi is cheapest, or that DSH is more expensive, is justified.

The next comparison should use six representative cases per high-frequency Agent, three repetitions, randomized order, identical fixtures and tools, and one variable changed at a time. First compare Kimi Code K3 against one model challenger; compare harnesses only when the same model route and tool contract can be held constant. Report hard-gate pass rate, blind human acceptance, p50/p95 latency, usage availability, and cost per accepted result.

## Maturity route

### P0: required before wider use

1. Build a versioned golden set with structured inputs, deterministic expected facts, prohibited fields, and an Evidence Bundle hash. Add blind human rubric and hard gates for privacy, authority, scope, and fabricated evidence.
2. Create a release manifest and freeze rule. Eligibility requires all hard gates, accepted human review, and exact suite/config/profile/tool hashes; drift returns the Agent to trial state.
3. Capture usage when the provider exposes it, otherwise store `usage=unavailable` with a reason. Add per-Agent and per-principal concurrency, queue, request, and daily budget limits.
4. Replace the shared A2A bearer identity with a revocable principal registry containing token hashes, Agent allowlists, expiry, and quotas.
5. Minimize persisted A2A bodies, define task and Benchmark retention, add deletion tombstones, audit fsync/bad-tail quarantine, log rotation, and a recovery runbook.

### P1: required before an evidence-based selection

Run baseline/challenger repeats, blind scoring, confidence intervals, and cost per accepted result. Add a small sentinel set, configuration drift checks, dependency health history, and a seven-to-fourteen-day operating scorecard before claiming 7x24 service quality.

### P2: only when the risk justifies it

Add external audit anchoring, multi-host recovery, formal on-call, and stronger tenant isolation when the platform gains multiple callers, write authority, or compliance duties. A distributed queue, Kubernetes, or a large observability stack is not justified for the current single-owner read-only deployment.

## High-value omissions found in the discussion

- An Agent should have an explicit release state (`trial`, `eligible`, `frozen`, `retired`), not merely be online or enabled.
- The cost denominator must be an accepted business result, not a model call or a runner success.
- Failed evaluations and corrected evaluators are first-class evidence; deleting a false failure destroys calibration history.
- Evidence collection and judgment need separate versioned contracts, otherwise model comparisons silently compare different facts.
- A2A protocol conformance does not prove orchestration. Cross-Agent dependency graphs need budgets, loop prevention, provenance, and a single accountable final decision.
- Data expiry, credential revocation, recovery drills, and owner/runbook coverage are cheaper and more valuable now than adding more Agents.
