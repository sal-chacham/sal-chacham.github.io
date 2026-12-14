"""Copy chain files downloaded by the Israeli runner into the main dumps folder,
and add their chains to the collect report."""
import json, os, shutil, sys

src, dst = sys.argv[1], sys.argv[2]
report_path = os.path.join(dst, "collect_report.json")
report = json.load(open(report_path, encoding="utf-8")) if os.path.exists(report_path) else {}
for folder in os.listdir(src):
    path = os.path.join(src, folder)
    if folder == "collect_report.json":
        report.update(json.load(open(path, encoding="utf-8")))
    elif os.path.isdir(path) and folder != "status":
        shutil.copytree(path, os.path.join(dst, folder), dirs_exist_ok=True)
        print(f"[merge_il] {folder}: {len(os.listdir(path))} files")
os.makedirs(dst, exist_ok=True)
json.dump(report, open(report_path, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
