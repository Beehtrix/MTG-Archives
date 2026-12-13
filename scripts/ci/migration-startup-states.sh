#!/usr/bin/env bash
# Exercise startup against two independent database states on a disposable Actions runner.
set -euo pipefail
[[ ${GITHUB_ACTIONS:-} == true && ${RUNNER_ENVIRONMENT:-} == github-hosted ]]
db=postgresql://ci:ci@127.0.0.1:5432/startup_fixture
export DATABASE_URL="$db?schema=public"
export BACKUPS_DATA_PATH
BACKUPS_DATA_PATH=$(mktemp -d)
export RUN_SEED_ON_START=false WIPE_DB_ON_START=false PORT=3411
export SEED_ADMIN_PASSWORD
SEED_ADMIN_PASSWORD=$(openssl rand -hex 24)
log="$BACKUPS_DATA_PATH/entrypoint.log"
pid=
stop_service() {
  if [[ -n $pid ]]; then
    kill -TERM -- "-$pid" 2>/dev/null || true
    wait "$pid" || true
    pid=
  fi
}
trap stop_service EXIT

# Both fixture states are constructed before the first startup. Only the
# interrupted schema has an unfinished record. The public schema stays healthy.
npx prisma migrate deploy
psql "$db" -X -v ON_ERROR_STOP=1 <<'SQL'
CREATE SCHEMA interrupted;
CREATE TABLE interrupted._prisma_migrations (LIKE public._prisma_migrations INCLUDING ALL);
INSERT INTO interrupted._prisma_migrations (id, checksum, migration_name)
VALUES ('00000000-0000-4000-8000-000000000001', repeat('0',64), 'fixture_interrupted');
SQL

# The Compose migration service must exit so its dependents can either start
# or report a failed dependency. The legacy web entrypoint below stays
# available for inspection when it sees the same unfinished migration.
if DATABASE_URL="$db?schema=interrupted" sh scripts/deploy-database.sh --compose >"$log" 2>&1; then
  echo 'The migration job unexpectedly accepted an unfinished migration.' >&2
  exit 1
fi
grep -q 'P3009' "$log"
grep -q 'fixture_interrupted' "$log"
sh scripts/deploy-database.sh --compose

DATABASE_URL="$db?schema=interrupted" setsid sh docker-entrypoint.sh >"$log" 2>&1 &
pid=$!
for ((i=0; i<90; i++)); do
  grep -q 'then restart the web service' "$log" && break
  kill -0 "$pid" || { cat "$log"; exit 1; }
  sleep 1
done
grep -q 'P3009' "$log"
grep -q 'Failed database migration: "fixture_interrupted"' "$log"
grep -q 'Web startup is paused' "$log"
grep -q 'docs/UNRAID_UPDATES.md' "$log"
if grep -Eq 'Skipping seed|Seeding\.\.\.|Ensuring admin login|Starting web server' "$log"; then exit 1; fi
# Signal the entrypoint itself, just as the container runtime does.
kill -TERM "$pid"
wait "$pid"
pid=
echo 'Verified interrupted migration holds startup, names the migration and stops cleanly.'

setsid sh docker-entrypoint.sh >"$log" 2>&1 &
pid=$!
status=
for ((i=0; i<90; i++)); do
  status=$(curl --max-time 3 -s -o /dev/null -w '%{http_code}' http://127.0.0.1:3411/login || true)
  [[ $status == 200 ]] && break
  kill -0 "$pid" || { cat "$log"; exit 1; }
  sleep 1
done
[[ $status == 200 ]]
grep -q 'Starting web server' "$log"
echo 'Verified ordinary startup serves the login page against healthy migration history.'
