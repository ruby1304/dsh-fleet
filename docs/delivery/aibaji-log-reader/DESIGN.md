# Aibaji Log Reader Delivery Design

Artifact version: 1.1.0
Policy version: agent-delivery/v1

## Components

The existing Controller remains the single queue, task-state, Benchmark, and audit authority. Delivery adds four bounded components:

1. Agent delivery config points to built source, explicit tool implementation files, and three versioned artifact files.
2. Delivery state machine creates and validates Release Manifests.
3. PlatformStore atomically persists manifests and verifies their hashes during startup.
4. Console-only HTTP routes record evidence and request transitions.

No second task store, deployment daemon, model judge, or production write path is introduced.

## Manifest binding

Release creation reads every configured file and computes hashes on m3. Tool identity includes the allowlist, MCP command/arguments, enabled-tool names, and each explicitly named implementation file's path and SHA-256. It derives runner identity from the current Agent config. A tool name that stays constant while its implementation changes therefore produces a different release identity.

At task submission, the Controller copies the active manifest identity into the immutable queued task. Benchmark runs also copy the active release identity. Eval-to-Shadow gates reject Benchmark evidence from another release, config, model, provider, runner, or Harness. Production gates reject a production probe unless both its task and evidence were created for the same release in Shadow.

## Permission boundary

All four delivery environments hard-code writes=false and externalNetwork=false. The Controller rejects validated structured production-data tasks while the active release is in Dev or Eval. Shadow is the first environment allowed to use production read-only evidence. Production adds human authority but does not add technical write authority.

Release APIs exist only below the authenticated console route. A2A remains a business-task transport and cannot alter delivery state.

## Failure behavior

Missing or mismatched evidence blocks promotion. The rejected transition and gate snapshot hash are persisted before the API returns an error. Manifest mutation outside the Controller invalidates its self-hash and fails startup. Audit corruption continues to fail startup.

Freeze keeps the current environment and evidence. Rollback moves one environment backward, clears the frozen reason, and preserves all transition history.

## Compatibility

Agents without delivery configuration continue to run as legacy trial Agents and do not expose a releasable manifest. Existing task records without release fields remain readable. No existing A2A payload field is changed.
