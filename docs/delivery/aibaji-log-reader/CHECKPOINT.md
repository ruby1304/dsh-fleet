# Agent Delivery V0 Checkpoint

Verified at: 2026-08-20 12:34:28 +08:00
Host: m3-mac
Repository: /Users/qudian/dev/dsh-fleet
Branch: codex/agent-runtime-v1
Result: verified Shadow canary; Production intentionally blocked

## Current superseding Release: 0.1.5

Release `0.1.5` supersedes the historical `0.1.4` checkpoint below. It is the first manifest that binds the actual Aibaji MCP implementation file, rather than proving only the tool allowlist and MCP launch contract.

Source and implementation identity:

- dsh-fleet source revision: `dfc835e254d235d0ff99b8247ec3c66d2cd103d2`
- dsh-aibaji-plugins revision: `86df83b6153a835ae88ef992ff2780edaf21f299`
- Built `platform.mjs`: `1fb50acc49d8b6655e72582007943c922fbbf54a2eb91e4849bb88df24295e7e`, 382054 bytes
- Built `platform-console.js`: `688043a17d5b7e0cb28cf40bf6ae06faed4cf805aba8d861e2cd3a9340a9f6b0`, 847668 bytes
- Agent config SHA-256: `68b71c80cb853711a4c77e989c92ddc7ac9f5fade37307fc32dc62751dd66a06`
- Harness SHA-256: `1bb52f164bc0005199df84d66b1f5824f5c3f57e6480d10abfbf21dd105e915f`
- Tool contract SHA-256: `bff5d31d69baaed5994808ea75f046fe43f33458a0199508ea1f9f4ed342f5f2`
- Bound implementation: `/Users/qudian/dev/dsh-aibaji-plugins/bundles/dsh-aibaji-ops/mcp/aibaji_ops_server.py`
- Bound implementation SHA-256: `6fb2132cfcb639f0fb6797f5eecf71692328059dc2704913a52577b71ebc5bf0`
- Requirements/design/evaluation artifact versions: `1.1.0`
- Requirements SHA-256: `7c95d556715eb092341688c695642e9e2e4053df70663834cf43f8decd2b4297`
- Design SHA-256: `3cdb1b28b0ce30157f24fe7e039159c64f641831dcf3451fe9216628883b7692`
- Evaluation SHA-256: `bc8aa30594ae12a5b9f632a57e88d76f9060cfab6fd4a801dd539ca98754e028`

Content-addressed verification evidence:

- `pnpm check`: typecheck passed, Vitest 21 files and 133 tests passed, six build targets passed.
- Complete check log SHA-256: `01aa7b5e2bc7147ed582fe1172a69ac3fcdbbc8437161d4d4678ff65cdbc6620`
- Check manifest SHA-256: `6754261711e0c12d1aafa8f384108f346393e4ef5898b598a6eb1b7d93a388a4`
- Complete build log SHA-256: `3dfe1d2cb794ff7a6db4cff4a162bca62516517124290587ffb21830d04f3ead`
- Build manifest SHA-256: `ad0bbed34a559c5c0cda709380e3faf61c6f98166699bd280c73aa0bf0db1cff`
- Evidence directory: `/Users/qudian/.dsh/agent-platform/evidence/dfc835e254d235d0ff99b8247ec3c66d2cd103d2`
- Test verification id: `2ad7fa31-270d-431a-8ab3-b60d93283c08`
- Build verification id: `51d4ce3d-965c-436b-be87-49087209afd2`

Release and stage acceptance:

- Release id: `3f5ec7c5-209f-4321-b60f-b8cfe1fee0a9`
- Version: `0.1.5`
- Active: true
- Environment/status: `shadow` / `canary`
- Current manifest SHA-256: `fb5f3790eff9063250f3fdf9296f0610bc8d11a454b0dd181a076b4c1d13c384`
- Eval production-negative request: HTTP 400, `delivery environment eval cannot submit production-data tasks`; no task queued.
- Benchmark id: `e8622723-17f2-4cd9-800c-5a3840f7cc27`
- Benchmark suite SHA-256: `92837b4f1e78b6691fbab3d8d654dcb958a38ebfd1d9cd5d7c29d5818eb63aee`
- Benchmark result: completed, 2 passed, 0 failed, 0 errors; human review remains pending.
- Both Benchmark cases ran before Shadow admission and used test data or a closed no-query path. No production data was used as Eval evidence.
- Shadow probe task id: `fcea0a9f-5fe5-455d-8c3d-9deed1a8b81b`
- Probe input: production, latest, app 101, limit 1; status succeeded in 458 ms.
- Probe task and evidence both record `deliveryEnvironment=shadow`; execution is deterministic, `modelInvoked=false`, `toolCallCount=1`.
- Probe Evidence Bundle id: `de04d307-7068-46d9-9fe6-8d5958a2b8ea`
- Probe Evidence Bundle SHA-256: `25d5e7a99f0d8d198d1de2f993bd937629f7b04453b27cd340bb79c3c6946eac`
- Attaching the probe and attempting Production promotion returned HTTP 400. The exact blockers are `benchmark.human-review` and `shadow.scorecard`.
- No human decision, 7-14 day scorecard, B0/O1 run, provider cost result, or Production promotion was fabricated.

Restart and compatibility acceptance:

- launchd label: `com.ruby.aibaji-agent-platform`
- PID after final restart: `55434`; state running; last exit code 0.
- Launch path: `/Users/qudian/dev/dsh-fleet/platform.mjs`; config: `/Users/qudian/.dsh/agent-platform/config.yml`; loopback port 3214.
- After restart, healthz returned HTTP 200, `auditValid=true`, and all four Agents were ready.
- The same Release id, manifest SHA, Benchmark id, probe id, gate states, and 0600 state files were restored.
- Tailscale health and console root both returned HTTP 200.
- A2A registry returned `protocolVersion=1.0` and four Agent Cards; every card advertises JSON-RPC v1.0.
- Official `@a2a-js/sdk@1.0.1` live task id: `f3f5eecd-d729-41fa-9c36-163f8292e71c`; completed with one artifact against test data.
- Replaying the same A2A message id returned the same task id.
- No remote push was performed.

## Historical 0.1.4 checkpoint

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
