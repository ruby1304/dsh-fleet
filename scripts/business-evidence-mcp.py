#!/usr/bin/env python3
import hashlib
import json
import os
import sys
from pathlib import Path


MAX_BUNDLE_BYTES = 512 * 1024
TOOL_NAME = "read_business_evidence"


def response(request_id, result=None, error=None):
    value = {"jsonrpc": "2.0", "id": request_id}
    if error is not None:
        value["error"] = error
    else:
        value["result"] = result
    sys.stdout.write(json.dumps(value, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def tool_error(message):
    return {"content": [{"type": "text", "text": message}], "isError": True}


def catalog_path():
    raw = os.environ.get("DSH_BUSINESS_EVIDENCE_CATALOG", "").strip()
    if not raw:
        raise ValueError("DSH_BUSINESS_EVIDENCE_CATALOG is required")
    path = Path(raw).expanduser().resolve()
    if not path.is_file():
        raise ValueError("business evidence catalog does not exist")
    return path


def read_bundle(bundle_id):
    if not isinstance(bundle_id, str) or not bundle_id or len(bundle_id) > 128:
        raise ValueError("bundle_id must be a non-empty string of at most 128 characters")
    catalog_file = catalog_path()
    catalog = json.loads(catalog_file.read_text(encoding="utf-8"))
    if catalog.get("schemaVersion") != 1 or not isinstance(catalog.get("bundles"), dict):
        raise ValueError("business evidence catalog is invalid")
    entry = catalog["bundles"].get(bundle_id)
    if not isinstance(entry, dict):
        raise ValueError("unknown business evidence bundle")
    relative = entry.get("path")
    expected_sha = entry.get("sha256")
    if not isinstance(relative, str) or not isinstance(expected_sha, str) or len(expected_sha) != 64:
        raise ValueError("business evidence catalog entry is invalid")
    root = catalog_file.parent.resolve()
    bundle_file = (root / relative).resolve()
    if root not in bundle_file.parents or not bundle_file.is_file():
        raise ValueError("business evidence bundle path escapes the catalog directory")
    raw = bundle_file.read_bytes()
    if len(raw) > MAX_BUNDLE_BYTES:
        raise ValueError("business evidence bundle exceeds 512 KiB")
    actual_sha = hashlib.sha256(raw).hexdigest()
    if actual_sha != expected_sha:
        raise ValueError("business evidence bundle hash mismatch")
    bundle = json.loads(raw.decode("utf-8"))
    if not isinstance(bundle, dict) or bundle.get("work_item_id") != bundle_id:
        raise ValueError("business evidence bundle identity mismatch")
    return {
        "bundleId": bundle_id,
        "bundleSha256": actual_sha,
        "evidence": bundle,
    }


def handle(request):
    method = request.get("method")
    request_id = request.get("id")
    if method == "initialize":
        response(request_id, {
            "protocolVersion": "2025-03-26",
            "capabilities": {"tools": {}},
            "serverInfo": {"name": "business-evidence", "version": "1.0.0"},
        })
        return
    if method == "notifications/initialized":
        return
    if method == "tools/list":
        response(request_id, {"tools": [{
            "name": TOOL_NAME,
            "description": "Read one immutable, content-addressed Aibaji business evidence bundle from the configured local catalog. No network or write access.",
            "inputSchema": {
                "type": "object",
                "properties": {"bundle_id": {"type": "string", "minLength": 1, "maxLength": 128}},
                "required": ["bundle_id"],
                "additionalProperties": False,
            },
        }]})
        return
    if method == "tools/call":
        params = request.get("params")
        if not isinstance(params, dict) or params.get("name") != TOOL_NAME:
            response(request_id, tool_error("unsupported tool"))
            return
        arguments = params.get("arguments")
        if not isinstance(arguments, dict) or set(arguments) != {"bundle_id"}:
            response(request_id, tool_error("arguments must contain only bundle_id"))
            return
        try:
            value = read_bundle(arguments.get("bundle_id"))
            response(request_id, {"content": [{"type": "text", "text": json.dumps(value, ensure_ascii=False)}]})
        except Exception as error:
            response(request_id, tool_error(str(error)))
        return
    if request_id is not None:
        response(request_id, error={"code": -32601, "message": "method not found"})


def main():
    for line in sys.stdin:
        if not line.strip():
            continue
        try:
            request = json.loads(line)
            if not isinstance(request, dict):
                raise ValueError("request must be an object")
            handle(request)
        except Exception as error:
            response(None, error={"code": -32600, "message": str(error)})


if __name__ == "__main__":
    main()
