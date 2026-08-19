# Business Agent Platform V2 Context

## Goal

Turn repeated business work into named, long-lived Agents without treating the model, harness, console, or one tool call as the Agent itself. Every Agent must have an isolated runtime configuration, explicit tools and permissions, a task contract, a Benchmark, durable task records, and hash-chained audit. The platform must expose one console and a standards-aligned A2A surface without weakening the existing loopback and Tailscale boundaries.

## Current V1

- `dsh-agent-platform` owns Agent lifecycle, per-Agent queues, task persistence, Benchmark runs, human review, and audit.
- The reference `aibaji-log-reader` uses Kimi Code K3 and Kimi Token Plan. It exposes only `mcp__aibaji-ops__read_logs` and disables public web search, URL fetch, shell, editor, workflow mutation, trial, and publication.
- HTTP binds only to `127.0.0.1:3214`. Tailscale Serve terminates HTTPS at `https://m3-mac.tailccf079.ts.net` and proxies to loopback. Funnel is off.
- Console login uses a private bootstrap token, HttpOnly SameSite Strict sessions, CSRF, exact Origin allowlists, 32 KiB bodies, and Secure cookies on HTTPS.
- The current `/api/v1/log-queries` API is authenticated and idempotent, but it is a product-specific API. It must not be called a complete A2A protocol implementation.

## Selection Rule

A business scenario is a strong Agent candidate when it is repeated, has a stable task shape, uses bounded and reviewable tools, can fail closed, has an observable result, and admits a realistic Benchmark. A task is not a strong candidate merely because a model can perform it once.

High-risk writes, publication, credential rotation, production workflow mutation, store submission, and private-user repairs remain human-authorized operations. V2 may diagnose or prepare a proposal for them, but must not silently convert them into autonomous writes.

## Historical Candidates

### First batch

1. `aibaji-log-reader`
   - Scenario: fetch recent, coverage, node, or single-execution evidence.
   - Tools: bounded Aibaji log reads only.
   - Output: exact scope, execution identifiers, error/evidence boundary.

2. `aibaji-incident-triage`
   - Scenario: classify a production/test failure, separate workflow failure from node error and latency, and identify the next evidence step.
   - Tools: bounded log reads and deterministic incident summaries; no mutation.
   - Output: severity, fingerprint, affected scope, evidence, confidence, and escalation proposal.

3. `aibaji-cost-auditor`
   - Scenario: measure model-node cost, cache hit, cost savings, peak/off-peak weighting, and traffic share without conflating the metrics.
   - Tools: bounded aggregate business SQL/composite cost queries only; no raw private dialogue.
   - Output: measurement window, source coverage, formulas, uncertainty, and evidence identifiers.

4. `aibaji-quality-reviewer`
   - Scenario: review user-visible generation for grounding, continuity, role fit, time rhythm, repetition, and bad-case categories.
   - Tools: bounded sampled output evidence; no repair or publication.
   - Output: sampled scope, per-case findings, aggregate categories, privacy caveats, and recommended next action.

### Later or approval-gated

- Workflow repair Agent: proposal and draft verification only; production publication remains owner-operated.
- Compliance evidence Agent: useful, but depends on current Feishu revisions, portal state, legal-source freshness, and human/legal judgment.
- Release readiness Agent: useful as an evidence collector, but store login, signing, upload, and real-device results are separate gates.
- Fleet/usage monitoring: much of this is deterministic monitoring and should remain a service first; an Agent may explain anomalies rather than replace the monitor.
- Store creative research and one-off report production: project workflows, not naturally 7x24 Agents.
- Remote operations executor and private-user repair: too much authority for the first autonomous batch.

## V2 Contract

- Generic task submission must support typed text and structured data without injecting caller-controlled tools or commands.
- Each Agent declares skills/capabilities, accepted input modes, output media types, permission mode, and provider/runtime identity.
- A2A discovery and task lifecycle must use stable Agent and task identifiers, idempotency, terminal states, and streaming updates.
- Product-specific convenience APIs may remain, but they must delegate to the same Controller and task store as A2A.
- Audit records store hashes and bounded metadata; private prompts and responses remain in `0700`/`0600` state directories.
- Benchmark cases run through the same queue, runtime, tools, and configuration as ordinary tasks, followed by separate human review.
- Any unsupported A2A operation or input kind fails closed with a structured error.

## Acceptance

- At least three distinct business Agents run from one platform with separate workspaces, Agent files, tool allowlists, Benchmarks, task stores, and runtime state.
- A2A discovery, submit, lookup, list, cancel/reject semantics, and streaming are contract-tested.
- Existing console and `/api/v1/log-queries` behavior remains compatible.
- Direct bind stays loopback-only; exact Tailscale Origin remains allowed; Funnel remains off.
- Unit, integration, build, persistence/restart, idempotency, audit-chain, and a live read-only smoke test pass.
