# Aibaji Business Auditor Design

Version: 1.0.0

The business layer is separated from the proven `aibaji-log-reader` kernel. Deterministic collectors freeze workflow/tool snapshots and hashes. The Agent reads only a catalogued bundle through `business-evidence-mcp.py`, then performs business synthesis with the managed Kimi Code K3 Harness.

The evidence MCP accepts a bundle ID, resolves only a catalog-relative path, checks the expected SHA-256 and embedded work-item identity, enforces a 512 KiB limit, and exposes no network or write operation.

V1 uses the existing platform `quality-review` task envelope as a compatibility adapter. Adding a dedicated business-audit task kind is intentionally deferred so the accepted `platform.mjs` and `aibaji-log-reader` Release identity remain unchanged.
