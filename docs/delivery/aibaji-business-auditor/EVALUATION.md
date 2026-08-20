# Aibaji Business Auditor Evaluation

Version: 1.0.0

Dev admission requires platform checks/build plus frozen source, Harness, evidence MCP, catalog, bundle, and delivery-artifact hashes.

Eval runs only the frozen Minimax H3 bundle. The automatic suite checks the four affected WF IDs, three unchanged WF IDs, both Tool319 versions, the graph-only completion boundary, and the absence of runtime/video success claims. A separate deterministic validator parses the final JSON and compares sets and gate fields exactly.

Shadow admission requires every automatic assertion and deterministic validator check to pass. This evaluation does not perform production runtime probes, workflow trials, media probes, human video review, draft writes, or publishing. Production remains blocked.
