# MTG Inventory

Dockerized Next.js App Router application for tracking multi-user Magic: The Gathering inventories, CSV imports, Scryfall-backed card data, and direct user-to-user card trades.

[Card Acquisition Framework roadmap](docs/CARD_ACQUISITION_PLAN.md): implementation authorized; P1 pure foundation active on a dependent branch. Desktop/phone image intake comes first; scanner and optional acceleration follow their own gates. This documentation PR adds no runtime feature.

## Stack

- Next.js App Router + TypeScript
- PostgreSQL + Prisma
- Tailwind CSS
- Local username/password authentication with admin-created accounts
- Scryfall card search and printing metadata
- MTGJSON provider-specific card price snapshots and local price history
- Docker Compose / Portainer deployment support

## Fresh install

1. Copy `.env.example` to `.env`.
2. Set `SEED_ADMIN_PASSWORD` to a strong temporary password.
3. Review the persistent storage variables. The documented default base path is `/mnt/user/appdata/mtg-archive`; each subdirectory is configured with a complete path for Portainer/Unraid reliability.
4. Start the stack:

```bash
docker compose up -d --build
```

The web container runs migrations and provisions the first administrator on a fresh installation. Set a private temporary `SEED_ADMIN_PASSWORD` before the first start. The administrator changes it at first login.

A persistent provisioning record survives account renames and deletions. The upgrade automatically records an existing installation when it contains any user. Ordinary restarts and updates preserve accounts and work with the seed password unset. Use authenticated account controls to reset a password.

## Deployment modes

Local development uses `docker-compose.yml` plus `docker-compose.local.yml`.
The local layer builds from the current checkout and stores persistent test data
under `.local-data/`.

Production and Unraid/Portainer deployments can pull prebuilt GHCR images using
the compose overlays:

```bash
IMAGE_TAG=main docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.unraid.yml pull
IMAGE_TAG=main docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.unraid.yml up -d
```

Platform branches publish branch-specific image tags. For example, this refactor
branch can be tested with:

```bash
IMAGE_TAG=platform-pricing-worker-stack docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.unraid.yml pull
IMAGE_TAG=platform-pricing-worker-stack docker compose -f docker-compose.yml -f docker-compose.prod.yml -f docker-compose.unraid.yml up -d
```

See `docs/DEPLOYMENT.md` for the full deployment contract and future worker
service pattern.

## Environment variables

See `.env.example` for the full list. Important settings:

- `DATABASE_URL` should use the Compose service host `postgres` inside Docker.
- `PRICING_DATABASE_URL` should use the Compose service host `pricing-postgres`
  inside Docker. Pricing history, worker runs, logs, and future import jobs live
  outside the main app database.
- `REDIS_URL` should use `redis://redis:6379` inside Docker. Redis is reserved
  for future pricing queue/cache work and is not required for page rendering.
- `NOTIFICATION_WORKER_INTERVAL_MS` controls how often the lightweight
  notification worker checks for completed hourly wishlist windows and outbound
  delivery jobs, and defaults to 60 seconds. Digest grouping remains hourly
  regardless of this check interval.
- `NOTIFICATION_DELIVERY_BATCH_SIZE`, `NOTIFICATION_DELIVERY_LEASE_MS`, and the
  delivery retry settings control bounded, restart-safe outbound processing.
- The web container generates the webhook master encryption key on first
  startup at `$BACKUP_DIR/.system-secrets/notification-webhook.key`. The
  notification worker reads the same protected file through the existing
  `BACKUPS_DATA_PATH` mount, so no key variable is required.
- `NEXT_PUBLIC_APP_NAME` controls visible branding and defaults to `MTG Inventory`.
- `APP_DATA_PATH` documents the intended base host directory for persistent application data.
- `POSTGRES_DATA_PATH`, `PRICING_POSTGRES_DATA_PATH`, `REDIS_DATA_PATH`, `UPLOADS_DATA_PATH`, `IMPORTS_DATA_PATH`, `EXPORTS_DATA_PATH`, and `BACKUPS_DATA_PATH` must each point at host storage that survives container recreation.
- `BACKUP_DIR` is the in-container backup destination and defaults to `/app/backups`; Compose mounts `BACKUPS_DATA_PATH` there.
- `BACKUP_RETENTION_DAYS` and `BACKUP_RETENTION_COUNT` optionally prune old `mtg-archives-backup-*.tar.gz` files after successful backup creation.
- `COOKIE_SECURE=false` is appropriate for HTTP/LAN deployments; set it to `true` behind HTTPS.
- `RUN_SEED_ON_START=false` keeps startup free of demo data.
- `ADMIN_USERNAME` and `SEED_ADMIN_PASSWORD` control bootstrap admin creation. On the first update from a version with username or player-based admin access, existing administrators keep that access and receive the Admin account role. Afterward, changing the role in Admin takes effect for that account. At least one active administrator who has completed the required password change must remain.

The `notification-worker` uses the main application database to turn recorded
trade-wishlist activity into hourly local notification digests and to process
transport-neutral outbound delivery jobs. Claims use expiring leases, failures
retain attempt history, and retry delays are bounded. It is not a page-load
dependency; immediate trade notifications are stored transactionally with their
trade events. Queue health is visible at `/admin/notifications`.

Users manage Discord and generic signed JSON destinations at
`/settings/webhooks`. Discord destinations use an official Discord webhook URL
and receive mention-safe embeds; they do not need a separate signing secret.
Generic destinations receive a versioned minimal JSON payload with HMAC-SHA256
signature headers. Both types use an eight-second timeout, a 16 KiB response
cap, no redirects, and delivery-time DNS/IP checks. Public destinations require
HTTPS. Private/LAN destinations are available only for generic JSON, require
explicit admin-mode approval, and still cannot target loopback, link-local,
metadata, or multicast addresses.

The generated webhook master key is intentionally not included in downloadable
`mtg-archives-backup-*.tar.gz` archives. Preserve the hidden
`BACKUPS_DATA_PATH/.system-secrets` directory with the server's protected
appdata backup. A database restored without that key cannot decrypt previously
saved webhook destinations; those destinations must be recreated.

## Persistent data directories

All important application data is stored outside containers through host bind mounts. `.env.example` uses complete paths instead of `${APP_DATA_PATH}/...` nested expansion because Portainer and Unraid environment handling can vary.

| Variable             | Purpose                                                       | Mounted service/path                |
| -------------------- | ------------------------------------------------------------- | ----------------------------------- |
| `POSTGRES_DATA_PATH` | PostgreSQL database files                                     | `postgres:/var/lib/postgresql/data` |
| `UPLOADS_DATA_PATH`  | Raw uploaded files, including uploaded CSV files              | `web:$UPLOADS_DATA_PATH`            |
| `IMPORTS_DATA_PATH`  | Retained import-processing files, including CSV import copies | `web:$IMPORTS_DATA_PATH`            |
| `EXPORTS_DATA_PATH`  | Generated CSV export copies                                   | `web:$EXPORTS_DATA_PATH`            |
| `BACKUPS_DATA_PATH`  | Backup bundles and the protected generated webhook master key | `web` and notification worker       |

Docker will usually create missing bind-mount source directories, and the web entrypoint also runs `mkdir -p` for the application-managed directories. For the most predictable Portainer/Unraid deployment, create them before first startup:

```bash
mkdir -p /mnt/user/appdata/mtg-archive/{postgres,uploads,imports,exports,backups}
```

Permissions must allow the containers to write to their mounted directories. The PostgreSQL directory must be writable by the official Postgres container user (commonly UID/GID `999`), and the uploads/imports/exports/backups directories must be writable by the web container. The current web image runs as root, but if that changes later, update ownership accordingly. Containers can be recreated without losing database, uploaded, imported, exported, or future backup data as long as these host directories are preserved. Empty directories are valid on first startup.

## Backups and restore

Backups preserve live application data, not the Docker image. The primary backup artifact is a PostgreSQL custom-format dump created with `pg_dump -Fc`, bundled with a manifest and any configured persistent appdata directories.

Backup bundle format:

```text
mtg-archives-backup-YYYYMMDD-HHMMSS.tar.gz
  manifest.json
  database.dump
  appdata.tar.gz optional
  README-restore.txt
```

`manifest.json` includes the app name, creation time, backup version, database name/host/port/schema, git SHA when available, runtime diagnostics, and whether appdata was included. It does not include `.env`, `DATABASE_URL`, database passwords, or other secrets.

Create a backup from the app container:

```bash
docker compose run --rm web npm run backup:create
```

Or use the backup utility service. This service is intended to stay running so
Unraid/Portainer can reference it when a backup job needs to run:

```bash
docker compose --profile backup up -d backup
docker compose exec backup npm run backup:create
```

List backups:

```bash
docker compose run --rm web npm run backup:list
```

Restore is intentionally CLI-only. Stop or put the app in maintenance mode first, then run:

```bash
docker compose run --rm web npm run backup:restore -- /app/backups/application/mtg-archives-backup-YYYYMMDD-HHMMSS.tar.gz --force
```

Without `--force`, restore validates the archive, database compatibility, complete dump payload and configured appdata target plan, then prints a dry-run summary without replacing data. This requires a reachable target database and temporary disk space for the expanded SQL. With `--force`, the command requires typing `RESTORE`, replaces the configured schema and loads the dump in one fail-fast PostgreSQL transaction, then replaces included appdata directories. A SQL failure rolls back the schema replacement. Database and filesystem changes are not one transaction: disk/permission failures during the later appdata copy still require operator recovery.

The image pins PostgreSQL 16 client tools to match the supported database services. Backup creation rejects a different client/server major version. Older archives produced by a newer client need a separate compatibility assessment; do not assume a successful dump proves it can restore to an older server. Restore requires the target schema to match the manifest and uses current configured appdata paths, never paths supplied by the archive. Configure all included appdata roots before restoring. Use only trusted private archives; a database dump contains executable SQL.

See `docs/BACKUP_RESTORE_DRILL.md` for an opt-in isolated laptop recovery exercise and coverage boundaries.

New application archives are written to `BACKUP_DIR/application`, under the persistent host `BACKUPS_DATA_PATH` (on Unraid, `/mnt/user/appdata/mtg-archive/backups/application`). Existing archives at the root remain listed and downloadable; they are not moved or deleted. Restore still depends on each archive's PostgreSQL dump compatibility. Pricing source archives use the sibling `pricing` directory and per-operation recovery copies use `pricing-recovery`. The Unraid-wide `File Share/appdata backup` folder is a separate weekly copy of all appdata, not MTG Archives' working backup destination. Do not point `BACKUP_DIR` at a disposable container-only path in production.

The admin-only page at `/admin/backups` can create backups, upload a previously created `.tar.gz` backup archive, list recent backup manifests, download a listed backup, delete a listed backup, and restore from a listed backup. Browser restore is destructive and requires typing `RESTORE` plus the exact backup filename. Browser delete requires typing `DELETE` plus the exact backup filename and only removes that application archive from `BACKUP_DIR/application` or the legacy root. Downloads are served only through admin-mode-protected routes; no public download links are exposed.

For scheduled backups in cron, Portainer, or Unraid, keep the backup utility
container running and execute the backup command on your desired schedule:

```bash
docker compose exec backup npm run backup:create
```

## Local Codex + Docker + Playwright workflow

The local Docker app is expected at `http://127.0.0.1:13001`. After changing UI or server code, rebuild the local app when needed:

```bash
docker compose -f docker-compose.yml -f docker-compose.local.yml up -d --build
```

Run the full repeatable validation loop:

```bash
npm.cmd run verify
```

`verify` runs Prisma generation, TypeScript checks, source tests, production build, and Playwright UI smoke tests. UI tests use `playwright.config.ts` and retain traces, screenshots, and videos for failures under `test-results/playwright`; open the HTML report with:

```bash
npm.cmd run ui:report
```

Use headed mode when you need to watch the browser:

```bash
npm.cmd run ui:test:headed
```

Do not use `docker compose down -v`, delete Docker volumes, wipe/reset the database, or perform destructive restore testing unless the exact target has been explicitly approved.

## Current capabilities

- Admin-managed local users with roles and forced password-change workflow.
- Inventory browsing, filtering, sorting, page-size controls, infinite-scroll browsing mode, exact-printing and grouped-by-card views, location breakdowns, CSV export, and admin editing.
- Per-owner inventory locations such as boxes, binders, shelves, an automatic `Unassigned` default for migrated inventory, and bulk location move workflows.
- CSV inventory import preview, Scryfall matching, manual resolution, retry, and commit workflow.
- Scryfall-backed card metadata storage.
- MTGJSON `AllPricesToday` / `AllPrices` import support for provider, finish, price-type, currency, and observed-date price snapshots; inventory and deck value displays prefer local MTGJSON prices and fall back to Scryfall prices when no snapshot exists.
- Cache-first Scryfall lookup with durable local printing metadata and throttled live API access.
- One-for-one direct trade proposals with accept/decline/cancel, physical exchange confirmation, event history, snapshots, inventory transfer, and audit logs.

## Refactor status

MTG Archives is now focused on inventory, locations, imports, trades, and card metadata. Legacy compatibility tables are kept internally so existing deployments can migrate safely, but normal user workflows no longer expose legacy intake/source-group setup. See `docs/INVENTORY_REFACTOR.md` for the compatibility plan and `docs/INVENTORY_LOCATIONS.md` for the location/grouped-view design notes.

## Useful commands

```bash
npm run prisma:generate
npm run prisma:migrate
npm run prisma:bootstrap-admin
npm run build
npm run prices:map-mtgjson-cards
npm run prices:import:today
npm run prices:import:history
docker compose logs -f web
```

## Deployment notes

For Portainer/Unraid Git builds, keep `GIT_CONTEXT` pointed at this repository root and `DOCKERFILE_PATH=./Dockerfile`. For image-based deployments, prefer `docker-compose.prod.yml` with `IMAGE_TAG=main` or a branch-specific image tag. If a previous iterative development migration left a failed Prisma marker, the entrypoint still attempts safe `migrate resolve` no-ops before `migrate deploy`.

### Scryfall configuration

Scryfall live API calls are centralized server-side and are used only for cache misses, manual search, and explicit refresh/maintenance operations. Configure the shared client with:

```env
SCRYFALL_API_BASE_URL=https://api.scryfall.com
SCRYFALL_USER_AGENT=MTG-Archives/1.0
SCRYFALL_MIN_REQUEST_INTERVAL_MS=125
SCRYFALL_MAX_RETRIES=4
SCRYFALL_REQUEST_TIMEOUT_MS=15000
SCRYFALL_CACHE_ENABLED=true
SCRYFALL_CARD_REFRESH_DAYS=30
SCRYFALL_PRICE_REFRESH_HOURS=24
SCRYFALL_BULK_DATA_ENABLED=true
SCRYFALL_DATA_PATH=/mnt/user/appdata/mtg-archive/scryfall
SCRYFALL_CONTAINER_DATA_PATH=/app/data/scryfall
SCRYFALL_BULK_REFRESH_HOURS=24
```

`SCRYFALL_DATA_PATH` is bind-mounted into the container at `SCRYFALL_CONTAINER_DATA_PATH` for future bulk-catalog downloads. Normal inventory browsing uses card metadata already stored in PostgreSQL and does not call Scryfall.

### Import resolution jobs

Card identification runs as a durable database-backed resolution job. The user starts one job and the server crawls through unresolved import rows in safe chunks until no automatically resolvable rows remain. Tune the internal batching and polling with:

```env
IMPORT_RESOLVE_BATCH_SIZE=50
IMPORT_RESOLVE_MAX_BATCHES_PER_RUN=0
IMPORT_RESOLVE_POLL_INTERVAL_MS=1500
IMPORT_RESOLVE_STALE_JOB_TIMEOUT_MINUTES=15
```

`IMPORT_RESOLVE_MAX_BATCHES_PER_RUN=0` means a job continues through all eligible chunks. Set a nonzero value only when you intentionally want a safety stop after that many chunks.
