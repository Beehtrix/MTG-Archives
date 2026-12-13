#!/bin/sh
set -eu

if [ "${1:-}" = "--compose" ]; then
  node scripts/wait-for-migration-db.mjs
fi

prisma=./node_modules/.bin/prisma
# Retry only the three historically supported failed migration markers.
for marker in 20260522120000_admin_setup 20260524140000_card_json_column_type_compat 20260602150000_trades_system; do
  "$prisma" migrate resolve --rolled-back "$marker" >/dev/null 2>&1 || true
done
"$prisma" migrate deploy
