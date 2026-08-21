# Phase 2 Producer Contract Checkpoint

Recorded: 2026-08-21 (Asia/Shanghai)

Branch baseline: `codex/experiment-shadow-loop-v1` at `abb2c02a1ab35b545d92c64dd9f22f69754b9c85` before Phase 2 changes.

## Scope and boundary

This checkpoint freezes the existing Phase 1 native bundle as a strict producer contract for a future m5 native adapter. It does not change Agent behavior, Controller/live storage, Production state, real provider traffic, model invocation, or business data.

The live runtime remained outside this worktree. Its preflight baseline was live source commit `c8497b7108d3c57a8ca2830a75f92d3a4225a49d`, process `6429`, and the sole listener on `127.0.0.1:3214`; no restart or activation was authorized.

## Frozen Release versus Phase 2 producer version

The Phase 1 Release is immutable. Its `identity.sourceSha256` remains `dff648301b3ce725081af4487f0142487bbf11e6d75a7b5236f5a4b56b93ce0e`, and its `releaseDigest` remains independently recomputable from the frozen Release body. Phase 2 must not rewrite either value when `testing.mjs` or the producer validator evolves.

The transfer manifest records that frozen source SHA under `sourceIdentity` and separately binds the current Phase 2 validator under `producer.contractImplementation`. This separation proves both facts without pretending the old Release was rebuilt from the new producer code.

## Contract invariants

- The JSON Schema closes every fixed object with `additionalProperties:false`.
- The only dynamic object is `expectedOutputDigests`; every value is constrained to a lowercase SHA-256 digest.
- Candidate, case, seed, Release, Deployment, suite, RunRecord, Scorecard, evidence, and manifest references must close.
- Run cardinality is derived as `candidates × cases × seeds`; every combination must occur exactly once and use the suite seed's `repeatIndex`.
- Release, Deployment, suite, RunRecord, Scorecard, envelope, and manifest body digests are recomputed.
- Scorecard aggregates, usage/cost availability, and non-passed blockers are recomputed from RunRecords.
- Production Deployment, active state, transition, or promotion claims fail closed.
- Raw prompt/response fields, credential fields or values, and absolute user paths are rejected.
- The current fixture's six records are fixed only in the transfer manifest, not in the reusable validator or schema.

## Frozen artifacts

- `native-bundle.json`
  - file SHA-256: `05c3a851aa3003e1af68ba69d15d375e5ddf803a3230bef38f3e7d8fafa15f42`
  - payload digest: `c95609336acd59c1db008dcf63907c5c33f4152ce79f4d105b7afa9ada39b8f7`
  - recorded runs: `6`
- `native-bundle.schema.json`
  - file SHA-256: `23ed283a4dada232847176bba94aed2de43283f782c221ca02efd3af8e3479d9`
- `native-transfer-manifest.json`
  - file SHA-256: `ebcfc4558fcbb78ffba0a2009a87ab400893b05468e1d3a03f928af01295818f`
  - canonical body digest: `a9d16cc44f3fe9dae8a978ede3ed3ced49e997777916bdd224e9bdba06f9b31f`
- `src/platform/native-contract.ts`
  - file SHA-256: `a343522f162894a73d28bd2855608bf9af05f88c586734412a70f7023af87862`
- `legacy-incompatibility-report.json`
  - file SHA-256: `1e087f3bb39bad40f765d0c11d6476a59b775e82325d00158a2a84ad28c3f7d0`
  - conclusion remains `status=incompatible`, `importable=false`

## Validation checkpoint

- Focused contract and Phase 1 regression tests: `2` files, `23` tests, passed.
- The genericity case validated `2 candidates × 2 cases × 3 seeds = 12` records.
- Final `pnpm check`: passed — typecheck, `24` test files / `157` tests, and build.
- Final external evidence manifest SHA-256: `e03df85637e64f10257e3c77b57a68cd0ad71638455c103d8d1de37f43d6c5ae`.
- Final raw check log SHA-256: `3f10aadd0670bf89a164dd313b54add19e3f27eb54b71b96a57d9279cc0273bd`.
- Final build digests: `platform.mjs` = `1fb50acc49d8b6655e72582007943c922fbbf54a2eb91e4849bb88df24295e7e`; `platform-console.js` = `688043a17d5b7e0cb28cf40bf6ae06faed4cf805aba8d861e2cd3a9340a9f6b0`.
- Structured `scanSanitizedPayload`: `0` findings across the bundle, schema, manifest, and checkpoint.
- High-confidence credential/private-key/absolute-path `rg`: completed with exit `1` and empty output, meaning no matches; this was not a shell syntax failure.
- Raw `git diff HEAD^ --check`, worktree `git diff --check`, and staged `git diff --cached --check`: exit `0`, empty output.
- A prior full-check failure is retained separately as failure evidence; it exposed the invalid assumption that a frozen Release source digest must follow later build output. It was not counted as a pass.
- Prior failure evidence manifest SHA-256: `d2419c308e4d27518ff53c43c68b0052a8998b2bab2cc3c18214d33747edc23b`; raw log SHA-256: `72009b18cceb60043593aa80e0278f94925718a4b6afc7b61262b2360ebfbcbb`.

## Deferred gates

- Production read-only probe
- independent blind human review
- 7–14 day Shadow scorecard
- Production promotion
- m5 native adapter import and consumer-side acceptance

No deferred gate is represented as completed.
