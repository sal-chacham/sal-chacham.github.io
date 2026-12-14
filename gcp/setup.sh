#!/usr/bin/env bash
# One-time setup, run in Google Cloud Shell inside your project:
#   git clone https://github.com/sal-chacham/sal-chacham.github.io && cd sal-chacham.github.io && bash gcp/setup.sh
set -euo pipefail
PROJECT=$(gcloud config get-value project 2>/dev/null)
REGION=me-west1                 # Tel Aviv
SCHED_REGION=europe-west1       # Cloud Scheduler only calls the job, any region works
BUCKET="${PROJECT}-sal-chacham"
[ -n "$PROJECT" ] || { echo "Choose a project first: gcloud config set project <PROJECT_ID>"; exit 1; }
echo "== project $PROJECT, region $REGION"

gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  cloudscheduler.googleapis.com storage.googleapis.com

NUM=$(gcloud projects describe "$PROJECT" --format='value(projectNumber)')
SA="${NUM}-compute@developer.gserviceaccount.com"

echo "== bucket gs://$BUCKET (files readable by anyone: they are public price files anyway)"
gcloud storage buckets describe "gs://$BUCKET" >/dev/null 2>&1 || \
  gcloud storage buckets create "gs://$BUCKET" --location="$REGION" --uniform-bucket-level-access
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member=allUsers --role=roles/storage.objectViewer >/dev/null
gcloud storage buckets add-iam-policy-binding "gs://$BUCKET" --member="serviceAccount:$SA" --role=roles/storage.objectAdmin >/dev/null
gcloud projects add-iam-policy-binding "$PROJECT" --member="serviceAccount:$SA" --role=roles/run.developer --condition=None >/dev/null

echo "== building and deploying the job (a few minutes)"
gcloud run jobs deploy collect-il --source . --region "$REGION" \
  --set-env-vars "BUCKET=$BUCKET" --task-timeout 3600 --max-retries 1 --cpu 1 --memory 2Gi

echo "== daily schedule, 04:30 Israel time"
URI="https://run.googleapis.com/v2/projects/$PROJECT/locations/$REGION/jobs/collect-il:run"
if gcloud scheduler jobs describe collect-il-daily --location "$SCHED_REGION" >/dev/null 2>&1; then
  gcloud scheduler jobs update http collect-il-daily --location "$SCHED_REGION" --schedule "30 4 * * *" \
    --time-zone "Asia/Jerusalem" --uri "$URI" --http-method POST --oauth-service-account-email "$SA"
else
  gcloud scheduler jobs create http collect-il-daily --location "$SCHED_REGION" --schedule "30 4 * * *" \
    --time-zone "Asia/Jerusalem" --uri "$URI" --http-method POST --oauth-service-account-email "$SA"
fi

echo "== first run now (about 10 minutes)"
gcloud run jobs execute collect-il --region "$REGION" --wait || echo "!! the run failed, see the logs link above"
echo
echo "=================================================================="
echo "Done. Send Claude this line:"
echo "IL_DUMPS_URL=https://storage.googleapis.com/$BUCKET/dumps-il.tar.gz"
echo "=================================================================="
