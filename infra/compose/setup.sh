#!/bin/sh
# Makes .env with a new secret in every empty place, and the files compose expects. Run again it changes nothing that is filled in.
set -eu
cd "$(dirname "$0")"
umask 077
[ -f .env ] || cp .env.example .env
for name in POSTGRES_PASSWORD MIGRATOR_DB_PASSWORD APP_DB_PASSWORD BACKUP_DB_PASSWORD JWT_SECRET METRICS_TOKEN DOCUMENTS_KEY BACKUP_KEY MESSAGE_REPORTS_TOKEN GRAFANA_PASSWORD; do
  if grep -q "^$name=\$" .env; then sed -i "s/^$name=\$/$name=$(openssl rand -hex 32)/" .env; echo "made $name"; fi
done
mkdir -p secrets config
# Prometheus runs as another user, so this one file can be read by all on this server.
sed -n 's/^METRICS_TOKEN=//p' .env | tr -d '\n' > secrets/metrics-token && chmod 755 secrets && chmod 644 secrets/metrics-token
echo "Next: fill in ADMIN_HOST, OPERATOR_HOST, BACKUP_FOLDER and the messages part of .env, and put DOCUMENTS_KEY and BACKUP_KEY in a safe."
