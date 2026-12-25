# Installing and updating

One server with Docker is enough for a hospital, or for a group of them, to start with. Everything needed is in `infra/compose`. The last section says when and how to use more servers.

## What you need

| | |
|---|---|
| Server | 4 cores, 16 GB memory, 200 GB SSD, Ubuntu 24.04, disk encryption on. A second disk, or a mounted folder on another machine, for backups |
| Two names | for example `hospital.example.org` (staff) and `console.example.org` (you), both pointing to the server |
| Ports | 80 and 443 from the internet, so that certificates can be made. In a hospital without that: `TLS_MODE=tls internal` |
| Accounts | an SMS service. Gupshup is built in; anything else, and WhatsApp, goes through a small web address of your own (`docs/OPERATIONS.md`). In India, SMS also needs your business, a 6-letter header and every template registered on an operator's DLT portal. That takes days or weeks: start first |
| A safe | for two keys, on paper, outside the building |

## First installation

```sh
git clone <this repository> /opt/hms && cd /opt/hms/infra/compose
sh setup.sh                     # makes .env with a new secret in every empty place
nano .env                       # ADMIN_HOST, OPERATOR_HOST, BACKUP_FOLDER, OPERATOR_EMAIL, OPERATOR_PHONE and the messages part
mkdir -p /srv/hms-backups && chown 1000:1000 /srv/hms-backups     # the BACKUP_FOLDER you chose
nano postgres/hms.conf          # memory: the file is for 16 GB
docker compose build
docker compose up -d
docker compose run --rm operator                                  # prints the first operator's password once
docker compose exec backup node /src/infra/backup/backup.mjs
docker compose exec backup node /src/infra/backup/rehearse.mjs    # a backup counts from here on
```

Copy `DOCUMENTS_KEY` and `BACKUP_KEY` from `.env` to the safe now. Without them neither the patients' files nor the backups can ever be opened, by anyone.

Then sign in at `https://<OPERATOR_HOST>`, set up two-step sign-in, open **System** and see that a worker is working and all three backup boxes are green. After that onboard the hospital.

**SMS through Gupshup.** `pnpm --filter @hms/notifications templates` prints every text to register, with its variables tagged the way TRAI asks. Put the approved numbers into `infra/compose/config/dlt-templates.json`, set `MESSAGING_PROVIDER=gupshup`, `SMS_DLT_TEMPLATES=yes` and the `GUPSHUP_` and `SMS_` lines. In Gupshup's console give `https://<ADMIN_HOST>/api/webhooks/messages/gupshup?key=<MESSAGE_REPORTS_TOKEN>` as the address for delivery reports. Messages without an approved template are not sent and say so.

**WhatsApp.** Optional, on top of SMS. In Meta's dashboard make a WhatsApp Business app and number, and create the texts that `pnpm --filter @hms/notifications templates` prints under "WhatsApp", with the same names. Set the five `WHATSAPP_` lines and give Meta `https://<ADMIN_HOST>/api/webhooks/messages/whatsapp` with your `WHATSAPP_VERIFY_TOKEN`, subscribed to "messages". Each hospital then chooses what goes by WhatsApp. Sign-in codes stay on SMS and email.

**Video.** Off until you have a Jitsi server of your own. Name it in `TELE_ORIGIN`, with `TELE_JWT_APP_ID` and `TELE_JWT_SECRET` so that only invited people get in; the page's security rules follow it. The public Jitsi service is used on developers' computers only.

**Watching.** `docker compose --profile monitoring up -d` adds Prometheus and Grafana, reachable only from the server itself (`ssh -L 3000:localhost:3000 server`). Add an Alertmanager in `infra/monitoring/prometheus.yml` so that alerts reach a phone.

## A new version

```sh
cd /opt/hms && docker compose -f infra/compose/docker-compose.yml exec backup node /src/infra/backup/backup.mjs
git pull && cd infra/compose
HMS_VERSION=$(git rev-parse --short HEAD); sed -i "s/^HMS_VERSION=.*/HMS_VERSION=$HMS_VERSION/" .env
docker compose build && docker compose run --rm migrate && docker compose up -d     # if changing the database fails, the old version goes on running
```

`/ready` answers 503 while the database is older than the program, so the proxy sends nobody to a server that is not ready. Two API servers are started; `docker compose up -d` replaces both within seconds. To replace them one by one, `docker restart` each after the images are built, waiting for `healthy` between them.

**Going back.** Set `HMS_VERSION` to the earlier one and `docker compose up -d --no-deps api worker web-admin web-platform`. Database changes are never undone; they are written so that the version before still works. If one did not, restore the backup made above (`docs/OPERATIONS.md`).

## Without Docker

```sh
pnpm install --frozen-lockfile && pnpm db:generate && pnpm build
pnpm db:migrate:deploy
node scripts/server-files.mjs api /srv/hms-api        # then: cd /srv/hms-api && node dist/server.js
node scripts/server-files.mjs worker /srv/hms-worker  # then: cd /srv/hms-worker && node dist/worker.js
```

Run both under systemd as a user of their own, with the settings from `apps/api/.env.example` and `apps/worker/.env.example`. Serve `apps/web-admin/dist` and `apps/web-platform/dist` with the headers in `infra/nginx/site.conf.template`, and send `/api/` to the API with that part of the path taken off.

## The gateway for laboratory analysers

Only with the optional module. A computer in the laboratory that is always on, with Node.js 22 or later, on the same network as the analysers.

1. `pnpm --filter @hms/lab-gateway build`, and copy `apps/lab-gateway/dist` and `apps/lab-gateway/gateway.example.json` to that computer.
2. In Swasthya: Laboratory, Analysers, **Add an analyser**. Put its key, the address of Swasthya with `/api`, and the port into the settings. `listen` waits for the machine to call; `connect` calls the machine. A machine with a serial cable needs a serial-to-network converter (an RS-232 device server in raw TCP mode); the gateway does not open a serial port itself.
3. `node gateway.js gateway.json`, started with the computer by its service manager, under an account of its own.

The settings hold keys and the folder `messages` holds patients' results until they are sent: let only that account read them, and encrypt the disk. Messages wait there while Swasthya cannot be reached, and are sent in order afterwards. Those the server could not read lie in `refused` for 14 days. The log says that a message came and went, never what was in it. Open the ports to the analysers only: neither MLLP nor ASTM knows a password.

## More than one server

Everything the API remembers is in PostgreSQL, so any number of API servers and workers can run at the same time.

1. Move patients' files to a bucket: set the `S3_` lines, run `documents copy s3`, then set `DOCUMENTS_STORE=s3` everywhere.
2. Give every API server the same `JWT_SECRET` and `DOCUMENTS_KEY`, and `TRUST_PROXY` the number of proxies in front.
3. Count connections: the sum of `DB_POOL_MAX` over all API servers and workers must stay below PostgreSQL's `max_connections`, less 20. Behind PgBouncer in transaction mode set `DATABASE_DIRECT_URL` to the direct address, for the notices that keep the servers in step, and have PgBouncer accept the start-up settings the app sends (`ignore_startup_parameters = options,statement_timeout,lock_timeout,idle_in_transaction_session_timeout`). A pooler drops them, so give the database the zone as well: `ALTER DATABASE swasthya_hms SET timezone TO 'UTC';`.
4. `REDIS_URL` is optional. It takes the counting of requests off PostgreSQL.

There are no Kubernetes or Terraform files, because none could be tested. The images need nothing special: they run read-only, as user 1000, and have `/health` and `/ready`.
