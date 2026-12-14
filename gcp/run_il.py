"""Cloud Run job: collect the chains that only answer Israeli addresses, and put them in the bucket."""
import os
import subprocess
import sys
import tarfile

from google.cloud import storage

CHAINS = os.environ.get("CHAINS", "victory,carrefour,hazihinam")
BUCKET = os.environ["BUCKET"]
OUT = "/tmp/dumps-il"

subprocess.run([sys.executable, "collector/collect.py", "--dumps", OUT, "--chains", CHAINS], check=True)
with tarfile.open("/tmp/dumps-il.tar.gz", "w:gz") as tar:
    for name in os.listdir(OUT):
        if name != "status":
            tar.add(os.path.join(OUT, name), arcname=name)
blob = storage.Client().bucket(BUCKET).blob("dumps-il.tar.gz")
blob.cache_control = "no-cache"
blob.upload_from_filename("/tmp/dumps-il.tar.gz")
print(f"uploaded {os.path.getsize('/tmp/dumps-il.tar.gz') / 1e6:.1f} MB to gs://{BUCKET}/dumps-il.tar.gz")
