# Aibaji Log Reader Delivery Evaluation

Artifact version: 1.1.0
Evaluation class: release-control and deterministic fact-path acceptance

## Automatic checks

- Config parsing resolves delivery artifact paths and rejects unknown fields.
- Release identity contains 64-character hashes for source, config, Harness, the aggregate tool contract, each declared tool implementation, and all artifacts.
- Mutating a declared tool implementation changes both its implementation SHA-256 and the aggregate tool contract SHA-256.
- Manifest self-hash changes when any protected field changes.
- Persisted manifest tampering fails controller startup.
- Structured production-data tasks are rejected while the active release is in Dev or Eval.
- Promotion cannot skip an environment or pass a missing gate.
- Benchmark evidence must match release, config, runner, provider, model, and Harness.
- Production probe must be bound to the release in Shadow, query production, succeed deterministically, avoid model invocation, and contain a bundle hash.
- Freeze and rollback preserve history and keep reasons out of the audit payload.
- Console release mutations require session, exact Origin, and CSRF.
- A2A behavior remains unchanged.

## Runtime checks

The exact built service must report a valid audit chain and all Agents ready. A new log-reader candidate is created after the final build. Test and build output hashes are recorded. A fresh Benchmark using Aibaji test data or frozen fixtures is run under that candidate; it must not query production.

The candidate is promoted from Eval to Shadow using only the matching Benchmark. One structured production latest query for app 101 and limit 1 is then submitted in Shadow. It must complete with:

- executionMode=deterministic;
- modelInvoked=false;
- toolCallCount=1;
- bundleId and bundleSha256 present;
- task release id equal to the candidate id;
- deliveryEnvironment=shadow on the task and evidence;
- no write or external-network capability.

The candidate must not be promoted to Production in this acceptance unless the Shadow probe, independent human business review, and a real shadow scorecard are separately present.

## Claims allowed

Passing this evaluation proves that deterministic log work can be versioned, gated, audited, promoted to read-only Shadow, frozen, and rolled back.

It does not prove model or Harness superiority, seven-day reliability, unit economics, multi-tenant safety, or production write readiness.
