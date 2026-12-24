# Running it

For the person who is called when something is wrong. Commands are for the Docker installation (`docs/DEPLOYMENT.md`), run in `infra/compose`.

## Every day, week and month

| When | What |
|---|---|
| Daily, 1 minute | Operator console, **System**: the badge says Healthy, the backups are from last night |
| Monday | "Last tested restore" is from Sunday |
| Monthly | Copy the newest backup to a drive that is then unplugged. Install system updates. Read `node scripts/audit.mjs` |
| Twice a year | Restore on another machine with only what is in the safe and the off-site copy, by someone who did not install the system |

## Where to look

- **Operator console, System**: workers, background work, messages, backups, and buttons to try failed work again.
- **Operator console, System logs**: errors, by hospital and request. Users see a request id with an error; search for it.
- **`docker compose logs api`** (or `worker`, `backup`, `postgres`): one JSON line for each request, with request id, hospital, route, status and time. Names, phone numbers, search words, codes and signed links are taken out before a line is written.
- **`/health`**: the process is alive. **`/ready`**: database, database version and file storage are usable. **`/metrics`**: numbers for Prometheus, on an inside port only.

## Alerts

`infra/monitoring/alerts.yml` has the exact conditions. "Page" means now, at any hour.

| Alert | First steps |
|---|---|
| ApiDown (page) | `docker compose ps`. Restarting again and again: the first lines of `docker compose logs api` name a wrong setting. Disk full: `df -h` |
| ApiServerLost | The others carry on. `docker compose up -d api` |
| DatabaseDown (page) | `docker compose ps postgres`, `df -h`, `docker compose logs --tail 100 postgres`. Never delete anything in its folder |
| ManyErrors (page) | System logs: one route or all of them? Right after an update: go back to the version before |
| SlowScreens | Grafana, "Slowest screens". Then `docker compose logs postgres` for "duration": statements over 2 seconds are there |
| DatabaseConnectionsUsedUp | Usually follows slowness. Else raise `API_DB_POOL_MAX`, within `max_connections` |
| LogsLost | The database could not take log lines for a while. Look for what else happened then |
| NoWorker (page) | `docker compose up -d worker`, then its logs |
| CriticalResultEscalationStopped (page) | **Telephone the laboratories first**: critical results must be passed on by phone until this is fixed. Then System: the reason stands beside "Critical lab results" |
| MessagesStuck, ManyMessagesFailed | System shows the reason. Usually the SMS account: balance, password, header or template. After fixing it: "Send again" |
| BackgroundWorkFailing, BackgroundWorkLate | System shows for which hospital and why. Late without failures: a second worker, or more `WORKER_CONCURRENCY` |
| BackupLate, NoBackup (page) | `docker compose logs backup`, space in `BACKUP_FOLDER`. Then `docker compose exec backup node /src/infra/backup/backup.mjs` |
| RestoreNotTested | `docker compose exec backup node /src/infra/backup/rehearse.mjs` |

## Backups

Every night at `BACKUP_AT`: the whole database and new patients' files, encrypted. Kept: 14 days, then one a week for 8 weeks, then one a month for 12 months. Every Sunday the newest one is restored into a scratch database, checked like a release, and every table's rows and every hospital's money and stock are compared with what they were.

**What you can lose, and how long it takes**

| | Nightly backup only | With point-in-time recovery |
|---|---|---|
| Work lost when the server dies | up to 24 hours | a minute or two |
| Patients' files lost | up to 24 hours (none when they are in a bucket with versioning) | the same |
| Time to be back | getting a server ready, then the restore | the same |

Measured on a 4-core machine shared with other work, database of 2.0 GB (100,000 patients, 500,000 bills): backup 21 to 26 s, 192 MB; restore 37 s, or 19 s with `--jobs 4`; the whole test 40 s. A real incident takes longer because of people and hardware: plan for **2 to 4 hours**, and measure your own.

**The nightly backup alone is not enough for a hospital that has no paper copy of the day.** Switch on point-in-time recovery before going live.

**Off site.** A backup in the same building burns with it. Set `BACKUP_COPY_COMMAND`, or copy `BACKUP_FOLDER` from the host every morning, to another place, with an account that can add but not delete.

### Point-in-time recovery

`infra/backup/pgbackrest.conf.example` has the settings and commands for pgBackRest with a bucket. It was tried on a small database: every row deleted by mistake, then brought back to the second before. The official PostgreSQL image does not contain pgBackRest: use PostgreSQL installed on the server, or an image with both. Alerts look only at the nightly backup, so add `pgbackrest info` to your own monitoring.

## Restoring

The programs never write into a database that exists, so none of this can make things worse.

```sh
docker compose stop api worker                      # nobody saves while you decide
docker compose exec backup node /src/infra/backup/backup.mjs     # if the database still answers: keep what is there
docker compose exec backup node /src/infra/backup/restore.mjs latest swasthya_hms_restored
```

`--jobs 4` makes it about twice as fast, and needs free memory for the whole backup file while it runs.

A certain night: give the path `/backups/database/hms-….dump.sealed` in place of `latest`. Look into the new database, then swap the names:

```sh
docker compose exec postgres psql -U postgres -c 'ALTER DATABASE swasthya_hms RENAME TO swasthya_hms_damaged' -c 'ALTER DATABASE swasthya_hms_restored RENAME TO swasthya_hms' -c 'GRANT CONNECT ON DATABASE swasthya_hms TO hms_backup'
docker compose up -d
```

**On a new server:** install as in `docs/DEPLOYMENT.md` up to `docker compose build`, with `DOCUMENTS_KEY` and `BACKUP_KEY` from the safe and the backups in `BACKUP_FOLDER`. Start only `docker compose up -d postgres`, then `docker compose run --rm --no-deps backup restore latest swasthya_hms_restored`, swap the names as above, and bring the files back:

```sh
docker run --rm --user 0 -v swasthya_documents:/data -v /srv/hms-backups/documents:/from:ro --entrypoint sh swasthya/ops:latest -c 'cp -a /from/. /data/ && chown -R 1000:1000 /data'
docker compose up -d && docker compose exec api node dist/documents.js verify
```

**Afterwards.** Tell each hospital from when to when its work is missing, so that it can be entered again from paper. Messages sent in that time may be sent again. Money taken online in that time is in the payment gateway's own list: compare it with the bills.

## Keys and passwords

- **Changing the key of the files.** In `.env`: `DOCUMENTS_KEYS=new:<64 hex>,old:<the key until now>` and `docker compose up -d api`. New files use the first key, all can be read. Then `docker compose exec api node dist/documents.js reseal`, and `verify`. Keep the old key until the last backup made with it is gone.
- **BACKUP_KEY**: change it in `.env`. Older backups still need the old one, so write on the paper from when to when each was used.
- **JWT_SECRET**: changing it signs everyone out. Do it when someone who knew it leaves.
- **Database passwords**: `ALTER ROLE hms_app PASSWORD '…'`, the same in `.env`, `docker compose up -d`.
- **An operator lost their phone and recovery codes**: `docker compose run --rm -e PLATFORM_ADMIN_RESET_SECOND_STEP=true operator`.

## Messages

Each message is written down in the same step as what caused it, then sent by a worker, with later and later tries. When a gateway does not answer after taking the message, it is not sent again by itself, because the patient would get it twice: the hospital sees "did not confirm" and decides.

**A gateway of your own** (`MESSAGING_PROVIDER=webhook`) gets `POST` with `Authorization: Bearer <MESSAGING_WEBHOOK_TOKEN>` and `{"to", "channel": "SMS"|"WHATSAPP"|"EMAIL", "template", "body", "subject", "reference", …}`. It must send one `reference` only once, however often it comes, and answer 2xx with `{"id"}`. Delivery reports come back to `POST /webhooks/messages/webhook` as `{"reports": [{"reference", "status": "DELIVERED"|"FAILED", "reason"}]}`, with `x-signature`: the hex HMAC-SHA256 of the exact body under the same token.

**Notifications on phones** go through Expo when `PUSH_PROVIDER=expo`. The apps register with `POST /push-tokens {"token", "app": "staff"|"patient", "deviceId"}` and take themselves off with `DELETE /push-tokens`. A critical laboratory result says only that one is waiting, never whose.

## How much it can take

Measured with `scripts/load.mjs` on 100,000 patients, 300,000 visits and 500,000 bills: one API server, database and load on the same 4 cores, other programs running beside them, each person opening a screen about every second, which is several times faster than real work.

| People at once | Half of the screens within | 95 of 100 within | Refused |
|---|---|---|---|
| 50, before | 840 ms | 2,708 ms | none |
| 50, now | 83 ms | 482 ms | none |
| 200, before | 5,980 ms | 10,962 ms | about one in three |
| 200, now | 1,671 ms | 4,382 ms | none |

At 200 the processor is the limit: use 8 cores, or the database on a server of its own. Measure your own: `pnpm --filter @hms/db seed:volume` into a database with "volume" in its name, then `node scripts/load.mjs`.

## Commands for developers

`pnpm verify` runs everything that is checked on each change. `pnpm test` runs the tests side by side on throwaway databases. `pnpm db:seed:demo` loads a made-up hospital and `pnpm db:reset:demo` removes it; both refuse on a production server unless it is set apart for that (`docs/DEMO.md`).
