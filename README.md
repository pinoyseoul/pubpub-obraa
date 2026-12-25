# pubpub-obraa

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.25638357.svg)](https://doi.org/10.5281/zenodo.25638357)

[![License: Apache-2.0](https://img.shields.io/badge/License-Apache_2.0-blue.svg)](LICENSE)
[![Node](https://img.shields.io/badge/Node-24-green.svg)](Dockerfile)

A plugin for self-hosted **MIT PubPub** that connects published articles and collections to [OBRAA](https://obraa.org) for automatic **Internet Archive preservation**, **AI scraper consent**, **file authenticity**, and **global discovery**.

It works alongside any persistent identifier your PubPub already uses, including Crossref DOIs, DataCite DOIs, ARKs via [`pubpub-ark`](https://github.com/pinoyseoul/pubpub-ark), and Handles.

## Why Use This Sidecar

PubPub handles collaborative writing, releases, and web publishing well. Once an article is published, however, journal editors and university presses still face four ongoing gaps:

1. **Internet Archive Preservation**: Every published article page is automatically preserved in the Internet Archive through SPN2 and IAS3. Your journal's scholarly record survives even if a server moves, changes domains, or loses hosting.
2. **AI Scraper Consent**: Each article resolver page serves machine-readable opt-out and consent signals so AI crawlers know whether your authors' work may be used for training. Supported standards include `TDM-Reservation`, `TDM-Policy`, IETF `Content-Usage`, `Content-Signal`, and `X-Robots-Tag: noai, noimageai`.
3. **File Authenticity**: The sidecar computes the exact `SHA-256` fingerprint of each published PDF locally so anyone can verify a downloaded copy has not been altered. Your PDFs stay on your own server and are never uploaded to OBRAA.
4. **Global Discovery**: Your published metadata is syndicated to academic search engines, library harvesters, and your institution's catalog page on `obraa.org` via OAI-PMH and IndexNow, without modifying PubPub core code or switching PID providers.

OBRAA is a metadata and resolver service, not a file host. This sidecar sends only a small JSON metadata payload under 3 KB when a release is published or updated.

## Architecture

`pubpub-obraa` runs quietly alongside your existing PubPub container with **read-only PostgreSQL access**. It does not sit in PubPub's web traffic path and never writes to PubPub's database.

```mermaid
flowchart LR
    PUB["Existing Stock PubPub<br/>(DOI, ARK, or Handle)"]
    DB["PubPub PostgreSQL<br/>(Read-Only SELECT)"]
    PDF["PubPub Asset Storage<br/>(S3 / MinIO / SeaweedFS)"]
    SIDECAR["pubpub-obraa Sidecar<br/>1. Poll Released Works<br/>2. Hash PDF Locally (SHA-256)<br/>3. Sync & Tombstone<br/>4. State (/data/state.json)"]
    API["dx.obraa.org<br/>POST /api/link/upsert<br/>POST /api/link/tombstone"]
    IA["Internet Archive<br/>Automatic Page Preservation"]
    RES["dx.obraa.org Resolver<br/>AI Scraper Consent + ?info"]
    IDX["obraa.org Portal<br/>Global Discovery"]

    PUB --> DB
    DB -->|"Read-only SELECT"| SIDECAR
    PDF -.->|"Stream PDF locally<br/>(never uploaded)"| SIDECAR
    SIDECAR -->|"Metadata JSON (< 3 KB)"| API
    API --> IA
    API --> RES
    API --> IDX
```

If `dx.obraa.org` is down or rate-limits requests (`429` / `5xx`), the sidecar logs a warning with a masked token (`ob_partner_***xxxx`) and retries automatically on the next poll without affecting your PubPub site.

## What Is Sent and What Stays Local

| Sent to `dx.obraa.org` | Stays on Your PubPub Server |
| :--- | :--- |
| Work PID (`10.xxxx/...`, `ark:...`, `hdl:...`) | All PDFs, DOCX, JATS, and uploaded media files |
| Public landing page URL (`/pub/<slug>` or `/<collection-slug>`) | Unpublished drafts and private collections |
| Title, authors, primary author ORCID (if present), plain-text description | User accounts, sessions, and API keys |
| Release date, release count (`version`), license, community and publisher name | PubPub database credentials |
| AI scraper consent policy (`tdm_reservation`, `ai_disclosure`) | ProseMirror document JSON |
| Exact PDF SHA-256 fingerprint (computed locally from latest PDF export; omitted if none exists) | Raw PDF file contents |

## Setup

### 1. Get a Partner Token

Sign in to [obraa.org/organization](https://obraa.org/organization) and create an institutional Partner Bearer token (`ob_partner_...`).

### 2. Create a Read-Only PostgreSQL User (Recommended)

```sql
CREATE ROLE pubpub_obraa_ro WITH LOGIN PASSWORD 'change_me';
GRANT CONNECT ON DATABASE pubpub TO pubpub_obraa_ro;
GRANT USAGE ON SCHEMA public TO pubpub_obraa_ro;
GRANT SELECT ON "Pubs", "Releases", "Exports", "PubAttributions", "Users",
                "Collections", "CollectionPubs", "CollectionAttributions",
                "Communities", "FacetBindings", "Licenses"
  TO pubpub_obraa_ro;
```

### 3. Add `pubpub-obraa` to Docker Compose

Copy `.env.example` to `.env`, set `DATABASE_URL`, `OBRAA_API_TOKEN`, and `BASE_DOMAIN`, and start the container using [`docker-compose.example.yml`](docker-compose.example.yml).

### 4. Environment Variables

| Environment Variable | Required | Default | Description |
| :--- | :---: | :--- | :--- |
| `DATABASE_URL` | Yes | — | Read-only PubPub PostgreSQL connection string |
| `OBRAA_API_TOKEN` | Yes | — | Partner Bearer token (`ob_partner_...`) |
| `BASE_DOMAIN` | Yes | — | Base domain of your PubPub instance (e.g. `press.example.edu`) |
| `OBRAA_API_URL` | No | `https://dx.obraa.org` | OBRAA Resolver API base URL |
| `OBRAA_TDM_RESERVATION` | No | `true` | `true` opts out of AI scraping/TDM; `false` allows TDM |
| `OBRAA_AI_DISCLOSURE` | No | `none` | `none`, `editorial_assist`, `computational_tool`, `synthetic` |
| `OBRAA_TIMEOUT_MS` | No | `6000` | HTTP timeout in milliseconds (`1000` to `30000`) |
| `OBRAA_POLL_INTERVAL_SECONDS` | No | `60` | Background polling interval in seconds |
| `OBRAA_STATE_FILE` | No | `/data/state.json` | Persistent state file path for change tracking and tombstones |
| `PUBLIC_S3_BASE_URL` | No | `""` | Optional public asset URL prefix to rewrite to `INTERNAL_S3_BASE_URL` |
| `INTERNAL_S3_BASE_URL` | No | `""` | Optional internal S3/MinIO URL for local PDF hashing |
| `HEALTH_PORT` | No | `8081` | Port for `GET /healthz` |

## Admin CLI

```bash
# 1. Verify read-only DB connection and Partner API token (/api/partner/whoami)
docker exec pubpub-obraa node dist/src/cli.js --check

# 2. Backfill existing published Pubs and public Collections
docker exec pubpub-obraa node dist/src/cli.js --backfill --dry-run
docker exec pubpub-obraa node dist/src/cli.js --backfill --delay-ms 600 --limit 100

# 3. Reconcile withdrawn or unpublished works
docker exec pubpub-obraa node dist/src/cli.js --reconcile-tombstones --dry-run

# 4. Manually tombstone a single withdrawn PID
docker exec pubpub-obraa node dist/src/cli.js \
  --tombstone 10.1234/example \
  --reason "Withdrawn by journal editor."
```

## Notes

- Landing URLs on `localhost`, `.local`, `.internal`, or private IPs (`10.x`, `192.168.x`, `172.16-31.x`) are skipped automatically.
- `perma:` links are skipped because OBRAA resolves DOIs, ARKs, and Handles.
- If you pair `pubpub-ark` with OBRAA's institutional NAAN (`35919`), set `ARK_PUB_SHOULDER=p1` and `ARK_COLLECTION_SHOULDER=p1` (matching OBRAA's canonical shoulders) so partner shoulder validation succeeds.
- PDFs are only downloaded when a Pub's PDF export changes (or if a previous download failed and needs retry), so steady-state polls perform zero PDF downloads.
- Initial `sha256` fingerprints cannot be overwritten once sealed in OBRAA. If a later release (v2+) produces a different PDF hash, `pubpub-obraa` automatically retries without `sha256` on `409 IMMUTABLE_INITIAL_FINGERPRINT` so metadata updates still succeed.
- Because OBRAA tombstones are permanent (`HTTP 410`), automatic background tombstoning never fires on a `0`-row query and requires a PID to be absent for **2 consecutive polls** plus a direct `SELECT` verification by ID before calling `/api/link/tombstone`.

## License

Apache License, Version 2.0. See [LICENSE](LICENSE).
