"""The chains the site covers, keyed by the id the scraper library uses."""

CHAINS = {
    # key: (scraper factory name, Hebrew display name, colour for the UI)
    "shufersal": ("SHUFERSAL", "שופרסל", "#e2231a"),
    "ramilevy": ("RAMI_LEVY", "רמי לוי", "#0057a8"),
    "victory": ("VICTORY_NEW_SOURCE", "ויקטורי", "#f39200"),
    "hazihinam": ("HAZI_HINAM", "חצי חינם", "#2e7d32"),
    "carrefour": ("YAYNO_BITAN_AND_CARREFOUR", "קרפור", "#004e9f"),
    "osherad": ("OSHER_AD", "אושר עד", "#c8102e"),
    "tivtaam": ("TIV_TAAM", "טיב טעם", "#7b1fa2"),
    "yohananof": ("YOHANANOF", "יוחננוף", "#00838f"),
}

# Yesh / Yesh Hesed stores are published inside Shufersal's files as sub-chains.
# They are split out into their own chain by sub-chain name.
SUBCHAIN_SPLITS = {
    "shufersal": [("yesh", "יש בשכונה / יש חסד", "#ef6c00", ("יש ", "יש חסד", "יש בשכונה", "יש-"))],
}

ALL_KEYS = list(CHAINS) + [s[0] for v in SUBCHAIN_SPLITS.values() for s in v]
