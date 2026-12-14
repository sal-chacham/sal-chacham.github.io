"""Turn the city field of a chain's store file into a city name.

Several chains (Shufersal among them) publish the Central Bureau of Statistics locality code
instead of a name. The code table comes from data.gov.il and is cached in collector/cities.json.
When the field is empty, the city is looked for in the branch name ("שלי הוד השרון- ...").
"""
import json
import os
import re

import requests

CACHE = os.path.join(os.path.dirname(__file__), "cities.json")
API = "https://data.gov.il/api/3/action/datastore_search"
RESOURCE = "5c78e9fa-c2e2-4771-93ff-7f400a12f7ba"  # רשימת יישובים, הלמ"ס

ABBREV = {
    'ת"א': "תל אביב-יפו", "תל אביב": "תל אביב-יפו", "תל-אביב": "תל אביב-יפו", "תל אביב יפו": "תל אביב-יפו",
    'פ"ת': "פתח תקווה", "פתח תקוה": "פתח תקווה", 'ראשל"צ': "ראשון לציון", 'ב"ש': "באר שבע", 'ק"ש': "קריית שמונה",
    'ר"ג': "רמת גן", 'ר"ע': "ראש העין", 'ב"ב': "בני ברק", 'נ"צ': "נס ציונה", 'ק. גת': "קריית גת", 'ק.גת': "קריית גת",
    'ק. אתא': "קריית אתא", 'ק.אתא': "קריית אתא", 'ק. ביאליק': "קריית ביאליק", 'ק. מוצקין': "קריית מוצקין",
    'ק. ים': "קריית ים", 'ק. אונו': "קריית אונו", 'ק. מלאכי': "קריית מלאכי", 'ק. שמונה': "קריית שמונה",
    "מודיעין": "מודיעין-מכבים-רעות", "יפו": "תל אביב-יפו", "הרצליה פיתוח": "הרצליה",
}


def _clean(name):
    name = re.sub(r"\s+", " ", (name or "").replace("־", "-").replace("–", "-").replace("—", "-")).strip(" -")
    # the CBS table writes some names reversed with brackets, e.g. "קרית ים" vs "קריית ים"
    name = re.sub(r"^קרית ", "קריית ", name)
    name = re.sub(r"\s*-\s*", "-", name)
    return ABBREV.get(name, name)


def load_codes():
    if os.path.exists(CACHE):
        with open(CACHE, encoding="utf-8") as fh:
            return json.load(fh)
    codes = {}
    try:
        r = requests.get(API, params={"resource_id": RESOURCE, "limit": 5000}, timeout=60,
                         headers={"User-Agent": "sal-chacham-price-compare/1.0"})
        r.raise_for_status()
        for rec in r.json()["result"]["records"]:
            code = str(rec.get("סמל_ישוב", "")).strip()
            name = _clean(str(rec.get("שם_ישוב", "")))
            if code.isdigit() and name:
                codes[str(int(code))] = name
        with open(CACHE, "w", encoding="utf-8") as fh:
            json.dump(codes, fh, ensure_ascii=False, indent=0, sort_keys=True)
        print(f"[cities] {len(codes)} locality codes from data.gov.il", flush=True)
    except Exception as exc:  # noqa: BLE001
        print(f"[cities] could not load locality codes: {exc}", flush=True)
    return codes


_CODES = None
_NAMES_RX = None


def _names_rx():
    global _NAMES_RX
    if _NAMES_RX is None:
        names = set(_CODES.values()) | set(ABBREV)
        names = sorted((n for n in names if len(n) >= 3), key=len, reverse=True)
        _NAMES_RX = re.compile(r"(?<![א-ת])(" + "|".join(re.escape(n) for n in names) + r")(?![א-ת])")
    return _NAMES_RX


def resolve_city(raw, store_name="", address=""):
    global _CODES
    if _CODES is None:
        _CODES = load_codes()
    raw = (raw or "").strip()
    if raw.isdigit():
        name = _CODES.get(str(int(raw)), "")
        if name:
            return name
    elif raw and raw not in ("0", "לא ידוע", "unknown"):
        return _clean(raw)
    for text in (store_name, address):
        m = _names_rx().search((text or "").replace("־", "-"))
        if m:
            return _clean(m.group(1))
    return ""


def normalize(name):
    return _clean(name)
