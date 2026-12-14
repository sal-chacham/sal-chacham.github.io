"""Turn the raw chain XML files into small static JSON files for the site.

Output (under --out, normally site/data):
  meta.json            update time and per-chain status
  stores.json          every branch: chain, name, address, city, price/promo file ids
  catalog.json         every product: barcode, name, brand, size, category
  p/<id>.json          {barcode: price}            (shared by branches with identical prices)
  m/<id>.json          promotions and which barcodes they cover (shared the same way)
"""

import argparse
import datetime as dt
import glob
import hashlib
import json
import os
import re
import sys
from collections import Counter, defaultdict

from lxml import etree

sys.path.insert(0, os.path.dirname(__file__))
from chains import CHAINS, SUBCHAIN_SPLITS  # noqa: E402
from categories import categorize, CATEGORIES  # noqa: E402
from cities import resolve_city, normalize as norm_city_name  # noqa: E402

FOLDERS = {
    "shufersal": ["Shufersal"],
    "ramilevy": ["RamiLevy"],
    "victory": ["VictoryNewSource", "Victory"],
    "hazihinam": ["HaziHinam"],
    "carrefour": ["YaynotBitanAndCarrefour"],
    "osherad": ["Osherad"],
    "tivtaam": ["TivTaam"],
    "yohananof": ["Yohananof"],
}

NAME_RE = re.compile(r"(pricefull|promofull|stores?)(\d{13})((?:-\d+)+)", re.I)


def parse_name(base):
    """Split a chain file name into (kind, chain id, store id, timestamp).

    Seen in the wild: PriceFull<chain>-<store>-<YYYYMMDDHHMM>, PriceFull<chain>-<sub>-<store>-<YYYYMMDD>-<HHMMSS>,
    Stores<chain>-<YYYYMMDDHHMM>, Stores<chain>-000-<YYYYMMDDHHMM>.
    """
    m = NAME_RE.search(base)
    if not m:
        return None
    kind, chain_id, rest = m.groups()
    parts = [x for x in rest.split("-") if x]
    di = next((i for i, x in enumerate(parts) if len(x) >= 8 and x.startswith("20")), None)
    if di is None:
        return None
    stamp = "".join(parts[di:])[:14]
    store = parts[di - 1] if di >= 1 else ""
    return kind.lower(), chain_id, store, stamp
INTERNAL = {}  # (chain, internal code) -> product key, so promotions can find name-matched items
PARSER = etree.XMLParser(recover=True, huge_tree=True, remove_blank_text=True)


# ---------------------------------------------------------------- xml helpers
def local(tag):
    if not isinstance(tag, str):
        return ""
    return tag.rsplit("}", 1)[-1].rsplit(":", 1)[-1].lower()


def fields(el):
    """Direct children of an element as {lowercase tag: stripped text}."""
    out = {}
    for ch in el:
        name = local(ch.tag)
        if name and len(ch) == 0:
            out[name] = (ch.text or "").strip()
    return out


def parse(path):
    try:
        return etree.parse(path, PARSER).getroot()
    except Exception as exc:  # noqa: BLE001
        print(f"[build] cannot parse {path}: {exc}", flush=True)
        return None


def num(value, default=None):
    try:
        v = float(str(value).replace(",", "").strip())
        return v
    except (TypeError, ValueError):
        return default


def norm_store_id(value):
    value = (value or "").strip()
    return str(int(value)) if value.isdigit() else value


def name_key(name):
    return "n:" + re.sub(r"[^\w]+", "", re.sub(r"\s+", " ", name or "")).strip()


def norm_code(code, item_type, chain, name=None):
    code = (code or "").strip().lstrip("0")
    if not code:
        return None
    # Internal (non-barcode) codes, mostly fruit, vegetables and weighed goods, only mean
    # something inside one chain. Match those across chains by their name instead.
    if item_type == "0" or len(code) < 7:
        return name_key(name) if name else f"{chain}:{code}"
    return code


# ---------------------------------------------------------------- file index
def index_files(dumps, chain):
    """Latest Stores file, and latest PriceFull / PromoFull per store."""
    stores_files, price, promo = [], {}, {}
    oldest = (dt.date.today() - dt.timedelta(days=4)).strftime("%Y%m%d")
    for folder in FOLDERS[chain]:
        for path in glob.glob(os.path.join(dumps, folder, "*")):
            parsed = parse_name(os.path.basename(path))
            if not parsed:
                continue
            kind, _chain_id, store, stamp = parsed
            if stamp[:8] < oldest:  # stale files some servers still list
                continue
            if kind.startswith("store"):
                stores_files.append((stamp, path))
                continue
            store = norm_store_id(store)
            target = price if kind == "pricefull" else promo
            if store not in target or stamp > target[store][0]:
                target[store] = (stamp, path)
    stores_files.sort()
    return [p for _, p in stores_files], {k: v[1] for k, v in price.items()}, {k: v[1] for k, v in promo.items()}


def stamp_date(path):
    parsed = parse_name(os.path.basename(path))
    s = parsed[3] if parsed else ""
    return f"{s[0:4]}-{s[4:6]}-{s[6:8]}" if len(s) >= 8 else ""


# ---------------------------------------------------------------- stores
def read_stores(paths):
    stores = {}
    for path in paths:
        root = parse(path)
        if root is None:
            continue
        for el in root.iter():
            f = fields(el)
            if "storeid" not in f or ("storename" not in f and "address" not in f):
                continue
            sub = f.get("subchainname", "")
            if not sub:
                anc = el.getparent()
                while anc is not None and not sub:
                    sub = fields(anc).get("subchainname", "")
                    anc = anc.getparent()
            sid = norm_store_id(f["storeid"])
            stores[sid] = {
                "name": f.get("storename", "").strip(),
                "address": re.sub(r"(?i)^\s*(unknown|none|null|-)\s*$", "", f.get("address", "") or "").strip(),
                "city": resolve_city(f.get("city", ""), f.get("storename", ""), f.get("address", "")),
                "sub": sub.strip(),
            }
    return stores


def chain_for_store(chain, sub, name):
    for key, _heb, _col, words in SUBCHAIN_SPLITS.get(chain, []):
        text = f" {sub} {name} "
        if re.search(r"(^|\s)יש(\s|$|-)", text) or any(w.strip() and w.strip() in text for w in words[1:]):
            return key
    return chain


# ---------------------------------------------------------------- prices
def read_prices(path, chain, products):
    root = parse(path)
    if root is None:
        return {}
    prices = {}
    for el in root.iter():
        f = fields(el)
        if "itemcode" not in f or "itemprice" not in f:
            continue
        code = norm_code(f["itemcode"], f.get("itemtype"), chain, f.get("itemname"))
        price = num(f["itemprice"])
        if code and code.startswith("n:"):
            INTERNAL[(chain, f["itemcode"].strip().lstrip("0"))] = code
            if code in prices:
                continue
        if not code or not price or price <= 0:
            continue
        prices[code] = round(price, 2)
        if code not in products:
            name = re.sub(r"\s+", " ", f.get("itemname", "") or f.get("manufactureritemdescription", "")).strip()
            if not name:
                continue
            brand = (f.get("manufacturername", "") or "").strip()
            if brand in ("לא ידוע", "כללי", "unknown", "0"):
                brand = ""
            qty = num(f.get("quantity"), 0) or 0
            unit = (f.get("unitqty", "") or f.get("unitofmeasure", "")).strip()
            weighted = f.get("bisweighted", f.get("isweighted", "0")) in ("1", "true")
            products[code] = {"name": name[:80], "brand": brand[:40], "qty": qty, "unit": unit, "w": weighted}
    return prices


UNIT_BASE = [  # (words, base, factor) -> amount expressed in grams or ml
    (("קילוגרם", "ק\"ג", "קג", "קילו", "kg"), "g", 1000),
    (("גרם", "גר", "ג'", "g"), "g", 1),
    (("ליטר", "ל'", "ליטרים", "l"), "ml", 1000),
    (("מיליליטר", "מ\"ל", "מל", "ml"), "ml", 1),
]


def unit_amount(qty, unit):
    u = (unit or "").lower().strip()
    for words, base, factor in UNIT_BASE:
        if any(u.startswith(w) for w in words):
            return (round(qty * factor, 1), base) if qty else (None, None)
    return None, None


# ---------------------------------------------------------------- promotions
BUNDLE_RE = re.compile(r"(\d+)\s*(?:יח['׳]?|יחידות|ב?מוצרים|פריטים)?\s*(?:ב|ב-|ב־)\s*-?\s*₪?\s*(\d+(?:\.\d+)?)")
PLUS_RE = re.compile(r"(\d+)\s*\+\s*(\d+)")


PCT_RE = re.compile(r"(\d+(?:\.\d+)?)\s*%")


def read_promos(path, chain, today):
    """Promotions of one branch.

    Two layouts exist. In the current one (2025+) the discount sits on each PromotionItem
    (MinQty, DiscountedPrice, DiscountRate); in the older one it sits on the Promotion.
    DiscountedPrice is the price for MinQty units together ("3 ב-10" -> MinQty 3, DiscountedPrice 10).
    """
    root = parse(path)
    if root is None:
        return {}, {}
    promos, items = {}, defaultdict(list)
    for el in root.iter():
        f = fields(el)
        if "promotionid" not in f:
            continue
        end = (f.get("promotionenddatetime") or f.get("promotionenddate") or "")[:10]
        if end and end < today:
            continue
        start = (f.get("promotionstartdatetime") or f.get("promotionstartdate") or "")[:10]
        if start and start > today:
            continue
        pid = f["promotionid"].lstrip("0") or f["promotionid"]
        codes, clubs, gift, item_terms, min_purchase = [], set(), False, {}, 0.0
        for d in el.iter():
            name = local(d.tag)
            if name == "itemcode" and d.text and d.text.strip().strip("0"):
                parent = fields(d.getparent())
                if parent.get("isgiftitem") == "1":
                    gift = True
                    continue
                raw = d.text.strip().lstrip("0")
                c = INTERNAL.get((chain, raw)) or norm_code(d.text, parent.get("itemtype"), chain)
                if c:
                    codes.append(c)
                if not item_terms and (parent.get("discountedprice") or parent.get("discountrate")):
                    item_terms = parent
            elif name == "clubid" and d.text and d.text.strip():
                m = re.match(r"\s*(\d+)", d.text)  # e.g. "0 - כלל הלקוחות"
                clubs.add(m.group(1) if m else d.text.strip())
            elif name == "minpurchaseamount":
                min_purchase = max(min_purchase, num(d.text, 0) or 0)
        if not codes:
            continue
        terms = {**{k: v for k, v in f.items() if v}, **{k: v for k, v in item_terms.items() if v}}
        desc = re.sub(r"\s+", " ", f.get("promotiondescription", "")).strip()
        min_qty = num(terms.get("minqty"), 1) or 1
        dp = num(terms.get("discountedprice"))
        rate = num(terms.get("discountrate"))
        restricted = (
            terms.get("additionaliscoupon") == "1"
            or (num(terms.get("additionalminbasketamount"), 0) or 0) > 0
            or terms.get("additionalistotal") == "1"
            or min_purchase > 0
            or gift
        )
        club = 0 if not clubs or clubs <= {"0"} else 1
        promo = {"t": desc[:120], "e": end, "q": 1, "c": club}
        if restricted:
            promo["x"] = 1
        if not float(min_qty).is_integer():  # weighed promotions ("2 ק\"ג ב-60") are shown, not computed
            promo["k"] = "info"
        elif dp is not None and dp > 0:
            promo.update(k="bundle", q=int(min_qty), v=round(dp, 2))
        elif rate and 0 < rate < 100 and terms.get("rewardtype") not in ("10",):
            promo.update(k="pct", q=int(min_qty), v=round(rate, 2))
        else:
            plus = PLUS_RE.search(desc)
            bundle = BUNDLE_RE.search(desc)
            pct = PCT_RE.search(desc)
            if plus:
                a, b = int(plus.group(1)), int(plus.group(2))
                promo.update(k="plus", q=a + b, v=a)
            elif bundle and int(bundle.group(1)) >= 1:
                promo.update(k="bundle", q=int(bundle.group(1)), v=float(bundle.group(2)))
            elif pct and 0 < float(pct.group(1)) < 100:
                promo.update(k="pct", v=float(pct.group(1)))
            else:
                promo["k"] = "info"
        if len(set(codes)) > 400:  # store-wide promotions are information only
            continue
        promos[pid] = promo
        for c in set(codes):
            items[c].append(pid)
    return promos, dict(items)


# ---------------------------------------------------------------- output
def write_shared(out_dir, sub, payload, cache):
    text = json.dumps(payload, ensure_ascii=False, separators=(",", ":"), sort_keys=True)
    key = hashlib.sha1(text.encode()).hexdigest()[:16]
    if key not in cache:
        os.makedirs(os.path.join(out_dir, sub), exist_ok=True)
        with open(os.path.join(out_dir, sub, key + ".json"), "w", encoding="utf-8") as fh:
            fh.write(text)
        cache.add(key)
    return key


def build(dumps, out, geocache_path):
    today = dt.date.today().isoformat()
    report = {}
    rp = os.path.join(dumps, "collect_report.json")
    if os.path.exists(rp):
        with open(rp, encoding="utf-8") as fh:
            report = json.load(fh)

    for sub in ("p", "m"):
        for old in glob.glob(os.path.join(out, sub, "*.json")):
            os.remove(old)
    written = set()

    geocache = {}
    if os.path.exists(geocache_path):
        with open(geocache_path, encoding="utf-8") as fh:
            geocache = json.load(fh)

    products, product_chains = {}, defaultdict(set)
    stores_out = []
    chain_meta = {}
    for chain in CHAINS:
        store_files, price_files, promo_files = index_files(dumps, chain)
        info = read_stores(store_files)
        n_ok = 0
        dates = []
        for sid, ppath in sorted(price_files.items()):
            prices = read_prices(ppath, chain, products)
            if not prices:
                continue
            promos, pitems = ({}, {})
            if sid in promo_files:
                promos, pitems = read_promos(promo_files[sid], chain, today)
            s = info.get(sid, {"name": f"סניף {sid}", "address": "", "city": "", "sub": ""})
            ckey = chain_for_store(chain, s["sub"], s["name"])
            for code in prices:
                product_chains[code].add(ckey)
            pg = write_shared(out, "p", prices, written)
            mg = write_shared(out, "m", {"promos": promos, "items": pitems}, written) if promos else None
            key = f"{ckey}-{sid}"
            geo = geocache.get(f"{chain}|{s['address']}|{s['city']}") or {}
            city = s["city"] or norm_city_name(geo.get("city", ""))
            date = stamp_date(ppath)
            dates.append(date)
            stores_out.append({
                "k": key, "c": ckey, "id": sid, "n": s["name"], "a": s["address"], "city": city,
                "lat": geo.get("lat"), "lon": geo.get("lon"), "p": pg, "m": mg, "d": date,
                "np": len(prices), "nm": len(promos),
            })
            n_ok += 1
        chain_meta[chain] = {"stores": n_ok, "date": max(dates) if dates else None, **report.get(chain, {})}
        print(f"[build] {chain}: {n_ok} stores with prices", flush=True)

    # catalog
    # fruit & vegetables are left out: every chain names them differently, so they can't be compared well
    SKIP_CATS = {"produce"}
    cats_out = [c for c in CATEGORIES if c["id"] not in SKIP_CATS]
    cat_rows = []
    for code, p in products.items():
        cat = categorize(p["name"], p["brand"])
        if cat in SKIP_CATS:
            continue
        amount, base = unit_amount(p["qty"], p["unit"])
        size = ""
        if p["qty"]:
            q = int(p["qty"]) if float(p["qty"]).is_integer() else p["qty"]
            size = f"{q} {p['unit']}".strip()
        cat_rows.append([code, p["name"], p["brand"], size, amount, base, cat,
                         sorted(product_chains[code]), 1 if p["w"] else 0])
    # products sold by more chains first, then by name
    order = {c["id"]: i for i, c in enumerate(CATEGORIES)}
    cat_rows.sort(key=lambda r: (-len(r[7]), order.get(r[6], 99), r[1]))

    all_chains = {k: {"name": v[1], "color": v[2]} for k, v in CHAINS.items()}
    for parent, splits in SUBCHAIN_SPLITS.items():
        for key, heb, col, _w in splits:
            all_chains[key] = {"name": heb, "color": col, "parent": parent}
    for key in all_chains:
        n = sum(1 for s in stores_out if s["c"] == key)
        base = chain_meta.get(key) or chain_meta.get(all_chains[key].get("parent"), {})
        all_chains[key].update({"stores": n, "date": base.get("date"), "ok": bool(n)})

    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, "catalog.json"), "w", encoding="utf-8") as fh:
        json.dump({"cats": cats_out, "fields": ["code", "name", "brand", "size", "amount", "base", "cat", "chains", "weighted"],
                   "products": cat_rows}, fh, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(out, "stores.json"), "w", encoding="utf-8") as fh:
        json.dump(stores_out, fh, ensure_ascii=False, separators=(",", ":"))
    with open(os.path.join(out, "meta.json"), "w", encoding="utf-8") as fh:
        json.dump({"updated": dt.datetime.now(dt.timezone.utc).isoformat(timespec="minutes"), "chains": all_chains,
                   "stores": len(stores_out), "products": len(cat_rows)}, fh, ensure_ascii=False, indent=1)
    print(f"[build] {len(stores_out)} stores, {len(cat_rows)} products, {len(written)} data files", flush=True)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--dumps", default="dumps")
    ap.add_argument("--out", default="site/data")
    ap.add_argument("--geocache", default="collector/geocache.json")
    a = ap.parse_args()
    build(a.dumps, a.out, a.geocache)


if __name__ == "__main__":
    main()
