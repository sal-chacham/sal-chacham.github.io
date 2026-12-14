# Image for the Google Cloud Run job (Tel Aviv region) that downloads the chains
# which block servers outside Israel. See gcp/setup.sh.
FROM python:3.12-slim
WORKDIR /app
COPY collector/requirements.txt collector/requirements.txt
RUN pip install --no-cache-dir -r collector/requirements.txt google-cloud-storage==2.*
COPY collector collector
COPY gcp gcp
CMD ["python", "gcp/run_il.py"]
