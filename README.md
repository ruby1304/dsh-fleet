# dsh-fleet

Declarative device inventory, owner-approved plugin convergence, and a standalone business-Agent runtime.

`0.2.0` is a V1 preview built and tested against DSH `0.1.0-rc.7`. It keeps the existing read-only Fleet status/update views and adds a deliberately narrow M5 → M3 control path:

```text
M5 DSH Web (loopback-only Fleet RPC)
  → fixed local/SSH target configuration
  → one-shot dsh-fleet-agent on M3
  → immutable plan → explicit approval
  → snapshot → exact install/update → restart → health check
  → success or automatic rollback
```

This preview is for one owner controlling their own Unix devices. It is not yet a multi-user Fleet Hub, an MDM, or a general remote shell.

## What works

- device identity and targeting by id, class, channel, and DSH profile;
- profile dependency/bundle inventory and live Cordis Loader phases;
- deterministic drift states and unmanaged bundle detection;
- credential-free, on-demand public npm/GitHub update discovery;
- exact DSH `0.1.0-rc.7` Host/Client RPC compile and runtime contract tests;
- external one-shot Fleet Agent for one exact plugin per plan;
- exact npm versions and `github:owner/repo#<40-char-sha>` sources only;
- two-step plan/confirm UI on the loopback DSH Web connection;
- profile snapshots, frozen-lockfile dependency restoration, restart, health checks, and rollback;
- local or fixed SSH-alias transport with structured JSON commands and no shell interpolation;
- audit, action state, idempotency, profile locking, and interrupted-action recovery.
- isolated long-lived DSH SDK runtimes for named business Agents;
- queued task execution, private task records, hash-chained audit, deterministic Benchmarks, and human review;
- four read-only Aibaji business Agents with closed task contracts and no Bash, editor, public web, or write tools.

## Aibaji Business Agent Platform V2

The business Agent platform is a standalone loopback service, not a DSH Web tab. Its console, legacy product API, and official A2A v1.0 JSON-RPC adapter share one Controller, task store, Benchmark store, and hash-chained audit log. DSH Web remains responsible for Fleet status, updates, and device operations only.

Start from [`examples/agent-platform.config.yml`](examples/agent-platform.config.yml), then run:

```bash
dsh-agent-platform --config /Users/you/.dsh/agent-platform/config.yml --port 3214 \
  --allowed-origin https://m3-mac.example-tailnet.ts.net \
  --public-origin https://m3-mac.example-tailnet.ts.net
```

The process prints the console URL and the paths to owner-readable `console.token` and `a2a.token` files, both with mode `0600`; it never writes either token value to stdout or stderr. A local operator can read `console.token` and use it in the console or in a one-time `#token=...` URL fragment. The service refuses non-loopback binds. `--allowed-origin` may be repeated to permit exact HTTPS origins from an authenticated reverse proxy such as Tailscale Serve; wildcard origins are rejected.

`GET /healthz` is a content-free readiness endpoint: it reports audit validity, Agent runtime/config hashes, and queue counts, and returns `503` when the platform is degraded. It does not return task inputs or responses.

The first batch is `aibaji-log-reader`, `aibaji-incident-triage`, `aibaji-cost-auditor`, and `aibaji-quality-reviewer`. Each has a unique workspace, closed input contract, explicit MCP allowlist, private task records, and its own Benchmark. All use Kimi Code OAuth and Kimi Code Token Plan usage. Benchmark records freeze the suite, config, runner, provider, model, and profile hashes; automatic checks remain separate from human business review. See [`docs/AGENT_PLATFORM_V2.md`](docs/AGENT_PLATFORM_V2.md) for the architecture and [`docs/AGENT_PLATFORM_MATURITY_REVIEW.md`](docs/AGENT_PLATFORM_MATURITY_REVIEW.md) for the evidence, limitations, and promotion route. V1 remains documented as historical compatibility in [`docs/AGENT_PLATFORM_V1.md`](docs/AGENT_PLATFORM_V1.md).

## Safety boundary

The Web client never supplies a package version, URL, command, argv, or shell fragment. It can only choose a configured device and a plugin already present in that device's manifest. The target agent recomputes the plan from local state and rejects mutable sources, profile changes, manifest changes, expired approvals, unsupported DSH versions, and concurrent actions.

Agent commands are fixed to `inspect`, `plan`, `apply`, and `status`. Child processes use `shell: false`; timeout terminates the complete process group before rollback starts. Installation uses:

```text
dsh plugin --profile <fixed-profile> add <approved-package>@<exact-spec> --save-exact --ignore-scripts
```

Rollback restores the captured profile files and runs a frozen, scripts-disabled pnpm install before restart and health verification. If rollback cannot be proven, the action ends as `manual-intervention`, not success.

The current SSH route relies on the owner's existing SSH authentication and the same Unix account on the target. Approval records are integrity-bound and auditable, but they are not cryptographically signed. Multi-user enrollment, dedicated device identities, forced-command keys, outbound mTLS, and Hub policy remain later phases.

## Requirements

- macOS or Linux;
- Node.js 22+;
- pnpm 11;
- DSH `0.1.0-rc.7` or another version satisfying `>=0.1.0-rc.7 <0.2.0`;
- for remote targets, a preconfigured SSH host alias and absolute paths to Node, the agent bundle, and its config.

Do not rely on non-interactive `PATH`. Pin absolute DSH, Node, pnpm, agent, manifest, and profile paths on every managed device.

## Install and develop

```bash
pnpm install --frozen-lockfile --ignore-scripts
pnpm run check
dsh plugin --profile web add "link:$PWD" --save-exact --ignore-scripts
```

The repository pins its DSH development/runtime contract packages to exactly `0.1.0-rc.7`. `pnpm run check` runs TypeScript, all tests, and all six bundles. `npm pack --dry-run --ignore-scripts` checks the public package contents.

## Manifest

See [`examples/fleet.lock.yaml`](examples/fleet.lock.yaml). A stable convergence target must use one immutable source:

```yaml
plugins:
  - id: dsh-turn-fork
    source: npm
    revision: 0.1.0
    profiles: [web]
    target: { devices: [m3-worker] }

  - id: dsh-example
    source: github:owner/dsh-example
    revision: 0123456789abcdef0123456789abcdef01234567
    spec: github:owner/dsh-example#0123456789abcdef0123456789abcdef01234567
    profiles: [web]
    target: { devices: [m3-worker] }
```

Ranges, tags, branches, URLs, aliases, `link:`, `file:`, and `workspace:` are rejected by the stable agent planner. Local links remain useful for the read-only/dev inventory path but cannot be applied by this preview.

## Target agent

Copy [`examples/agent.config.json`](examples/agent.config.json) to a private, owner-readable path on the target and replace every path. A production Web profile normally uses a screen-owned restart and a loopback Fleet RPC health check:

```json
{
  "schemaVersion": 1,
  "deviceId": "m3-worker",
  "manifestPath": "/Users/you/dev/dsh-fleet/examples/fleet.lock.yaml",
  "dshHome": "/Users/you/.dsh",
  "dshBinary": "/Users/you/.dsh/fleet-runtime/rc7/bin/dsh",
  "pnpmBinary": "/Users/you/.local/bin/pnpm",
  "profile": "web",
  "stateDir": "/Users/you/.dsh/fleet-agent/web",
  "planTtlMs": 300000,
  "restart": {
    "kind": "screen",
    "screenBinary": "/usr/bin/screen",
    "lsofBinary": "/usr/sbin/lsof",
    "psBinary": "/bin/ps",
    "ownerMarkers": ["@deepseek-ai/dsh/lib/bin.js"],
    "sessionName": "dsh-web-m3",
    "host": "127.0.0.1",
    "port": 3211
  },
  "health": {
    "url": "http://127.0.0.1:3211",
    "timeoutMs": 45000,
    "requireFleetRpc": true
  }
}
```

The agent is intentionally one-shot. The M5 Host invokes `node agent.mjs --config <absolute-path> <fixed-command>` locally or through SSH; no listener is exposed on M3.

## M5 Fleet configuration

Add the Fleet row to the M5 Web profile's `cordis.patch.yml`:

```yaml
- id: fleet
  name: dsh-fleet
  config:
    deviceId: ruby-m5
    manifestPath: /absolute/path/to/fleet.lock.yaml
    profile: web
    dshBinary: /absolute/path/to/dsh
    updateCheck: true
    convergence:
      enabled: true
      principalId: ruby
      timeoutMs: 600000
      targets:
        - deviceId: m3-worker
          transport: ssh
          sshHost: m3-mac
          nodeBinary: /opt/homebrew/bin/node
          agentPath: /Users/you/dev/dsh-fleet/agent.mjs
          configPath: /Users/you/.dsh/fleet-agent/config.json
```

The `sshHost` value must be an already configured alias and cannot contain usernames, options, whitespace, or punctuation used by the shell. The Host RPC remains `authority: loopback`; remote browser clients cannot call it.

## Using the UI

Open the Fleet overlay and select **操作**:

1. inspect configured targets;
2. choose one manifest-derived candidate;
3. review device, action, exact source, digest, and expiry;
4. tick the confirmation box;
5. approve exactly once;
6. read `succeeded`, `rolled-back`, or `manual-intervention`.

If the request disconnects after approval, `action-status` can recover an interrupted nonterminal action by rolling it back under the target profile lock.

## Live acceptance

The `0.2.0` preview was exercised on 2026-08-18 from an M5 DSH `0.1.0-rc.7` Web instance to an M3 worker running an isolated `0.1.0-rc.7` CLI:

- an isolated M3 profile installed `dsh-vision-subagent@0.1.0` and then updated it to `0.3.0` through the M5 Operations view;
- a forced unhealthy `0.3.0 → 0.1.0` attempt ended `rolled-back`, restored the exact pre-plan profile hash, and rematerialized `node_modules` at `0.3.0`;
- the real M3 `web` profile installed `dsh-turn-fork@0.1.0`, restarted under its existing screen owner, reached an active Fleet RPC state, and retained all 12 existing session records;
- the final M5 Operations view reported only the production `m3-worker` target on rc.7, with `dsh-turn-fork` aligned and three remaining manifest-derived install candidates.

The acceptance sequence exposed and fixed three restart edge cases: HTTP becoming ready before the Fleet RPC plugin, an orphaned listener owned by the legacy DSH command, and the difference between attached `screen -DmS` and detached `screen -dmS` startup. Earlier failed attempts remain in the target audit log; the final profile and service are healthy.

The isolated `dsh-vision-subagent` exercise validates Fleet transport, exact-version installation, update, and rollback. It is not a semantic release approval for that plugin.

## Agent Delivery System V0

The Aibaji business-Agent controller also exposes a release-control plane for versioned Agent builds. A release freezes the built runtime, Agent config, Harness, tool contract, requirements, design, and evaluation artifacts. Promotion is strictly ordered from dev to eval to shadow to production. Eval-to-Shadow uses passing test/build evidence and a matching test-environment or frozen-fixture Benchmark; production data is first allowed for a deterministic read-only probe in Shadow, and that probe, human review, and a shadow scorecard are separate Production gates.

Release actions are console-session and CSRF protected. The task queue records the active release and manifest hash at submission time. Release manifests are hashed, persisted with mode 0600, verified on reload, and every create, gate, promotion, freeze, and rollback action is appended to the existing tamper-evident audit chain. V0 never grants writes or external network access in any environment.

See [Agent Delivery System V0](docs/delivery/AGENT_DELIVERY_SYSTEM_V0.md) and the versioned [log-reader pilot artifacts](docs/delivery/aibaji-log-reader/REQUIREMENTS.md).

## Current limitations

- install/update only; no remove, batch plan, DSH core upgrade, or config distribution;
- one plugin per plan and stable target devices only;
- install scripts are disabled; Git packages that require `prepare` will fail closed and roll back;
- rollback may require registry/network access to rematerialize the old frozen lockfile;
- screen is the only implemented Web restart owner;
- no Hub, device enrollment, member roles, signed approvals, secrets distribution, or asynchronous queue;
- Agent tasks are queued and durable on one Host, but there is no distributed scheduler, HA lease, retry policy, or per-turn cancellation;
- Benchmark V1 uses deterministic response/time assertions plus human review; it does not use an LLM judge;
- task records contain prompts and final responses in the private state directory; only hashes and bounded metadata enter the audit chain;
- the example manifest is development evidence, not a private team source of truth.

See [`docs/REQUIREMENTS.md`](docs/REQUIREMENTS.md) for the complete model, phased roadmap, and acceptance record.

## Roadmap

- V0: inventory, drift, and read-only update availability — complete;
- V1 preview: owner-approved exact install/update with rollback — implemented in `0.2.0`;
- V1 hardening: forced-command device identity, signed approvals, broader recovery tests;
- V2: dev/candidate/stable promotion and private immutable sources;
- V3/V4: enrollment, roles, revocation, outbound Hub transport, tasks, and team audit.

## License

MIT
