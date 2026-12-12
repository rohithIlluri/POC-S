# Deploying Tap to Cloud Run + Cloud SQL

A staging deploy of the pilot stack: the `tapd` container on Cloud Run, Postgres on Cloud SQL, secrets in Secret Manager.

**Status of this guide.** The image, the Postgres store, the `host=/cloudsql/…` connection style and graceful shutdown were run and checked locally (see "What was checked"). The `gcloud` commands below use flags confirmed against the CLI's own help, but they have **not been run against a real project** — treat the first deploy as the test, and check current Cloud SQL tiers and pricing before you commit.

## Read this first: what the pilot needs that this repo doesn't have yet

| Constraint | Why | What to do |
| --- | --- | --- |
| **CPU always on.** | The handshake janitor is a background goroutine; with request-only CPU it stalls between requests. (Taps are played before the claim returns, so nothing else depends on it.) | `--no-cpu-throttling`. |
| **Dev attestation.** | Device keys are accepted with `dev:` tokens. | Fine for staging; real App Attest / Play Integrity verification is needed before a public pilot. |

## 0. Variables

```bash
PROJECT=my-project  REGION=us-central1  SVC=tap-staging
REPO=tap  IMAGE=$REGION-docker.pkg.dev/$PROJECT/$REPO/tapd:$(git rev-parse --short HEAD)
SQL=tap-pg  DB=tap  DBUSER=tap
gcloud config set project $PROJECT
gcloud services enable run.googleapis.com sqladmin.googleapis.com secretmanager.googleapis.com \
  artifactregistry.googleapis.com cloudbuild.googleapis.com
```

## 1. Build and push the image

```bash
gcloud artifacts repositories create $REPO --repository-format=docker --location=$REGION
gcloud builds submit pocs/tap --tag $IMAGE      # uses pocs/tap/Dockerfile
```

## 2. Postgres

```bash
gcloud sql instances create $SQL --database-version=POSTGRES_16 --region=$REGION \
  --edition=ENTERPRISE --tier=db-f1-micro          # smallest shared-core tier; check current tiers
gcloud sql databases create $DB --instance=$SQL
DBPASS=$(openssl rand -hex 16)
gcloud sql users create $DBUSER --instance=$SQL --password=$DBPASS
```

Cloud Run reaches Cloud SQL over a Unix socket, so the URL names the socket as `host`:

```
postgres://tap:PASSWORD@/tap?host=/cloudsql/PROJECT:REGION:tap-pg
```

(This form was verified against a local Postgres socket. Migrations apply on start.)

## 3. Secrets

The receipt-signing key is created once and kept in the database (`server_secrets`), so there is nothing to generate. To hold it outside the database instead, set `TAP_RECEIPT_KEY` from `tapd -gen-secrets`; it must then never change for the life of the database.

```bash
mk() { printf %s "$2" | gcloud secrets create "$1" --data-file=-; }
mk tap-admin-token  "$(openssl rand -hex 16)"
mk tap-database-url "postgres://$DBUSER:$DBPASS@/$DB?host=/cloudsql/$PROJECT:$REGION:$SQL"

# let the service's account read them and connect to Cloud SQL
SA=$(gcloud iam service-accounts list --filter="displayName:Compute Engine default" --format='value(email)')
for s in tap-admin-token tap-database-url; do
  gcloud secrets add-iam-policy-binding $s --member=serviceAccount:$SA --role=roles/secretmanager.secretAccessor
done
gcloud projects add-iam-policy-binding $PROJECT --member=serviceAccount:$SA --role=roles/cloudsql.client
```

## 4. Deploy (private staging)

```bash
gcloud run deploy $SVC --image=$IMAGE --region=$REGION --port=8080 \
  --no-allow-unauthenticated \
  --min-instances=1 --no-cpu-throttling --timeout=30 \
  --add-cloudsql-instances=$PROJECT:$REGION:$SQL \
  --set-secrets=DATABASE_URL=tap-database-url:latest,TAP_ADMIN_TOKEN=tap-admin-token:latest
```

`--no-allow-unauthenticated` keeps staging private while attestation is still `dev:`. Reach the service through an authenticated proxy:

```bash
gcloud run services proxy $SVC --region=$REGION --port=8080 &     # http://localhost:8080
open http://localhost:8080                                         # the app (/demo.html: two-phone demo)
open http://localhost:8080/admin.html                              # token: gcloud secrets versions access latest --secret=tap-admin-token
```

## 5. Smoke test

With the proxy running, the same scenarios CI runs against a local server run against the deployed one, including a burst:

```bash
go run ./backend/cmd/tapsim -url http://localhost:8080 -burst 100
```

Then check `/admin.html`: the claims just made should show as success rate, failure reasons and channel rows.

## Operating notes

- **Shutdown.** Cloud Run sends SIGTERM and allows 10 s. `tapd` stops accepting requests, lets in-flight claims finish (they wait up to 10 s for a partner), drains the event queue, then exits. A claim still waiting when the container stops gets an `expired` answer; the phone retries.
- **Logs.** `tapd` logs one line per event to stdout (Cloud Logging picks it up). Internal errors are logged server-side and returned to clients as a generic 500.
- **Rolling a new image.** `gcloud run deploy $SVC --image=NEWIMAGE …` — during the swap two revisions briefly overlap; waiting claims find their match through the database, but sign-in codes requested on the old revision won't verify on the new one.
- **Rotating the admin token** is safe (`gcloud secrets versions add`); rotating the salt or receipt key is not.

## What was checked

Run locally for this guide:

- `docker build` of `pocs/tap/Dockerfile` (21 MB image, runs as non-root user 65532, distroless base).
- The container serving the demo in `-dev` mode, and against Postgres with the three secrets and an admin token: full `tapsim` scenarios, `/v1/admin/stats` with the token, clean SIGTERM shutdown, and a refusal to start when the secrets are missing.
- The `host=/cloudsql/…`-style URL against a local Postgres Unix socket (migrations applied, server started).
- Two server instances over one database: a claim on instance 1 and its partner on instance 2 match in well under a second instead of waiting out the 10 s window (`TestMatchAcrossInstances`).
- Every `gcloud` flag above exists in the installed CLI's help. Not verified: that the commands succeed against a real project, IAM role names for your org, and current Cloud SQL tier availability and price.
