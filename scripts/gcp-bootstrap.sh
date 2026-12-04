#!/usr/bin/env bash
# One-time (idempotent) setup of the Inkwise Google Cloud project for an environment.
# Usage: scripts/gcp-bootstrap.sh staging|production
# Enables APIs, creates the Artifact Registry repo, KMS key, Cloud Tasks queue, service
# accounts with least privilege, and Secret Manager secrets. Generated secrets get random
# values that are never printed; external secrets (database URL, AI keys, Sentry DSN) are
# created empty and listed at the end for the product owner to fill in.
source "$(dirname "$0")/lib/guard-gcloud.sh"

ENV="${1:?usage: gcp-bootstrap.sh staging|production}"
[[ "$ENV" =~ ^(staging|production)$ ]] || { echo "env must be staging or production" >&2; exit 1; }
R="$INKWISE_GCP_REGION"
P="$INKWISE_GCP_PROJECT"

echo "== APIs"
gc services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com \
  secretmanager.googleapis.com cloudkms.googleapis.com cloudtasks.googleapis.com \
  cloudscheduler.googleapis.com iamcredentials.googleapis.com

echo "== Artifact Registry"
gc artifacts repositories describe inkwise --location "$R" >/dev/null 2>&1 ||
  gc artifacts repositories create inkwise --location "$R" --repository-format docker --description "Inkwise images"

echo "== KMS (wraps per-user data keys)"
gc kms keyrings describe inkwise --location "$R" >/dev/null 2>&1 || gc kms keyrings create inkwise --location "$R"
gc kms keys describe "$ENV-dek-wrap" --keyring inkwise --location "$R" >/dev/null 2>&1 ||
  gc kms keys create "$ENV-dek-wrap" --keyring inkwise --location "$R" --purpose encryption --rotation-period 90d \
    --next-rotation-time "$(date -u -v+90d +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -d '+90 days' +%Y-%m-%dT%H:%M:%SZ)"

echo "== Build service account (shared by environments; least privilege)"
BUILD_SA="inkwise-build@$P.iam.gserviceaccount.com"
gc iam service-accounts describe "$BUILD_SA" >/dev/null 2>&1 ||
  gc iam service-accounts create inkwise-build --display-name "Inkwise Cloud Build"
gc artifacts repositories add-iam-policy-binding inkwise --location "$R" \
  --member "serviceAccount:$BUILD_SA" --role roles/artifactregistry.writer >/dev/null
gc projects add-iam-policy-binding "$P" --member "serviceAccount:$BUILD_SA" --role roles/logging.logWriter --condition None >/dev/null
gsutil_bucket="${P}_cloudbuild"
gc storage buckets describe "gs://$gsutil_bucket" >/dev/null 2>&1 || gc storage buckets create "gs://$gsutil_bucket" --location "$R"
gc storage buckets add-iam-policy-binding "gs://$gsutil_bucket" --member "serviceAccount:$BUILD_SA" --role roles/storage.objectViewer >/dev/null

echo "== Service accounts"
for sa in web sync jobs migrate tasks; do
  name="inkwise-$sa-$ENV"
  gc iam service-accounts describe "$name@$P.iam.gserviceaccount.com" >/dev/null 2>&1 ||
    gc iam service-accounts create "$name" --display-name "Inkwise $sa ($ENV)"
done
sa() { echo "inkwise-$1-$ENV@$P.iam.gserviceaccount.com"; }

# web, sync and jobs encrypt/decrypt data keys; nothing else can.
for s in web sync jobs; do
  gc kms keys add-iam-policy-binding "$ENV-dek-wrap" --keyring inkwise --location "$R" \
    --member "serviceAccount:$(sa "$s")" --role roles/cloudkms.cryptoKeyEncrypterDecrypter >/dev/null
done

echo "== Cloud Tasks queue (session-end jobs)"
gc tasks queues describe "$ENV-session-end" --location "$R" >/dev/null 2>&1 ||
  gc tasks queues create "$ENV-session-end" --location "$R" --max-attempts 8 --min-backoff 5s --max-backoff 300s
# web and sync may enqueue, acting as the tasks invoker identity.
for s in web sync; do
  gc tasks queues add-iam-policy-binding "$ENV-session-end" --location "$R" \
    --member "serviceAccount:$(sa "$s")" --role roles/cloudtasks.enqueuer >/dev/null
  gc iam service-accounts add-iam-policy-binding "$(sa tasks)" \
    --member "serviceAccount:$(sa "$s")" --role roles/iam.serviceAccountUser >/dev/null
done

echo "== Secrets"
generated=(auth-secret sync-jwt-secret)
external=(database-url gemini-api-key resend-api-key google-oauth-id google-oauth-secret sentry-dsn)
for name in "${generated[@]}" "${external[@]}"; do
  gc secrets describe "$ENV-$name" >/dev/null 2>&1 || gc secrets create "$ENV-$name" --replication-policy user-managed --locations "$R" >/dev/null
done
for name in "${generated[@]}"; do
  if [ -z "$(gc secrets versions list "$ENV-$name" --filter state=enabled --format 'value(name)' --limit 1 2>/dev/null)" ]; then
    # Random value straight into Secret Manager; never echoed or written to disk.
    openssl rand -base64 48 | tr -d '\n' | gc secrets versions add "$ENV-$name" --data-file=- >/dev/null
    echo "   generated $ENV-$name"
  fi
done
grant() { gc secrets add-iam-policy-binding "$ENV-$1" --member "serviceAccount:$(sa "$2")" --role roles/secretmanager.secretAccessor >/dev/null; }
grant sync-jwt-secret web; grant sync-jwt-secret sync
for s in web sync jobs migrate; do grant database-url "$s"; grant sentry-dsn "$s"; done
for s in web jobs; do grant gemini-api-key "$s"; done
for n in auth-secret resend-api-key google-oauth-id google-oauth-secret; do grant "$n" web; done
# Shared build-time Sentry auth token for uploading Next.js source maps in Cloud Build.
gc secrets describe sentry-auth-token >/dev/null 2>&1 ||
  gc secrets create sentry-auth-token --replication-policy user-managed --locations "$R" >/dev/null
gc secrets add-iam-policy-binding sentry-auth-token \
  --member "serviceAccount:$BUILD_SA" --role roles/secretmanager.secretAccessor >/dev/null

echo
echo "Done. Secrets still empty (add with: printf %s 'VALUE' | CLOUDSDK_CONFIG=\$HOME/.config/gcloud-inkwise gcloud secrets versions add $ENV-<name> --data-file=-):"
for name in "${external[@]}"; do
  if [ -z "$(gc secrets versions list "$ENV-$name" --filter state=enabled --format 'value(name)' --limit 1 2>/dev/null)" ]; then echo "  - $ENV-$name"; fi
done
