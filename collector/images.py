"""Product photos by barcode, from Open Food Facts (open data, CC BY-SA).

Reads OFF's full daily export and keeps the photo of every barcode in our catalog.
The full list is cached in collector/images.json and refreshed once a week;
site/data/img.json keeps only barcodes that are in today's catalog, as the
part of the URL after IMG_BASE, to stay small.
"""
import datetime as dt
import gzip
import io
import json
import os
import sys
import time

import requests

IMG_BASE = "https://images.openfoodfacts.org/images/products/"
EXPORT = "https://static.openfoodfacts.org/data/en.openfoodfacts.org.products.csv.gz"
UA = "sal-chacham-price-compare/1.0 (open-source price comparison)"
CACHE = "collector/images.json"


def fetch_all(codes):
    """Stream OFF's daily full export (~1 GB gzip, tab-separated) and keep the photos of our barcodes.
    Any country counts, so imported products match too."""
    want = {c.lstrip("0") for c in codes}
    out, n = {}, 0
    with requests.get(EXPORT, headers={"User-Agent": UA}, stream=True, timeout=120) as r:
        r.raise_for_status()
        r.raw.decode_content = False
        text = io.TextIOWrapper(gzip.GzipFile(fileobj=r.raw), encoding="utf-8", errors="replace")
        head = text.readline().rstrip("\n").split("\t")
        ic, ii, ifr = head.index("code"), head.index("image_small_url"), head.index("image_url")
        for line in text:
            n += 1
            parts = line.split("\t", max(ic, ii, ifr) + 1)
            if len(parts) <= max(ic, ii, ifr):
                continue
            code = parts[ic].lstrip("0")
            if code in want:
                url = (parts[ii] or parts[ifr]).strip()
                if url.startswith(IMG_BASE):
                    out[code] = url[len(IMG_BASE):]
            if n % 500000 == 0:
                print(f"[images] {n:,} rows read, {len(out):,} photos matched", flush=True)
    print(f"[images] done: {n:,} rows, {len(out):,} photos matched", flush=True)
    return out


def main():
    cache = {}
    if os.path.exists(CACHE):
        with open(CACHE, encoding="utf-8") as f:
            cache = json.load(f)
    age = (dt.datetime.utcnow() - dt.datetime.fromisoformat(cache["at"])).days if cache.get("at") else 999
    with open("site/data/catalog.json", encoding="utf-8") as f:
        codes = [r[0] for r in json.load(f)["products"]]
    if age >= 7 or len(cache.get("img", {})) < 1000 or "--refresh" in sys.argv:
        try:
            imgs = fetch_all(codes)
            if len(imgs) > len(cache.get("img", {})) * 0.7:
                cache = {"at": dt.datetime.utcnow().isoformat(timespec="seconds"), "img": imgs}
                with open(CACHE, "w", encoding="utf-8") as f:
                    json.dump(cache, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        except Exception as e:  # noqa: BLE001
            print(f"[images] refresh failed, keeping the cache: {e}", flush=True)
    imgs = cache.get("img", {})
    keep = {c: imgs[c.lstrip("0")] for c in codes if c.lstrip("0") in imgs}
    with open("site/data/img.json", "w", encoding="utf-8") as f:
        json.dump({"base": IMG_BASE, "img": keep}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"[images] {len(keep)} of {len(codes)} catalog products have a photo", flush=True)


if __name__ == "__main__":
    main()
