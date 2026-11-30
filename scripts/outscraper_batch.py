#!/usr/bin/env python3
"""Chunked Google Outscraper runner for 20-row canary and 1,000-5,000-row Qatar restaurant batches."""

from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.parse
import urllib.request
from pathlib import Path
from typing import Any

OUTSCRAPER_API_URL = "https://api.app.outscraper.com/maps/search-v3"
DEFAULT_OUTPUT = "raw_outscraper.jsonl"


def fetch_chunk(api_key: str, queries: list[str], limit_per_query: int) -> list[dict[str, Any]]:
    params: list[tuple[str, str]] = [("query", q) for q in queries]
    params.extend(
        [
            ("limit", str(limit_per_query)),
            ("language", "en"),
            ("region", "QA"),
            ("async", "false"),
        ]
    )
    url = f"{OUTSCRAPER_API_URL}?{urllib.parse.urlencode(params)}"
    req = urllib.request.Request(url, headers={"X-API-KEY": api_key, "Accept": "application/json"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        payload = json.loads(resp.read().decode("utf-8"))

    rows: list[dict[str, Any]] = []
    for group in payload.get("data", []):
        if isinstance(group, list):
            rows.extend(item for item in group if isinstance(item, dict))
        elif isinstance(group, dict):
            rows.append(group)
    return rows


def main() -> int:
    parser = argparse.ArgumentParser(description="Run Outscraper canary (20) or chunked batch (up to 5,000).")
    parser.add_argument("--mode", choices=("canary", "batch"), default="canary")
    parser.add_argument("--queries-file", required=True, help="Text file with one query/restaurant per line.")
    parser.add_argument("--limit", type=int, help="Total row cap (default 20 for canary, 1000 for batch).")
    parser.add_argument("--chunk-size", type=int, default=250, help="Queries per API chunk (250-500 recommended).")
    parser.add_argument("--per-query", type=int, default=1, help="Results per query.")
    parser.add_argument("--output", default=DEFAULT_OUTPUT)
    args = parser.parse_args()

    api_key = os.environ.get("OUTSCRAPER_API_KEY")
    if not api_key:
        print("OUTSCRAPER_API_KEY is not set.", file=sys.stderr)
        return 2

    queries = [line.strip() for line in Path(args.queries_file).read_text(encoding="utf-8").splitlines() if line.strip()]
    cap = args.limit or (20 if args.mode == "canary" else 1000)
    chunk_size = max(1, min(args.chunk_size, 500))
    out_path = Path(args.output)
    seen_ids: set[str] = set()
    written = 0

    with out_path.open("a", encoding="utf-8") as fh:
        for start in range(0, len(queries), chunk_size):
            if written >= cap:
                break
            chunk = queries[start : start + chunk_size]
            rows = fetch_chunk(api_key, chunk, args.per_query)
            for raw in rows:
                if written >= cap:
                    break
                key = str(raw.get("place_id") or raw.get("google_id") or raw.get("cid") or f"row:{written}")
                if key in seen_ids:
                    continue
                seen_ids.add(key)
                raw["rowIndex"] = written
                fh.write(json.dumps(raw, ensure_ascii=False) + "\n")
                written += 1
            fh.flush()
            os.fsync(fh.fileno())
            print(f"Flushed chunk {start // chunk_size + 1}: {written}/{cap} rows written to {out_path}")

    print(f"Completed Outscraper {args.mode}: {written} unique rows appended to {out_path}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
