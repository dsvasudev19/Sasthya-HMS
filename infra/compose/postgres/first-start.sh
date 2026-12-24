#!/bin/bash
# Runs once, when the data folder is empty: the three roles and the empty database.
set -euo pipefail
psql -U postgres -d postgres -v ON_ERROR_STOP=1 -v migrator_pw="$MIGRATOR_PW" -v app_pw="$APP_PW" -v backup_pw="$BACKUP_PW" -f /bootstrap/bootstrap.sql
