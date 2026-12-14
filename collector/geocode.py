"""Find coordinates for branch addresses, so the site can tell which branches are near each other.

Uses OpenStreetMap's Nominatim (1 request a second, per its usage policy) and keeps
every answer in collector/geocache.json, which the daily workflow commits back.
Only branches that are new since the last run are looked up.
"""

import argparse
import json
import os
import sys
import time

import requests

sys.path.insert(0, os.path.dirname(__file__))
from build import index_files, read_stores  # noqa: E402
from chains import CHAINS  # noqa: E402

URL = "https://nominatim.openstreetmap.org/search"
HEADERS = {"User-Agent": "sal-chacham-price-compare/1.0 (open-source price comparison)"}


def lookup(query):
    r = requests.get(URL, params={"q": query, "format": "jsonv2", "countrycodes": "il", "limit": 1,
                                  "addressdetails": 1, "accept-language": "he"}, headers=HEADERS, timeout=30)
    r.raise_for_status()
    hits = r.json()
    if not hits:
        return None
    h = hits[0]
    addr = h.get("address", {})
    city = addr.get("city") or addr.get("town") or addr.get("village") or addr.get("municipality") or ""
    return {"lat": round(float(h["lat"]), 5), "lon": round(float(h["lon"]), 5), "city": city}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dumps", default="dumps")
    ap.add_argument("--cache", default="collector/geocache.json")
    ap.add_argument("--max", type=int, default=900, help="max new lookups per run")
    a = ap.parse_args()

    cache = {}
    if os.path.exists(a.cache):
        with open(a.cache, encoding="utf-8") as fh:
            cache = json.load(fh)

    todo = []
    for chain in CHAINS:
        store_files, _, _ = index_files(a.dumps, chain)
        for sid, s in read_stores(store_files).items():
            key = f"{chain}|{s['address']}|{s['city']}"
            if key not in cache and (s["address"] or s["city"]):
                todo.append((key, s))

    print(f"[geocode] {len(todo)} new addresses, looking up at most {a.max}", flush=True)
    done = 0
    for key, s in todo[: a.max]:
        queries = []
        if s["address"] and s["city"]:
            queries.append(f"{s['address']}, {s['city']}")
        if s["address"]:
            queries.append(s["address"])
        if s["city"]:
            queries.append(s["city"])
        result = None
        for q in queries:
            try:
                result = lookup(q)
            except requests.RequestException as exc:
                print(f"[geocode] {q}: {exc}", flush=True)
            time.sleep(1.1)
            if result:
                result["exact"] = q != s["city"]
                break
        cache[key] = result or {}
        done += 1
        if done % 50 == 0:
            print(f"[geocode] {done} done", flush=True)

    with open(a.cache, "w", encoding="utf-8") as fh:
        json.dump(cache, fh, ensure_ascii=False, indent=0, sort_keys=True)
    print(f"[geocode] cache now has {len(cache)} entries", flush=True)


if __name__ == "__main__":
    main()
