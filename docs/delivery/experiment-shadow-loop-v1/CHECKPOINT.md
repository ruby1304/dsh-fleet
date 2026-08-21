# Aibaji Experiment & Shadow Loop V1 — Phase 1 Checkpoint

Date: 2026-08-21 (Asia/Shanghai)
Worktree: `/Users/qudian/dev/dsh-fleet-worktrees/experiment-shadow-loop-v1`
Branch: `codex/experiment-shadow-loop-v1`
Base commit: `c8497b7108d3c57a8ca2830a75f92d3a4225a49d`

## Outcome

Phase 1 is an offline, additive vertical slice. It does not change the Controller, live store, launchd service, Production data, or Agent behavior.

- `agent-release/v1` contains immutable source, configuration, Harness, tool implementation, and delivery-artifact identity.
- `agent-deployment/v1` contains environment, status, activation, gates, verification references, and transitions.
- The old composite `AgentReleaseManifest` can be split and projected back exactly for existing platform code.
- The Experiment Runner accepts only synthetic, frozen, or read-only fixtures; Production candidates are rejected.
- A Scorecard always keeps the Production probe, independent blind review, 7–14 day Shadow observation, and Production promotion as deferred or blocked gates.
- Sanitized envelopes reject raw task/model fields, credential-bearing fields and values, private key material, and absolute user paths.

## Frozen experiment

Candidate truth: offline, recorded, not live, frozen fixture, `deliveryEnvironment=eval`.

- Experiment: `aibaji-business-auditor-phase1`
- Cases: `h3-scope-reconstruction`, `h3-acceptance-boundary`
- Seeds: `17`, `29`, `43`
- Runs: `2 cases × 3 seeded repeats = 6`
- Result: `6/6` hard gates passed; deterministic output hashes stable
- Model invocations: available, count `0`
- Tool calls: available, count `0`
- Token usage: `not-applicable` (`no-model-invocation`)
- Cost: `not-applicable` (`no-billable-provider-call`)
- Production data/readback: not used
- Human review and 7–14 day scorecard: not performed

Identity:

- Release ID: `release-aibaji-experiment-shadow-loop-v1-offline`
- Release digest: `c3cb6285e39820028e22d71e1ad723e350429a7bcc72ae906af2ebfbeb079254`
- Deployment ID: `legacy-22dfd8aaa947094ab28d16c5`
- Deployment digest: `636a0649d71e0d417147e1d83094f300cdea60ade1441f68907a10fc2545fdc1`
- Suite digest: `1f4b8f8d6f30240774323baec57b17db15565fbc2b74fc84ba60370e20836082`
- Scorecard digest: `39c6d3876ae6e3aa499794547189d076f7043e0b64042a67d72c915f2b66bbae`
- Run IDs:
  - `run-cd68efa61983f688c2aaf72627f84b08`
  - `run-80aa75c52066251a6e65e212d1736c6a`
  - `run-6e13c7858e5bdb5913400ac6e0330e38`
  - `run-44de53683b808b73bb36485b3bb85c20`
  - `run-dc08b42764219ecf9c569539da7ca3f0`
  - `run-f1ca164162413027ee18efa62d546948`

## Handoff artifacts

`native-bundle.json` is the Phase 1 source of truth. It contains only identities, state, timing, availability states, digests, logical evidence references, and blockers. It excludes raw task text, model content, business logs, credentials, and live runtime fields.

- Native file SHA-256: `05c3a851aa3003e1af68ba69d15d375e5ddf803a3230bef38f3e7d8fafa15f42`
- Native payload digest: `c95609336acd59c1db008dcf63907c5c33f4152ce79f4d105b7afa9ada39b8f7`
- Built testing artifact SHA-256: `dff648301b3ce725081af4487f0142487bbf11e6d75a7b5236f5a4b56b93ce0e`

`legacy-incompatibility-report.json` is deliberately not an import candidate.

- Target m5 baseline: `1110446ab5475abfb8139329acc756140f6eff52`
- Target source schema: `agent-engineering-handoff/1.0.0`
- Report SHA-256: `1e087f3bb39bad40f765d0c11d6476a59b775e82325d00158a2a84ad28c3f7d0`
- Status: `incompatible`, `importable=false`
- Exact blockers:
  1. Native envelope schema differs from the legacy source schema.
  2. Native Release and Deployment are separate; the legacy adapter expects one composite release.
  3. Native evidence has six records; the legacy adapter requires exactly one.
  4. The m5 exact-key validator source is not present in this m3 worktree, so exact-key compatibility cannot be certified.

The report includes a digest-bound legacy composite plus one recorded run only as adapter implementation evidence. It must not be submitted to the existing adapter as if it were compatible.

## Verification

Focused checks completed before the full project check:

```text
rtk pnpm vitest run tests/platform-experiment.test.ts
Test Files  1 passed (1)
Tests       5 passed (5)

rtk pnpm typecheck
TypeScript: No errors found

rtk pnpm build
six build targets completed
```

The fifth focused test re-verifies the frozen native envelope, suite, six RunRecords, Scorecard, native file digest, legacy projection digest, exact incompatibility codes, and redaction scan.

Credential/redaction checks completed before commit:

- The focused artifact test executed `scanSanitizedPayload` over the native envelope and compatibility report and passed.
- Separate filename-only `rg` scans covered the two handoff JSON files, this CHECKPOINT, the external raw check log, and its manifest.
- `Bearer` credential shape: exit `1`, no match.
- `sk-` credential shape: exit `1`, no match.
- private-key header shape: exit `1`, no match.
- API-key/access-token/auth-token/secret assignment shape: exit `1`, no match.
- Absolute `/Users/` path in the two handoff JSON files: exit `1`, no match.

Here exit `1` is ripgrep's documented no-match result. The earlier shell quoting failure and the later pre-tool path rejection were not counted as successful scans.

Full check:

```text
rtk node scripts/capture-release-evidence.mjs check /Users/qudian/dev/dsh-fleet-phase1-evidence/experiment-shadow-loop-v1-20260821
exitCode   0
Test Files 23 passed (23)
Tests      139 passed (139)
Build      six targets completed
```

- Evidence manifest SHA-256: `6cd45fd5d4283b08b1b31e2b8f16bd614cb4378bce5f3d32d598b87116a51831`
- Raw check log SHA-256: `f609514f3d65d75be006f54b0f321f3045a0dc0720da5aed2aba63454767e8ae`
- Built `platform.mjs` SHA-256: `1fb50acc49d8b6655e72582007943c922fbbf54a2eb91e4849bb88df24295e7e`
- Built `platform-console.js` SHA-256: `688043a17d5b7e0cb28cf40bf6ae06faed4cf805aba8d861e2cd3a9340a9f6b0`

The raw check log and manifest stay under `/Users/qudian/dev/dsh-fleet-phase1-evidence/experiment-shadow-loop-v1-20260821`. They are local engineering evidence, outside the Git source tree and outside the sanitized m5 handoff artifact.

Final live no-change recheck at `2026-08-21 11:40:17 GMT+8`:

- Host: `m3-mac.local`
- Live repo branch/HEAD: `codex/agent-runtime-v1` / `c8497b7108d3c57a8ca2830a75f92d3a4225a49d`
- Live repo: clean
- Listener: the same single PID `6429`, `127.0.0.1:3214`
- Health: HTTP 200, `status=ok`, `auditValid=true`, all five Agents `ready`
- Console: HTTP 200
- Standard Agent Card: HTTP 200, JSON-RPC protocol version `1.0`
- A2A registry: HTTP 200, five Agents

No live service restart, activation, protected API call, token read, Production operation, or push occurred.

## Goal tool state

This task could not create a new formal goal because the thread still owns an older blocked goal.

- `create_goal` exact result: `cannot create a new goal because this thread has an unfinished goal; complete the existing goal first`
- `get_goal` status: `blocked`
- Existing objective: complete the earlier Aibaji business Agent optimization with B0/O1 comparisons, effect, latency, usage, and safety evidence.

The old goal was not falsely closed: B0/O1 model/Harness comparisons, real provider cost research, independent review, and longitudinal observation remain incomplete and outside this Phase 1 authorization.

## Explicitly deferred WorkItems

- m5 adapter support for native split Release/Deployment and multi-run evidence
- Production read-only probe for this offline candidate
- independent blind review
- 7–14 day Shadow scorecard
- B0/O1 72-run comparison
- model and Harness selection comparison
- real provider token/cost measurement
- any Production promotion, service activation, restart, or push

The handoff remains on m3 in a local Git commit. No files are copied to m5 and no branch is pushed.
