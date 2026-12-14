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


CITY_FIX = {
    "תל אביב יפו": "תל אביב", "תל אביב - יפו": "תל אביב", "תל-אביב": "תל אביב", "תל אביב-יפו": "תל אביב",
    "ת\"א": "תל אביב", "ירושלים ": "ירושלים", "פתח תקוה": "פתח תקווה", "קרית גת": "קריית גת",
    "קרית אתא": "קריית אתא", "קרית ביאליק": "קריית ביאליק", "קרית מוצקין": "קריית מוצקין",
    "קרית שמונה": "קריית שמונה", "קרית ים": "קריית ים", "קרית אונו": "קריית אונו", "קרית מלאכי": "קריית מלאכי",
    "נהריה": "נהרייה", "הרצליה ": "הרצליה",
}


def norm_city(city):
    city = re.sub(r"\s+", " ", (city or "").strip().strip("-"))
    if not city or city.isdigit() or city in ("0", "לא ידוע", "unknown"):
        return ""
    return CITY_FIX.get(city, city)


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
                "address": f.get("address", "").strip(),
                "city": norm_city(f.get("city", "")),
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


def read_promos(path, chain, today):
    root = parse(path)
    if root is None:
        return {}, {}
    promos, items = {}, defaultdict(list)
    for el in root.iter():
        f = fields(el)
        if "promotionid" not in f:
            continue
        end = (f.get("promotionenddate") or "")[:10]
        if end and end < today:
            continue
        pid = f["promotionid"]
        codes, clubs, gift = [], set(), False
        for d in el.iter():
            name = local(d.tag)
            if name == "itemcode" and d.text:
                parent = fields(d.getparent())
                if parent.get("isgiftitem") == "1":
                    gift = True
                    continue
                raw = d.text.strip().lstrip("0")
                c = INTERNAL.get((chain, raw)) or norm_code(d.text, parent.get("itemtype"), chain)
                if c:
                    codes.append(c)
            elif name == "clubid" and d.text and d.text.strip():
                clubs.add(d.text.strip())
        if not codes:
            continue
        desc = re.sub(r"\s+", " ", f.get("promotiondescription", "")).strip()
        min_qty = max(1, int(num(f.get("minqty"), 1) or 1))
        dp = num(f.get("discountedprice"))
        rate = num(f.get("discountrate"))
        restricted = (
            f.get("additionaliscoupon") == "1"
            or (num(f.get("additionalminbasketamount"), 0) or 0) > 0
            or f.get("additionalistotal") == "1"
            or gift
        )
        club = 0 if not clubs or clubs <= {"0"} else 1
        promo = {"t": desc[:120], "e": end, "q": min_qty, "c": club}
        if restricted:
            promo["x"] = 1
        plus = PLUS_RE.search(desc)
        bundle = BUNDLE_RE.search(desc)
        if plus and not dp:
            a, b = int(plus.group(1)), int(plus.group(2))
            promo.update(k="plus", q=a + b, v=a)  # buy a+b, pay for a
        elif dp and dp > 0:
            if bundle and abs(float(bundle.group(2)) - dp) < 0.01 and int(bundle.group(1)) > 1:
                promo.update(k="bundle", q=int(bundle.group(1)), v=round(dp, 2))
            else:
                promo.update(k="unit_or_bundle", v=round(dp, 2))  # resolved on the client against the price
        elif rate and rate > 0:
            pct = rate / 100 if rate > 100 else rate
            if 0 < pct < 100:
                promo.update(k="pct", v=round(pct, 2))
        else:
            promo["k"] = "info"
        if len(codes) > 400:  # store-wide promos are information only
            promo["k"] = "info"
            codes = codes[:0]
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
            city = s["city"] or geo.get("city", "")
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
    cat_rows = []
    for code, p in products.items():
        amount, base = unit_amount(p["qty"], p["unit"])
        size = ""
        if p["qty"]:
            q = int(p["qty"]) if float(p["qty"]).is_integer() else p["qty"]
            size = f"{q} {p['unit']}".strip()
        cat_rows.append([code, p["name"], p["brand"], size, amount, base, categorize(p["name"]),
                         sorted(product_chains[code]), 1 if p["w"] else 0])
    # products sold by more chains first, then by name
    cat_rows.sort(key=lambda r: (-len(r[7]), r[1]))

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
        json.dump({"cats": CATEGORIES, "fields": ["code", "name", "brand", "size", "amount", "base", "cat", "chains", "weighted"],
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
