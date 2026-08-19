# Agent Delivery System V0

Version: 1.0.0
Status: implemented control-plane contract
Pilot: aibaji-log-reader

## Decision

DSH remains the execution kernel. The Agent platform now owns the delivery lifecycle around it: immutable release identity, environment policy, stage gates, promotion, freeze, rollback, and auditable evidence.

A Release Manifest is the unit that moves between environments. A chat session, a model name, a green test, or an online process is not a release.

## Release identity

Each manifest freezes:

- source revision and built platform.mjs SHA-256;
- Agent configuration SHA-256;
- runner, provider, model, and Harness SHA-256;
- allowed tool contract SHA-256;
- versioned requirements, design, and evaluation artifact SHA-256;
- verification, Benchmark, production probe, gate, and transition references.

Tasks copy the active release id, manifest hash, and delivery environment when they enter the queue. Later promotion cannot silently relabel an older task as evidence for a newer release.

## Environment policy

| Environment | Data boundary | Writes | External network | Promotion authority |
| --- | --- | --- | --- | --- |
| dev | synthetic or redacted | disabled | disabled | create candidate |
| eval | frozen fixtures | disabled | disabled | automated evidence gates |
| shadow | production read-only | disabled | disabled | matching Benchmark; production probes run here |
| production | production read-only | disabled | disabled | Shadow probe, human review, and shadow scorecard |

Delivery environment and Aibaji business-data environment are separate dimensions. V0 does not grant production writes in any delivery environment.

## Gates

Promotion is sequential and fail-closed.

Dev to Eval requires versioned artifacts, frozen source, read-only permission, external-network denial, a valid audit chain, passing tests, and a passing build.

Eval to Shadow additionally requires a Benchmark run from the same release/config/model/Harness identity with every automatic case passing. Eval evidence remains synthetic, redacted, or frozen; it cannot query production data.

After entry to Shadow, a production read-only probe may run. The task and its evidence must both record deliveryEnvironment=shadow, remain bound to the release, execute deterministically with no model invocation, and contain a hashed Evidence Bundle.

Shadow to Production additionally requires that matching Shadow probe, accepted human Benchmark review, and an independently recorded passing shadow scorecard.

A rejected promotion is persisted and audited with only gate identifiers and hashes. Notes, prompts, task bodies, and freeze reasons are not copied into the audit log.

## State machine

    dev/draft
      -> eval/trial
      -> shadow/canary
      -> production/production

Any non-retired release may be frozen. Rollback moves exactly one environment backward and removes the frozen state. Skipping an environment is rejected.

Creating a newer release deactivates the earlier active manifest for that Agent and records a superseded transition. Historical manifests remain verifiable.

## Console API

All mutation routes require an authenticated console session, an exact allowed Origin, and CSRF:

- POST /api/v1/console/releases
- GET /api/v1/console/releases
- POST /api/v1/console/releases/:id/verifications
- POST /api/v1/console/releases/:id/promote
- POST /api/v1/console/releases/:id/freeze
- POST /api/v1/console/releases/:id/rollback

A2A callers cannot create or promote releases.

## Persistence and recovery

Release JSON is stored below the private platform state directory. Atomic rename and mode 0600 match task and Benchmark persistence. Startup recomputes every manifest hash and refuses to start if a release file was changed outside the controller. The existing SHA-256 audit chain separately protects the ordered action history.

## Pilot operating procedure

1. Build and test the exact candidate source.
2. Create the log-reader release using its semantic version and source revision.
3. Record hashes of complete test and build output.
4. Promote to eval.
5. Run the configured Benchmark after release creation.
6. Promote to shadow with the exact matching Benchmark id; do not use production data before this transition.
7. In Shadow, submit one production read-only structured log query and verify deliveryEnvironment=shadow, deterministic execution, modelInvoked=false, a single allowed tool call, and an Evidence Bundle hash.
8. Keep production promotion blocked until that Shadow probe, independent human review, and the agreed shadow scorecard exist.
9. Freeze on any privacy, authority, fabricated-evidence, or identity mismatch.
10. Roll back one environment while investigation proceeds.

## V0 boundary

This control plane makes promotion evidence explicit and enforceable. It does not claim that the current Agent is production-mature, replace human product ownership, create a distributed scheduler, or authorize production writes. Seven-to-fourteen-day operating evidence and a larger golden set remain prerequisites for a production claim.
