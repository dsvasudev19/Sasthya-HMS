#!/bin/sh
# What the ops image can do. "migrate" is the default.
set -eu
cd /src/packages/db
case "${1:-migrate}" in
  migrate) exec node node_modules/prisma/build/index.js migrate deploy ;;
  status) exec node node_modules/prisma/build/index.js migrate status ;;
  check) node node_modules/tsx/dist/cli.mjs scripts/check-db-policy.ts && exec node node_modules/tsx/dist/cli.mjs scripts/check-schema-drift.ts ;;
  operator) exec node node_modules/tsx/dist/cli.mjs scripts/seed.ts ;;
  backup) exec node /src/infra/backup/backup.mjs ;;
  backups) exec node /src/infra/backup/schedule.mjs ;;
  restore) shift; exec node /src/infra/backup/restore.mjs "$@" ;;
  rehearse) shift; exec node /src/infra/backup/rehearse.mjs "$@" ;;
  *) echo "migrate | status | check | operator | backup | backups | restore FILE NAME | rehearse" >&2; exit 2 ;;
esac
