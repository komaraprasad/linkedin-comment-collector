# CommentMiner

CommentMiner turns the comments on a LinkedIn post into a lead list. Paste a post link (or upload a file of links), and it collects the commenters, pulls out any emails and phone numbers they wrote, works out their company website and LinkedIn page, and lets you filter, review and export the result as CSV or Excel.

Comments are fetched through the [Apify](https://apify.com) actor `harvestapi/linkedin-post-comments`, which bills **$0.002 per comment**. The app is built to never pay twice for the same data.

## Features

- **Single or batch fetch**: one link, or up to 25 links at once (paste or upload `.txt`, `.csv`, `.xlsx`, `.xls`, `.docx`, `.pdf`). Full links and `lnkd.in` short links are both accepted.
- **Live results**: comments appear on screen while the fetch is still running; 100 comments typically arrive in about 45 seconds.
- **Credit protection**:
  - Fetching a post again with the same or smaller limit is served from the database at no cost.
  - A post whose comments were all collected is never paid for again.
  - Before any fetch that would pay again for comments already saved, the app shows the cost and asks for confirmation (`/api/estimate`).
  - Every Apify run has a hard cost cap; if it is hit, the comments already paid for are kept.
- **Contact extraction**: every email and phone number written in a comment, including obfuscated forms such as `john [at] acme [dot] com`, with guards against false positives (dates, order numbers, IDs).
- **Company detection**: company website and LinkedIn page from a corporate email domain, the commenter's headline or a site mentioned in the comment. Values are verified (DNS / LinkedIn page) and never guessed from personal email addresses. A fast pass runs during the fetch; a thorough pass fills in the rest in the background.
- **Review tools**: search, "contacts only", hide replies, group by person (merges a person's comments, emails and phones), lead detail drawer, copy all emails.
- **History**: every fetch is listed, including repeats of the same post, with its cost and status.
- **CSV / Excel export**: per post or combined across posts, with the same filters as the screen, one row per comment or one per person. Cells are protected against spreadsheet formula injection.

## Architecture

```
Browser (React 19 + Vite)  ──►  FastAPI (api_server.py)  ──►  Apify actor
                                     │
                                     ├── collector_service.py   fetch, reuse decision, save, background enrichment
                                     ├── apify_scraper.py       Apify run (streaming), cost cap, result normalisation
                                     ├── company_enrichment.py  company website / LinkedIn resolution
                                     ├── contact_extraction.py  email and phone parsing
                                     └── db_manager.py          SQLite (local) / PostgreSQL (production)
```

Fetches run as background jobs: the browser starts one with `POST /api/extract/async` and polls `GET /api/jobs/{id}`, reloading the comments as they are saved.

### Data model

| Table | Purpose |
|---|---|
| `posts` | One row per LinkedIn post (`canonical_url` is unique) |
| `comments` | Comments and replies; `UNIQUE(post_id, source_comment_id)` prevents duplicates |
| `collection_runs` | One row per fetch: status, counts, cost estimate, whether it was served from saved data |

### API

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/health` | Health check (always open) |
| POST | `/api/estimate` | Cost preview for a fetch |
| POST | `/api/extract/async` | Start a fetch job |
| GET | `/api/jobs/{job_id}` | Job progress |
| POST | `/api/extract` | Fetch and wait for the result |
| POST | `/api/extract-batch` | Start fetches for up to 25 links |
| POST | `/api/parse-links` | Read links from an uploaded file |
| GET | `/api/posts`, `/api/posts/{id}`, `/api/posts/combined` | Saved posts and comments |
| GET | `/api/runs` | Fetch history |
| GET | `/api/export/{post_id}` | CSV or Excel export (`all` for every post) |
| DELETE | `/api/posts/{id}`, `/api/posts` | Delete one post / all data (needs `X-Admin-Token` when `ADMIN_API_TOKEN` is set) |

## Project layout

```
├── backend/                       Python API
│   ├── api_server.py              FastAPI app: routes, background jobs, export, sign-in
│   ├── collector_service.py       Fetch pipeline and persistence
│   ├── apify_scraper.py           Apify client wrapper
│   ├── company_enrichment.py      Company website / LinkedIn detection
│   ├── contact_extraction.py      Email and phone parsing
│   ├── db_manager.py              Database connection and schema
│   ├── requirements.txt           Runtime dependencies
│   ├── requirements-dev.txt       Test and lint tools
│   ├── pyproject.toml             pytest and ruff settings
│   └── tests/                     Unit and integration tests (no Apify credit used)
├── frontend/                      React dashboard (src/App.jsx, src/index.css)
├── deploy/
│   ├── Dockerfile                 Builds the dashboard and the API into one image
│   ├── docker-compose.prod.yml    Production: app + PostgreSQL on one host
│   └── scripts/                   Database backup/restore, in-place deploy
└── .env.example                   All settings, with defaults
```

## Running locally

Requirements: Python 3.11+, Node.js 20+.

```bash
cp .env.example .env              # set APIFY_API_TOKEN
cd backend
pip install -r requirements-dev.txt
uvicorn api_server:app --port 8000

# in a second terminal, from the project root
cd frontend
npm ci
npm run dev                       # http://localhost:3000 (proxies /api to port 8000)
```

Without `DATABASE_URL`, data is stored in a local SQLite file (`backend/comments.db`).

## Tests

```bash
cd backend
python -m pytest
```

The tests mock Apify, so they use no credit. `test_production.py::test_04` reads a public LinkedIn page and needs internet access.

## Production deployment

The production stack is `deploy/docker-compose.prod.yml`: the app container (port 80 → 8000) and a PostgreSQL 16 container whose data lives in the `pgdata` volume. Both containers use `restart: always`, so they come back by themselves after the server restarts. Run from the project root:

```bash
cp .env.example .env               # set APIFY_API_TOKEN and POSTGRES_PASSWORD
docker compose --env-file .env -f deploy/docker-compose.prod.yml up -d --build
```

Database backups: `sh deploy/scripts/backup_db.sh` (keeps the newest 14 dumps in `backups/`), restore with `sh deploy/scripts/restore_db.sh <file>`.

`deploy/scripts/deploy_from_source.sh` and `deploy_bundle.sh` update a running server in place from a source bundle (backup, copy, health check, automatic rollback) for hosts where the image cannot be rebuilt from git.

## Configuration

All settings are environment variables; see [.env.example](.env.example) for the full list with defaults. The important ones:

| Variable | Purpose |
|---|---|
| `APIFY_API_TOKEN` | Apify account used for all fetches (never sent to the browser) |
| `APIFY_PRICE_PER_COMMENT_USD` | Price on your Apify plan, used for previews and the cost cap |
| `POSTGRES_PASSWORD` / `DATABASE_URL` | Database |
| `APP_USERNAME`, `APP_PASSWORD` | Optional sign-in for the whole app |
| `ADMIN_API_TOKEN` | Optional protection for delete endpoints |
