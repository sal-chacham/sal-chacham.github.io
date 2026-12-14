"""Download today's Stores, PriceFull and PromoFull files for every chain.

Files land in dumps/<ChainFolder>/ (already un-gzipped by the library).
A summary of what each chain returned is written to dumps/collect_report.json,
so the build step can show on the site which chains are fresh.
"""

import argparse
import json
import os
import sys
import time
import traceback

from il_supermarket_scarper import ScarpingTask
from il_supermarket_scarper.utils.file_types import FileTypesFilters

sys.path.insert(0, os.path.dirname(__file__))
from chains import CHAINS  # noqa: E402


DEFAULT_TYPES = ["STORE_FILE", "PRICE_FULL_FILE", "PROMO_FULL_FILE"]


def collect(chain_keys, dumps_dir, limit=None, timeout=60 * 60, file_types=None):
    report = {}
    file_types = [FileTypesFilters[t].name for t in (file_types or DEFAULT_TYPES)]
    for key in chain_keys:
        factory_name = CHAINS[key][0]
        started = time.time()
        try:
            task = ScarpingTask(
                enabled_scrapers=[factory_name],
                files_types=file_types,
                multiprocessing=1,
                output_configuration={"output_mode": "disk", "base_storage_path": dumps_dir},
                status_configuration={"database_type": "json", "base_path": os.path.join(dumps_dir, "status")},
                timeout_in_seconds=timeout,
            )
            task.start(limit=limit)
            task.join()
            report[key] = {"ok": True, "seconds": round(time.time() - started)}
        except Exception as exc:  # one chain failing must not stop the others
            traceback.print_exc()
            report[key] = {"ok": False, "error": str(exc)[:300], "seconds": round(time.time() - started)}
        print(f"[collect] {key}: {report[key]}", flush=True)
    return report


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--dumps", default="dumps")
    parser.add_argument("--chains", default=",".join(CHAINS), help="comma separated chain keys")
    parser.add_argument("--limit", type=int, default=None, help="max files per chain (for testing)")
    parser.add_argument("--types", default=",".join(DEFAULT_TYPES), help="file types, e.g. PROMO_FULL_FILE")
    args = parser.parse_args()

    keys = [k for k in args.chains.split(",") if k]
    report = collect(keys, args.dumps, limit=args.limit, file_types=args.types.split(","))
    os.makedirs(args.dumps, exist_ok=True)
    with open(os.path.join(args.dumps, "collect_report.json"), "w", encoding="utf-8") as fh:
        json.dump(report, fh, ensure_ascii=False, indent=1)


if __name__ == "__main__":
    main()
