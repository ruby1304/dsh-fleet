# Aibaji Log Reader Requirements

Artifact version: 1.1.0
Release policy: agent-delivery/v1

## Problem

The existing log-reader can execute structured production and test queries, but a running process and passing tests do not identify a releasable Agent version. Requirements, implementation, model, Harness, tools, Benchmark, and live evidence must remain tied together across iteration.

## Functional requirements

R1. A release freezes source, Agent config, Harness, tool contract, each explicitly declared tool implementation file, requirements, design, and evaluation hashes.

R2. Delivery environments are distinct from the Aibaji data environment and promote only in this order: dev, eval, shadow, production.

R3. Dev and Eval cannot use production data as release evidence. Shadow and Production remain read-only and cannot use external web tools.

R4. Eval requires passing source tests and build evidence. A matching automatic Benchmark against test data or frozen fixtures is required before entering Shadow; a production-data probe may run only after the candidate is in Shadow.

R5. Production requires a release-bound deterministic production probe created in Shadow, accepted human review, and an independent shadow scorecard. Automatic string assertions alone are insufficient.

R6. Every queued task records the active release id, manifest hash, and delivery environment.

R7. Every release mutation is persisted and enters the tamper-evident audit chain without raw prompts, task bodies, notes, or reasons.

R8. Failed promotion remains visible. Freeze and one-step rollback are supported without deleting failed evidence.

R9. Existing A2A submit, status, streaming, cancellation, and idempotency behavior remain compatible.

R10. The pilot never gains MIS or workflow write authority, arbitrary SQL, shell, browser control, or external internet search.

## Acceptance

- Manifest tampering prevents platform startup.
- Changing a declared MCP implementation file changes both its recorded implementation hash and the aggregate tool contract hash.
- Promotion with a missing gate is rejected and audited.
- The exact release reaches Shadow only after tests, build, and a matching Benchmark pass; no production-data task is used before Shadow.
- A deterministic production probe must be bound to that release and record deliveryEnvironment=shadow before Production can pass.
- D0 log queries record modelInvoked=false, toolCallCount=1, and a bundle hash.
- Production remains blocked while human review or shadow scorecard is absent.
- Unit, integration, A2A, HTTP, typecheck, build, launchd health, local endpoint, Tailscale endpoint, and a real production read-only query pass.
