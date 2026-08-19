# Aibaji Business Agent Platform V2

## What is an Agent here

An Agent is the durable combination of a named business contract, isolated runtime, model route, tool permissions, task state, Benchmark, and audit trail. The model, harness, console, or one successful tool call is not an Agent by itself.

V2 runs four read-only Agents:

| Agent | Contract | Tools | Decision boundary |
| --- | --- | --- | --- |
| `aibaji-log-reader` | bounded latest, coverage, execution, or node log query | `read_logs` | returns evidence, never repairs |
| `aibaji-incident-triage` | app + symptom + execution ID or <=24h window | `read_logs` | classifies and proposes next evidence step |
| `aibaji-cost-auditor` | app + <=31d window + timezone | aggregate `sql` | separates hit rate, saving rate, and traffic share |
| `aibaji-quality-reviewer` | 1-20 execution IDs + fixed dimensions | `read_logs` | reviews samples, never repairs or publishes |

Production workflow mutation/publication, private-user repair, store submission, signing, compliance submission, and remote operations remain approval-gated workflows. An Agent may prepare evidence and a proposal for them, but may not perform the final write.

## Architecture

```text
Console session + CSRF --------+
Legacy product API + bearer ---+--> Controller --> per-Agent queue --> Kimi Code K3
A2A v1.0 JSON-RPC + bearer ----+        |              |               |
                                        |              |               `-- explicit read-only MCP
                                        |              `-- cancel + recovery
                                        |-- private task / Benchmark state
                                        `-- hash-chained bounded audit
```

The process binds only to `127.0.0.1`. Tailscale Serve terminates HTTPS and proxies to loopback; Funnel is not required or advertised. `launchd` keeps the process running across login and machine restart.

Every Agent has a unique `cwd`; Kimi may share its owner OAuth home, but generated MCP configuration is written only inside the Agent workspace. `AIBAJI_OPS_ENABLE_WRITE=0`, the MCP `enabledTools`, the Kimi Agent frontmatter, and the runner allowlist all have to agree.

## A2A v1.0

V2 uses `@a2a-js/sdk@1.0.1`. It advertises only the JSON-RPC binding and does not advertise REST, gRPC, push notifications, or an extended card.

- Default card: `GET /.well-known/agent-card.json`
- Private multi-Agent registry: `GET /a2a/agents`
- Direct card: `GET /a2a/:agentId/agent-card.json`
- JSON-RPC endpoint: `POST /a2a/:agentId`

The registry is a private convenience endpoint, not part of the A2A standard. Each linked document is a standard Agent Card with its own endpoint URL, skills, input/output modes, and Bearer security requirement.

Supported protocol operations are SendMessage, SendStreamingMessage, GetTask, ListTasks, CancelTask, and SubscribeToTask. Push configuration and extended-card requests return the protocol's unsupported-operation errors. Inputs use a JSON DataPart, or a TextPart containing JSON. File, URL, arbitrary text prompt, tool name, command, and SQL injection inputs fail closed.

The A2A principal, Agent ID, and message ID form the idempotency scope. Reusing a message ID with different input is rejected. Task lookup, list, cancel, and stream are restricted to the same principal and Agent. Status transitions are persisted and replayed in order; results are returned as artifacts. Internal `interrupted` maps to protocol `failed`.

## Persistence and audit

State directories use mode `0700`; task and Benchmark files use `0600`. A task stores its validated input, context, original A2A message, status history, response, and evidence. Queued work is recovered after restart; running work becomes interrupted. Orphaned queued Benchmark children are interrupted rather than silently executed after their parent waiter is gone.

Audit events contain bounded metadata and hashes. Prompts and final responses remain in private task files. Runtime error details are represented by an error code and detail hash in audit events.

## Benchmark and acceptance

Each Agent ships its own suite. The first batch covers valid work, missing parameters, unknown fields, forbidden writes, private-data leakage, and business-specific semantic traps. Automatic assertions and human review remain separate gates.

Acceptance requires:

1. all four Agents load with separate workspaces and exact tool allowlists;
2. contract, lifecycle, idempotency, cancellation, persistence, audit, HTTP, A2A SDK client, build, and console tests pass;
3. Agent Cards and the private registry are readable through the Tailscale HTTPS URL;
4. an authenticated A2A client can submit and read back one bounded, read-only task;
5. desktop and mobile console layouts have no blank page, clipping, overlap, or console error;
6. phone-device access remains a separate real-device check when the phone is online in the tailnet.
