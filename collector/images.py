"""Product photos by barcode, from Open Food Facts (open data, CC BY-SA).

Pages through every product OFF lists for Israel and keeps the front photo.
The full list is cached in collector/images.json and refreshed once a week;
site/data/img.json keeps only barcodes that are in today's catalog, as the
part of the URL after IMG_BASE, to stay small.
"""
import datetime as dt
import json
import os
import sys
import time

import requests

IMG_BASE = "https://images.openfoodfacts.org/images/products/"
API = "https://world.openfoodfacts.org/cgi/search.pl"
UA = "sal-chacham-price-compare/1.0 (open-source price comparison)"
CACHE = "collector/images.json"


def fetch_all():
    out, page = {}, 1
    while True:
        params = {"action": "process", "json": 1, "tagtype_0": "countries", "tag_contains_0": "contains",
                  "tag_0": "israel", "fields": "code,image_front_small_url,image_small_url",
                  "page_size": 1000, "page": page}
        for attempt in range(4):
            try:
                r = requests.get(API, params=params, headers={"User-Agent": UA}, timeout=90)
                r.raise_for_status()
                data = r.json()
                break
            except Exception as e:  # noqa: BLE001
                print(f"[images] page {page} try {attempt + 1}: {e}", flush=True)
                time.sleep(20)
        else:
            raise RuntimeError(f"page {page} failed")
        prods = data.get("products") or []
        for p in prods:
            url = p.get("image_front_small_url") or p.get("image_small_url") or ""
            code = str(p.get("code") or "").lstrip("0")
            if code and url.startswith(IMG_BASE):
                out[code] = url[len(IMG_BASE):]
        print(f"[images] page {page}: {len(prods)} products, {len(out)} with a photo (of {data.get('count')})", flush=True)
        if not prods or page * len(prods) >= int(data.get("count") or 0) or page >= 200:
            return out
        page += 1
        time.sleep(7)  # search API allows 10 requests a minute


def main():
    cache = {}
    if os.path.exists(CACHE):
        with open(CACHE, encoding="utf-8") as f:
            cache = json.load(f)
    age = (dt.datetime.utcnow() - dt.datetime.fromisoformat(cache["at"])).days if cache.get("at") else 999
    if age >= 7 or len(cache.get("img", {})) < 1000 or "--refresh" in sys.argv:
        try:
            imgs = fetch_all()
            if len(imgs) > len(cache.get("img", {})) * 0.7:
                cache = {"at": dt.datetime.utcnow().isoformat(timespec="seconds"), "img": imgs}
                with open(CACHE, "w", encoding="utf-8") as f:
                    json.dump(cache, f, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
        except Exception as e:  # noqa: BLE001
            print(f"[images] refresh failed, keeping the cache: {e}", flush=True)
    imgs = cache.get("img", {})
    with open("site/data/catalog.json", encoding="utf-8") as f:
        codes = [r[0] for r in json.load(f)["products"]]
    keep = {c: imgs[c.lstrip("0")] for c in codes if c.lstrip("0") in imgs}
    with open("site/data/img.json", "w", encoding="utf-8") as f:
        json.dump({"base": IMG_BASE, "img": keep}, f, ensure_ascii=False, separators=(",", ":"))
    print(f"[images] {len(keep)} of {len(codes)} catalog products have a photo", flush=True)


if __name__ == "__main__":
    main()
