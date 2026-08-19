# Aibaji Log Reader Requirements

Artifact version: 1.0.0
Release policy: agent-delivery/v1

## Problem

The existing log-reader can execute structured production and test queries, but a running process and passing tests do not identify a releasable Agent version. Requirements, implementation, model, Harness, tools, Benchmark, and live evidence must remain tied together across iteration.

## Functional requirements

R1. A release freezes source, Agent config, Harness, tool contract, requirements, design, and evaluation hashes.

R2. Delivery environments are distinct from the Aibaji data environment and promote only in this order: dev, eval, shadow, production.

R3. Dev and Eval cannot use production data as release evidence. Shadow and Production remain read-only and cannot use external web tools.

R4. Eval requires passing source tests and build evidence. Shadow requires a matching automatic Benchmark and a release-bound production read-only deterministic probe.

R5. Production requires accepted human review and an independent shadow scorecard. Automatic string assertions alone are insufficient.

R6. Every queued task records the active release id, manifest hash, and delivery environment.

R7. Every release mutation is persisted and enters the tamper-evident audit chain without raw prompts, task bodies, notes, or reasons.

R8. Failed promotion remains visible. Freeze and one-step rollback are supported without deleting failed evidence.

R9. Existing A2A submit, status, streaming, cancellation, and idempotency behavior remain compatible.

R10. The pilot never gains MIS or workflow write authority, arbitrary SQL, shell, browser control, or external internet search.

## Acceptance

- Manifest tampering prevents platform startup.
- Promotion with a missing gate is rejected and audited.
- The exact release can reach Shadow only after tests, build, matching Benchmark, and deterministic production probe pass.
- D0 log queries record modelInvoked=false, toolCallCount=1, and a bundle hash.
- Production remains blocked while human review or shadow scorecard is absent.
- Unit, integration, A2A, HTTP, typecheck, build, launchd health, local endpoint, Tailscale endpoint, and a real production read-only query pass.
