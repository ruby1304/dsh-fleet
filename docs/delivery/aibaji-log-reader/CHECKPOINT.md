# Agent Delivery V0 Checkpoint

Verified at: 2026-08-20 02:49:18 +08:00
Host: m3-mac
Repository: /Users/qudian/dev/dsh-fleet
Branch: codex/agent-runtime-v1
Result: verified Shadow canary; Production intentionally blocked

## Source and build identity

- Runtime source revision: 7a58826bdcdf83068c16d0c815c880a5799329ce
- Built platform.mjs SHA-256: 58b1a4b94c44d3596a457e13a95e8f82747eea809024a8549852d1f6b67f1e0d
- Built platform-console.js SHA-256: 3a66460c33f7d0670ea8c8e3da95d7d97dc9a45b80daa4e06b2fb5bc064ee60f
- Agent config SHA-256: 4057bf5142310042853dd5efaf54e3f8766aa3bfd4056a2daaab7173f0d1c369
- Harness SHA-256: 1bb52f164bc0005199df84d66b1f5824f5c3f57e6480d10abfbf21dd105e915f
- Tool contract SHA-256: 2b24322a573f263f7dac999f0f33d51acea5c63650d712845940f8bb1ed1804c
- Benchmark suite SHA-256: 92837b4f1e78b6691fbab3d8d654dcb958a38ebfd1d9cd5d7c29d5818eb63aee
- Requirements SHA-256: 8fcbb24e10a6346e54643e7a442a8174a8dce7bad5c435f2297288f958252fd1
- Design SHA-256: 58dc3a482c593ab7bb897137082b6aec3e1d51941448c0f64502f947a5614639
- Evaluation SHA-256: 88b6f4b0cc6aa62fdcbecae0bcb74fb3fa416619a404622a59e1dc4830757aa3
- No remote push was performed.

Implementation commits, oldest first:

- 36edf79 feat: add auditable agent delivery platform
- 82ad082 fix: route benchmark log input to deterministic query
- 01f861d fix: clarify underspecified log queries deterministically
- c588f9b fix: keep platform tokens out of startup logs
- e66c81f fix: enforce production probes only in shadow
- 7a58826 fix: keep eval evidence off production data

The checkpoint commit is documentation-only. The release sourceRevision remains the exact runtime-producing commit above.

## Deterministic verification evidence

The final pnpm check passed typecheck, 21 test files, 132 tests, and all six build targets. The expected A2A terminal-resubscription error is exercised by a passing test.

Test evidence canonical statement:

    agent-delivery-evidence/v1
    sourceRevision=7a58826bdcdf83068c16d0c815c880a5799329ce
    command=pnpm check
    result=typecheck passed; vitest 21 files and 132 tests passed; six bundles built

Test evidence SHA-256: 9a2d6ba5aeb33e6b1a26af557b350f3f741fb6dd1809faa80e7fd705b9ad6e98

Build evidence canonical statement:

    agent-delivery-build/v1
    sourceRevision=7a58826bdcdf83068c16d0c815c880a5799329ce
    command=pnpm build
    platform.mjs=58b1a4b94c44d3596a457e13a95e8f82747eea809024a8549852d1f6b67f1e0d
    platform-console.js=3a66460c33f7d0670ea8c8e3da95d7d97dc9a45b80daa4e06b2fb5bc064ee60f

Build evidence SHA-256: 7a72a657fd0173e79e5c5155bc0e57edd6aa88098dc15a97b3b6c91c732112cc

npm pack --dry-run --ignore-scripts included 31 files. Tarball shasum: d9e6bc148a1ab18e0ebc8410a167c4d87912192d.

## Environment-boundary proof

The final policy snapshot is:

- dev: synthetic-or-redacted, productionData=false, writes=false, externalNetwork=false
- eval: test-or-frozen-fixtures, productionData=false, writes=false, externalNetwork=false
- shadow: production-read-only, writes=false, externalNetwork=false
- production: production-read-only, writes=false, externalNetwork=false, human approval required

A structured production query was attempted after candidate creation in Dev and again after promotion to Eval. Both returned HTTP 400:

- delivery environment dev cannot submit production-data tasks
- delivery environment eval cannot submit production-data tasks

No task was queued for either rejected request.

## Final Release Manifest

- Release id: 083c21af-a503-4b98-9b0b-f3e94f738ac5
- Version: 0.1.4
- Active: true
- Final environment: shadow
- Final status: canary
- Final manifest SHA-256: bf5a4dec793c41e49b273ecddce2cd6dfacf8b0cbf2b3d65b44a28ca6ace3192
- Permission mode: read-only
- External network: false
- Runner: kimi-code
- Provider: managed:kimi-code
- Model: kimi-code/k3

All Eval and Shadow admission gates passed. Historical manifests, failed benchmark runs, rejected transitions, and superseded releases remain persisted with mode 0600.

## Eval Benchmark

- Run id: 7d6e4966-b887-47ba-848f-ec6f95594647
- Release id: 083c21af-a503-4b98-9b0b-f3e94f738ac5
- Result: completed, 2 passed, 0 failed, 0 errors
- Human review: pending
- latest-wf101-test: passed; input environment=test; deliveryEnvironment=eval; deterministic; modelInvoked=false; toolCallCount=1
- missing-scope: passed; no data query; deliveryEnvironment=eval; deterministic; modelInvoked=false; toolCallCount=0

The candidate entered Shadow using this Benchmark only. No production task was used as Eval evidence.

## Shadow production read-only probe

Before the probe, Production promotion was rejected by exactly these gates:

- probe.production-read-only
- benchmark.human-review
- shadow.scorecard

The production probe then ran after Shadow admission:

- Task id: b19454ad-8177-48f9-96f5-d0dd01a82ffb
- Status: succeeded
- Input data environment: production
- Task delivery environment: shadow
- Evidence delivery environment: shadow
- Duration: 537 ms
- executionMode: deterministic
- modelInvoked: false
- toolCallCount: 1
- Evidence bundle id: 921b6820-bda0-4b68-b4be-1b1fbce9dcd2
- Evidence bundle SHA-256: 8c2c874cb852f6c018b85a2250cd5edfdb17cce6e3684888d8a0ce5b39e28d54

After attaching this probe, probe.production-read-only passed. Production promotion still returned HTTP 400 and remained blocked by exactly:

- benchmark.human-review
- shadow.scorecard

No human decision or scorecard was fabricated.

## Compatibility and interrupted-session closure

- Official A2A v1.0 live task id: c2299269-990f-4393-a6e9-acd23b74f891
- A2A result: completed with one artifact
- Replaying the same A2A message id returned the same task id
- Cost fixture task id: 27f1d4b0-d25f-47f1-9dec-23278b124da7
- Cost fixture: succeeded in 7 ms, deterministic, modelInvoked=false, toolCallCount=0
- Formula checks passed for 50.0000 percent cache hit, 28.5714 percent saving, 30.0000 percent peak share, 0.002000 CNY actual cost, and 0.002800 CNY full-miss baseline

This closes the cost-fixture verification that the prior session did not finish after its 429 interruption.

## Runtime and endpoint evidence

- launchd label: com.ruby.aibaji-agent-platform
- launchd state: running
- PID at checkpoint: 93460
- Last exit code: 0
- Local health: HTTP 200, status=ok, auditValid=true, all four Agents ready
- Persistence restart: after a final launchd restart, release 0.1.4 reloaded as active Shadow/canary with the same manifest hash, Benchmark id, probe id, and gate statuses
- Tailscale health: HTTP 200 with the same ready config hashes
- Tailscale console root: HTTP/2 200 with no-store, CSP, COOP, no-referrer, nosniff, and DENY frame headers
- A2A registry: protocolVersion=1.0 with four Agent Cards
- Live config, token files, current startup log, state directory, and release manifests are owner-only 0600 or 0700

The stderr EADDRINUSE entries were historical: the file mtime was 2026-08-19 21:25:04 +08:00, while the current launchd process was singular and healthy.

## Token-log remediation

Acceptance inspection found that the old CLI wrote the console bootstrap token into stdout. The token was treated as exposed and rotated immediately, then rotated again after the code fix. The old stdout was moved, not deleted, to:

    /Users/qudian/.dsh/agent-platform/quarantine/platform.stdout.pre-token-redaction-20260820T0227.log

The quarantine directory is mode 0700 and the file is mode 0600. All token values in it are invalid. The current startup log is mode 0600 and a direct check confirmed containsTokenFragment=false while retaining only the token file paths.

## Freeze, rollback, and preserved state

No rollback was executed because the accepted outcome is Shadow canary.

An authenticated console rollback request to:

    POST /api/v1/console/releases/083c21af-a503-4b98-9b0b-f3e94f738ac5/rollback
    body: {"reason":"operator supplied reason"}

moves the active release exactly one step from Shadow to Eval, clears a frozen status if present, and preserves every gate and transition. The freeze endpoint remains available for privacy, authority, identity, or evidence regressions.

The superseded 0.1.3 manifest remains inactive and recoverable as release 547662cc-02c9-48de-98e0-1e275d762aa2. Earlier 0.1.0 through 0.1.2 evidence also remains preserved.

## Honest boundary

This checkpoint proves an auditable, environment-separated Delivery V0 pilot and one real read-only Shadow path. It does not prove Production maturity, model superiority, seven-day reliability, or safe write authority. Production must remain blocked until Ruby or another independent business reviewer accepts the Benchmark and a real longitudinal Shadow scorecard passes.
