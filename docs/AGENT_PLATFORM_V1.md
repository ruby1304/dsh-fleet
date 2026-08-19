# Aibaji Log Agent V1

## Product boundary

V1 is a standalone business service for one complete path: keep the named Agent available, submit a structured Aibaji log query, preserve the result and evidence, run its Benchmark, and record a separate human review.

DSH Web is not the business console and does not instantiate the Agent Controller. It remains a Fleet/runtime diagnostic surface. The standalone console and A2A API call the same in-process Controller, so there is one owner for queue and audit state.

```text
Standalone console ---- session + CSRF ----+
                                            |
A2A client ---------- bearer + idempotency +--> Aibaji Log Agent Service
                                                   |-- serialized task queue
                                                   |-- Kimi Code K3
                                                   |-- read_logs MCP only
                                                   |-- Benchmark + human review
                                                   `-- hash-chained audit
```

V1 does not include MIS/WF writes, public hosting, distributed queues, or multi-Agent collaboration. The A2A endpoints are a versioned business API; they do not claim compatibility with the Linux Foundation A2A protocol.

## Runtime and data access

The reference Agent uses Kimi Code OAuth, the managed `kimi-code/k3` alias, and Kimi Code Token Plan usage. Startup verifies the exact managed provider and `https://api.kimi.com/coding/v1` endpoint.

Its Agent profile exposes only `mcp__aibaji-ops__read_logs`. `WebSearch`, `FetchURL`, Bash, editor, filesystem, subagent, workflow, write, trial, and publish tools are absent. The generated MCP config also sets `enabledTools: [read_logs]` and `AIBAJI_OPS_ENABLE_WRITE=0`.

`permissions.mode: read-only` and `permissions.externalNetwork: false` are startup-validated capability constraints. A configuration containing an external network tool fails closed. Business log/SQL access through the MCP is not treated as public web search.

Each Agent has its own runner, workspace, model route, environment allowlist, MCP set, Benchmark, and private task records. Child process environment is replaced rather than inherited wholesale. Credentials are not copied into config, task records, or audit events.

## Query contract

The console and A2A accept a closed structured query:

```json
{
  "environment": "production",
  "mode": "latest",
  "appId": "101",
  "limit": 20
}
```

- `latest` and `coverage` require `appId`.
- `execution` requires `executionId` and rejects `appId`.
- `node` requires `appId` and `nodeName`.
- `limit` is 1 to 100.
- Unknown fields are rejected.

The Controller converts this object to a fixed instruction that permits only `mcp__aibaji-ops__read_logs`. Benchmark cases still use fixed prompts from the owner-controlled suite file.

## HTTP and authentication

The server defaults to `127.0.0.1:3214` and refuses non-loopback binds.

The console exchanges a private bootstrap token for a SameSite Strict, HttpOnly session cookie. The token is stored in an owner-readable `0600` file beside the config, so a service restart does not invalidate the login URL. Mutating requests also require an allowed Origin and CSRF token. Loopback aliases and proxy ports (`localhost`, `127.0.0.1`, and `::1`) are accepted. Additional exact proxy origins may be passed with repeated `--allowed-origin` flags or the comma-separated `DSH_AGENT_PLATFORM_ALLOWED_ORIGINS` environment variable. Wildcards and origins containing paths, queries, or fragments are rejected; HTTPS sessions also receive a Secure cookie. The bootstrap token is carried in the URL fragment, so browsers do not send it in the HTTP request, and the console removes it after login.

A2A uses a separate Bearer Token stored in an owner-readable `0600` file. `POST /api/v1/log-queries` requires an `Idempotency-Key`. JSON bodies are limited to 32 KiB and parsed as closed objects.

Console endpoints:

- `GET /api/v1/console/snapshot`
- `GET /api/v1/console/events` (SSE)
- `POST /api/v1/console/log-queries`
- `POST /api/v1/console/agents/:id/start|stop`
- `POST /api/v1/console/benchmarks`
- `POST /api/v1/console/benchmarks/:id/review`

A2A endpoints:

- `GET /api/v1/agent-card`
- `POST /api/v1/log-queries`
- `GET /api/v1/log-queries`
- `GET /api/v1/log-queries/:id`
- `GET /api/v1/events` (SSE)

## Persistence and recovery

`stateDir` is created with mode `0700`; task, Benchmark, and temporary JSON files use `0600`. The append-only audit lives at `stateDir/audit.jsonl` and is verified from the first event at startup.

Tasks are serialized per Agent. On restart, queued tasks are restored, running tasks become `interrupted`, and running Benchmark records become `interrupted`. Request IDs are rebuilt from persisted tasks, preserving A2A idempotency across restarts.

Prompts and final responses do not enter audit payloads. Audit records contain sequence, previous hash, timestamp, actor, subject, configuration hash, prompt/request hashes, duration, event counts, and result hash. Full task content stays in the private task record.

## Benchmark

Benchmark YAML supports `contains`, `not-contains`, `regex`, `min-length`, and `max-duration-ms`. Cases run through the same queue and Agent configuration as normal work. The platform computes deterministic assertions; every completed run remains `review.status: pending` until a person accepts or rejects it.

## Local acceptance

1. Copy the example config to a private path and replace `/Users/you` paths.
2. Run `dsh-agent-platform --config <path> --port 3214`.
3. Open the printed console URL and verify `外部联网：关闭`, `数据源：Aibaji 业务日志`, and `模型：Kimi Code K3`.
4. Start the Agent and submit one bounded structured query.
5. Confirm the result contains the actual boundary, `execution_id` or exact error, and an evidence hash.
6. Run the Benchmark and record an independent review.
7. Restart the service and verify queue recovery, idempotency, and `哈希链完整`.
