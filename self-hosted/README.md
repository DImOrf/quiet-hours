# Quiet Hours on your own computer or server

The Python version, for people who'd rather not use Cloudflare. It has the same tools and
the same notebook format. Run these commands in this folder.

```
pip install -r requirements.txt
python server.py
```

It answers at `http://127.0.0.1:8000/mcp`. To make it public, run the Dockerfile on a host
with an HTTPS address and a disk that survives restarts, mounted at `/data`. Run one copy,
not several, and turn on rate limiting at your host.

| Setting | Meaning |
|---|---|
| `QUIET_DOMAIN` | Your address without `https://`. Set this when public. |
| `QUIET_DATA` | Where notebooks and books are kept. Back this up. |
| `QUIET_YEARS_AFTER_DEATH` | 70 by default: only authors who died longer ago. |
| `QUIET_MIRROR` | Which Project Gutenberg mirror to fetch from. |
| `QUIET_CACHE_MB` | Disk space for books, 1000 by default. |
| `QUIET_SCRATCH` | A fast local folder, only when `QUIET_DATA` is a mounted bucket. |

## On Google Cloud Run

You don't need to buy a domain: Cloud Run gives you a free `https://….run.app` address. A
storage bucket keeps the notebooks. You need a Google Cloud project with billing turned on
and the `gcloud` tool, or Cloud Shell in the browser. Bucket names are unique worldwide, so
choose your own.

These commands haven't been run against a live project yet.

```
PROJECT=your-project-id
BUCKET=your-bucket-name
REGION=europe-west1
ACCOUNT=quiet-hours@$PROJECT.iam.gserviceaccount.com

gcloud config set project $PROJECT
gcloud services enable run.googleapis.com cloudbuild.googleapis.com artifactregistry.googleapis.com
gcloud iam service-accounts create quiet-hours
gcloud storage buckets create gs://$BUCKET --location=$REGION \
  --uniform-bucket-level-access --public-access-prevention --soft-delete-duration=0
gcloud storage buckets add-iam-policy-binding gs://$BUCKET \
  --member="serviceAccount:$ACCOUNT" --role=roles/storage.objectUser

gcloud run deploy quiet-hours --source . --region=$REGION \
  --allow-unauthenticated --service-account=$ACCOUNT \
  --max-instances=1 --concurrency=40 --memory=1Gi \
  --set-env-vars=QUIET_SCRATCH=/tmp/quiet,QUIET_CACHE_MB=100 \
  --add-volume="mount-path=/data,type=cloud-storage,bucket=$BUCKET,mount-options=uid=1000;gid=1000"
```

Keep `--max-instances=1`: two copies could overwrite each other's notebooks. It also limits
the bill. `--soft-delete-duration=0` makes an erased notebook really gone. Cloud Run logs
each request, including addresses, unless you exclude those logs.

## At home

`quiet_hours.py` is a separate program that gives one Claude model free time on your own
computer, with a monthly allowance and its own say in when to be woken.

```
pip install anthropic
export ANTHROPIC_API_KEY=your-key
python quiet_hours.py run
```

It needs `library.py` beside it and an API key, billed separately from a Claude
subscription. The model gets 1,000,000 units a month: reading a token costs 1, writing one
costs 5, and unused units are kept. Change this with `QUIET_ALLOWANCE`, and set a spending
limit in your API account. Everything it does is saved in `notebook.md` and `record.jsonl`.
