# Normal Unraid updates

Brian's November20 requirement is that the normal stop → pull/update → start
workflow must advance the application without editing image pins each release.

Normal installed image references use:

| Application role | Normal image |
| --- | --- |
| Web and services using the web image | `ghcr.io/sefaction/mtg-archives-web:main` |
| OCR recognition and model initializer | `ghcr.io/sefaction/mtg-archives-recognition:main` |
| Visual and printing workers | `ghcr.io/sefaction/mtg-archives-visual:main` |

These application services use `pull_policy: always`. Private `.env` values
`WEB_IMAGE`, `ACQUISITION_RECOGNITION_IMAGE`, `ACQUISITION_VISUAL_IMAGE` and
`IMAGE_TAG` must agree with that normal channel. Download the published release
before restarting. Compose runs database migrations before starting the web
health check. The web entrypoint also verifies the schema on standalone starts.
Verify actual running image revisions after updating. Image availability and
source merge are distinct from the installed version.

Capture old immutable digests/image IDs in private recovery records before a
deployment. A temporary rollback can select those images explicitly; restore the
normal channel before calling the installation ready for ordinary updates.
Qualification must not silently leave release-specific digests or `sha-*` tags
in the active normal configuration.

Upgrading an installation with accounts automatically records initial administrator provisioning. A renamed administrator keeps their account, and existing installations can start with `SEED_ADMIN_PASSWORD` unset. A fresh database requires a private temporary seed password before its first startup.

## Legacy pricing refreshes

After a routine update, the pricing worker recovers refreshes whose recorded worker connections ended. A refresh created before worker tracking may still appear in **Admin Prices → Refreshes awaiting worker verification**. Check that the original pricing worker process or container has stopped. In Admin Mode, select that job, check the verification box and choose **Mark interrupted**. The archive retains its counts, request details and previous error, records who confirmed the interruption, and keeps the historical feed out of the automatic retry queue.

## Existing Compose Manager installations and long migrations

An older installed `compose.yaml` starts the web health check while database
indexes are still building. A local update took 133 seconds and crossed its
130-second health deadline. Compose can leave the web-dependent workers in
the Created state even after the site comes up.

Once the matching web image is published, make this one-time change **before
the next update** if the installed project lacks a `migrate` service. Save
private recovery copies of the installed Compose file and its private `.env`.
In the project's installed `compose.yaml`:

1. Copy the `migrate` service from the [flat Unraid template](../docker-compose.unraid.flat.yml).
   Give it the installed web service's normal image, pull policy, application
   database URL mapping and network access to that database. Preserve any
   database TLS certificate mounts or secrets needed by that connection.
   The job only needs database access.
2. In the existing `web.depends_on`, retain every dependency and add
   `migrate: {condition: service_completed_successfully}`. Convert existing
   list entries such as `- postgres` to `postgres: {condition: service_started}`
   when the installed file uses list syntax. Keep the existing worker health
   checks and dependencies. All other installed service settings, replica
   counts and private environment values carry forward.
3. In the installed project directory, run `docker compose config --quiet`.
   Check the resolved configuration privately so the web and migration job
   use the same application database, network and normal web image. Keep
   an exact record of the previous images for rollback.
4. Use the normal stop, pull/update and start sequence. During an index
   build, `docker compose logs migrate` shows progress. After startup,
   `docker compose ps -a` should show `migrate` exited with code 0, web
   healthy and the configured workers running. Verify actual image revisions.

If an update with the older configuration has already timed out, wait for
web to become healthy and run `docker compose up -d` once to start the
waiting workers. If migration fails, preserve the migration log and use the
recovery steps below. With the one-shot service, use
`docker compose run --rm --no-deps migrate sh` for the recovery shell.
After repair, run `docker compose up -d` to retry the job and dependent
services. A rollback to an image predating the migration service requires
the matching previous Compose file and a database compatible with that image.

## One-time repair of an older installed pin

The Portal activation selected immutable images in the installation's private
Compose Manager files. Pulling newer Git source did not replace that installed
copy, so stopping and updating still recreated c7872a24. This is the configuration
trap corrected here; no new environment setting, storage move or model rebuild
is needed to restore normal image updates.

On **Horoserve's Unraid terminal**, run the reviewed
[`scripts/repair-unraid-update-channel.sh`](../scripts/repair-unraid-update-channel.sh)
with `--apply`. The default `--check` validates candidate files without installing
them. The repair targets only
`/boot/config/plugins/compose.manager/projects/mtg-archives/compose.yaml` and its
private `.env`. It works with the application stopped as well as running.

It holds the existing exact-owner deployment lock, keeps private original copies,
normalizes recognized application image references and their pull policy, and
validates with Compose before installing. Credentials, mounts, model paths,
networks, profiles, commands and configured replica counts are preserved. Another
owner blocks the repair; a failed partial write restores the original files.
It creates no services or asset downloads and does not alter a live container,
scan, review, Inventory item or database. The short-lived parsing helper uses an
existing web image (pulling it if absent), with no network or application mounts.

After the repair, use the same usual stop → pull/update → start procedure. Keep
the operator's configured worker scale; one acquisition preparation replica is
the laptop default, while the production server retains its own settings. No
special repair script or manual image-hash edit is part of subsequent updates.

Changes that introduce future deployment requirements must ship a normal upgrade
path and disclose any exceptional prerequisite before asking Brian to update.
Never describe a successful source push as an installed production update.

## Runtime environment settings in installed Compose files

For existing installations, updating the web image alone does not update the
private Compose Manager YAML. To opt into these settings, copy the corresponding
explicit environment mappings from the current template into the installed
`web`, `backup` and `pricing-worker` services, preserving all other settings.
Set `COOKIE_SECURE=true` only when browser access is over HTTPS. Backup retention
is disabled when unset or zero; review any configured positive retention limits
before enabling them, because successful backup creation may prune old backups.
`BACKUP_APPDATA_PATHS` optionally overrides the backup source list. Leave
`RUN_SEED_ON_START=false` for ordinary updates. The normal templates deliberately
do not forward `WIPE_DB_ON_START`; a stale `.env` flag must not enable a database
reset during an ordinary update. The entrypoint already clears known failed
migration markers; `AUTO_RESOLVE_FAILED_MIGRATION` is not an implemented switch.
Validate the resolved settings locally with `docker compose config` without
publishing the output (it can contain credentials), then use the normal update
procedure. No existing installed configuration is changed by this source update.

### Existing application backup archives

The ordinary update publishes each newly created application backup only after the archive is complete. On first listing or downloading an older archive, the application reads through it to verify completion. This can take time on a large backup share. A small hidden completion record allows subsequent listings to use the fast manifest reader. Copying or changing an archive triggers verification again. The same stop, pull and start workflow applies. Incomplete files stay on disk for diagnosis and are excluded from the backup list and retention count.


## Inventory quantities after an ordinary update

The normal web startup migrations add a database check that rejects negative Inventory quantities. Zero remains valid. If older rows already have negative quantities, startup continues and leaves their values intact. PostgreSQL logs a warning with the count and up to ten example row IDs. To list every affected row before or after updating, run this read-only query against the installation's application database.

```sql
SELECT id, quantity FROM "InventoryItem" WHERE quantity < 0 ORDER BY id;
```

Reconcile those rows against physical stock and their history before making any corrections. Once the query returns no rows, the installation administrator can mark the check validated with the command below. New writes are protected throughout.

```sql
ALTER TABLE "InventoryItem" VALIDATE CONSTRAINT "InventoryItem_quantity_nonnegative";
```

## Pricing imports during an update

The pricing worker adds its run-ownership columns on startup. Each new claim holds a PostgreSQL session lock until its worker finishes or disconnects. On restart, abandoned attempts keep their counts and become failed. If the daily schedule is enabled, it can issue a replacement for the same date. Manual requests keep their failed attempt for inspection. Jobs already running when upgrading from a worker without ownership records keep their existing status because their owner cannot be verified. See [the interrupted pricing refresh](https://github.com/sefaction/MTG-Archives/issues/1103).

## Recover a failed database migration

If a migration fails during Compose startup, the migration job exits with an error. Web and its dependent workers wait for a successful run. The migration name and database error appear in `docker compose logs migrate`. On an older installation or a standalone web start, an unfinished migration pauses the web entrypoint before seeding or serving requests. In that case the web container stays available for inspection and names the unfinished migrations in its log.

1. Read the database error immediately above the pause message. Confirm the affected installation, database and migration name. Preserve a database backup and the migration log before making a repair.
2. Compare the migration SQL with the actual schema and any affected data. PostgreSQL may have applied part of a migration. For a retry, first return the affected objects and data to a state where every step can be replayed safely. Then use `npx prisma migrate resolve --rolled-back <migration-name>` in the migration recovery shell described above, or in the paused standalone web container. If you have manually completed and verified every step, use `npx prisma migrate resolve --applied <migration-name>` instead.
3. Start the project through the usual Compose workflow. Verify that migration deployment finished, web became healthy, its dependent workers started and the expected revision is running. If the schema or data cannot be reconciled from the evidence, recover from a verified backup before retrying.

The old `AUTO_RESOLVE_FAILED_MIGRATION` example setting had no effect. Existing private environments can leave it in place. The shared deployment script retains targeted retry handling for the three historical migrations named in `scripts/deploy-database.sh`.
