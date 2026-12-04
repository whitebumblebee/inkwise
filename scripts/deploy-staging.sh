#!/usr/bin/env bash
# Builds the images with Cloud Build and deploys staging:
#   1. Cloud Build: web, sync, jobs, migrate images → Artifact Registry
#   2. Cloud Run Job inkwise-migrate-staging (runs only when staging-database-url has a value)
#   3. Cloud Run services inkwise-web-staging, inkwise-sync-staging, inkwise-jobs-staging
# Prints the URLs and checks each /healthz. Run scripts/gcp-bootstrap.sh staging first.
source "$(dirname "$0")/lib/guard-gcloud.sh"
cd "$INKWISE_ROOT"

ENV=staging
R="$INKWISE_GCP_REGION"
P="$INKWISE_GCP_PROJECT"
TAG="$(git rev-parse --short HEAD)$(git diff --quiet && git diff --cached --quiet || echo -dirty-$(date +%H%M%S))"
IMG="$R-docker.pkg.dev/$P/inkwise"
sa() { echo "inkwise-$1-$ENV@$P.iam.gserviceaccount.com"; }
has_secret() { [ -n "$(gc secrets versions list "$ENV-$1" --filter state=enabled --format 'value(name)' --limit 1 2>/dev/null)" ]; }

echo "== Build ($TAG)"
sentry_dsn_public=""
if has_secret sentry-dsn; then
  sentry_dsn_public="$(gc secrets versions access latest --secret="$ENV-sentry-dsn" 2>/dev/null || true)"
fi
gc builds submit --region "$R" --config cloudbuild.yaml \
  --substitutions "_TAG=$TAG,_REGION=$R,_ENV=$ENV,_NEXT_PUBLIC_SENTRY_DSN=$sentry_dsn_public" \
  --service-account "projects/$P/serviceAccounts/inkwise-build@$P.iam.gserviceaccount.com" \
  --gcs-source-staging-dir "gs://${P}_cloudbuild/source" .

common_env="INKWISE_ENV=$ENV,SENTRY_RELEASE=$TAG"
web_secrets=""
sync_secrets="SYNC_JWT_SECRET=$ENV-sync-jwt-secret:latest"
jobs_secrets=""
if has_secret database-url; then
  web_secrets+="DATABASE_URL=$ENV-database-url:latest,"
  sync_secrets+=",DATABASE_URL=$ENV-database-url:latest"
  jobs_secrets+="DATABASE_URL=$ENV-database-url:latest,"
fi
if has_secret sentry-dsn; then
  web_secrets+="SENTRY_DSN=$ENV-sentry-dsn:latest,"
  sync_secrets+=",SENTRY_DSN=$ENV-sentry-dsn:latest"
  jobs_secrets+="SENTRY_DSN=$ENV-sentry-dsn:latest,"
fi
if has_secret gemini-api-key; then web_secrets+="GEMINI_API_KEY=$ENV-gemini-api-key:latest,"; jobs_secrets+="GEMINI_API_KEY=$ENV-gemini-api-key:latest,"; fi
web_secrets+="AUTH_SECRET=$ENV-auth-secret:latest,SYNC_JWT_SECRET=$ENV-sync-jwt-secret:latest"
jobs_secrets="${jobs_secrets%,}"

echo "== Migrations"
if has_secret database-url; then
  gc run jobs deploy "inkwise-migrate-$ENV" --region "$R" --image "$IMG/migrate:$TAG" \
    --service-account "$(sa migrate)" --set-secrets "DATABASE_URL=$ENV-database-url:latest" \
    --set-env-vars "$common_env" --max-retries 0 --task-timeout 300s
  gc run jobs execute "inkwise-migrate-$ENV" --region "$R" --wait
else
  echo "   SKIPPED: $ENV-database-url has no value yet (add the Neon staging connection string)."
fi

echo "== Services"
# Public by design. The org blocks allUsers (Domain Restricted Sharing), so the service turns
# off its invoker IAM check instead (Cloud Run docs: "disable invoker IAM check").
gc run deploy "inkwise-web-$ENV" --region "$R" --image "$IMG/web:$TAG" --service-account "$(sa web)" \
  --no-invoker-iam-check --min-instances 0 --max-instances 3 --cpu 1 --memory 512Mi --cpu-boost \
  --set-env-vars "$common_env" --set-secrets "$web_secrets"

# Sync: WebSockets need the 60-minute timeout, session affinity and HTTP/1.1 (no end-to-end HTTP/2).
# One instance until the Hocuspocus Redis extension lands (tech.md). Request-based billing, scales to zero.
gc run deploy "inkwise-sync-$ENV" --region "$R" --image "$IMG/sync:$TAG" --service-account "$(sa sync)" \
  --no-invoker-iam-check --min-instances 0 --max-instances 1 --concurrency 1000 --timeout 3600 \
  --session-affinity --no-use-http2 --cpu 1 --memory 512Mi \
  --set-env-vars "$common_env" --set-secrets "$sync_secrets"

# Jobs: no public invoker; only the tasks service account (Cloud Tasks / Scheduler OIDC) may call it.
jobs_args=(--region "$R" --image "$IMG/jobs:$TAG" --service-account "$(sa jobs)" --no-allow-unauthenticated
  --min-instances 0 --max-instances 3 --timeout 600 --cpu 1 --memory 512Mi --set-env-vars "$common_env")
[ -n "$jobs_secrets" ] && jobs_args+=(--set-secrets "$jobs_secrets")
gc run deploy "inkwise-jobs-$ENV" "${jobs_args[@]}"
gc run services add-iam-policy-binding "inkwise-jobs-$ENV" --region "$R" \
  --member "serviceAccount:$(sa tasks)" --role roles/run.invoker >/dev/null

echo "== Health"
url() { gc run services describe "inkwise-$1-$ENV" --region "$R" --format 'value(status.url)'; }
WEB="$(url web)"; SYNC="$(url sync)"; JOBS="$(url jobs)"
printf 'web   %s  ' "$WEB"; curl -fsS "$WEB/api/healthz"; echo
printf 'home  %s  ' "$WEB/"; curl -fsS -o /dev/null -w '%{http_code}\n' "$WEB/"
printf 'sync  %s  ' "$SYNC"; curl -fsS "$SYNC/health"; echo
printf 'jobs  %s  (public request, expect 403) ' "$JOBS"; curl -s -o /dev/null -w '%{http_code}\n' "$JOBS/health"
