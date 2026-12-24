# syntax=docker/dockerfile:1
# Every image of the service, from one file:
#   docker build -f infra/docker/Dockerfile --target api -t swasthya/api .
# targets: api, worker, web-admin, web-platform, ops (database changes, backups, first operator)
# For a release, give the two base images by digest (NODE_IMAGE=node@sha256:...), so that the same source always builds the same thing.
ARG NODE_IMAGE=node:22-bookworm-slim
ARG POSTGRES_IMAGE=postgres:16-bookworm
ARG NGINX_IMAGE=nginxinc/nginx-unprivileged:1.28-alpine

FROM ${NODE_IMAGE} AS tools
ENV PNPM_HOME=/pnpm CI=true TURBO_TELEMETRY_DISABLED=1
RUN npm install --global --no-fund --no-audit pnpm@12.0.0
WORKDIR /src

# The packages are fetched from the lock file alone, so changing our own code does not fetch them again.
FROM tools AS source
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm fetch --store-dir /pnpm/store
COPY . .

FROM source AS build
# The servers and web pages need the generated database client but not Prisma's migration engine, which only the ops image downloads.
ENV PRISMA_SCHEMA_ENGINE_BINARY=/bin/true
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --offline --frozen-lockfile --store-dir /pnpm/store && pnpm db:generate && pnpm build

# Only what runs: the bundle and the npm packages it loads, without build tools.
FROM build AS api-files
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm --filter @hms/api deploy --prod --legacy --store-dir /pnpm/store /out && rm -rf /out/src /out/tests /out/node_modules/@hms && cp -r apps/api/dist /out/
FROM build AS worker-files
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm --filter @hms/worker deploy --prod --legacy --store-dir /pnpm/store /out && rm -rf /out/src /out/node_modules/@hms && cp -r apps/worker/dist /out/

FROM ${NODE_IMAGE} AS api
ARG HMS_VERSION=unknown
ENV NODE_ENV=production PORT=4000 METRICS_PORT=9464 METRICS_HOST=0.0.0.0 DOCUMENTS_DIR=/data/documents HMS_VERSION=${HMS_VERSION}
WORKDIR /app
RUN mkdir -p /data/documents && chown -R 1000:1000 /data
COPY --from=api-files /out ./
USER 1000:1000
VOLUME /data/documents
EXPOSE 4000 9464
HEALTHCHECK --interval=15s --timeout=5s --start-period=30s CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.PORT+'/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--enable-source-maps", "dist/server.js"]

FROM ${NODE_IMAGE} AS worker
ARG HMS_VERSION=unknown
ENV NODE_ENV=production METRICS_PORT=9465 METRICS_HOST=0.0.0.0 HMS_VERSION=${HMS_VERSION}
WORKDIR /app
COPY --from=worker-files /out ./
USER 1000:1000
EXPOSE 9465
# Its heartbeat, not only the process: a worker that cannot reach the database is no use.
HEALTHCHECK --interval=30s --timeout=6s --start-period=40s CMD ["node", "-e", "fetch('http://127.0.0.1:'+process.env.METRICS_PORT+'/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"]
CMD ["node", "--enable-source-maps", "dist/worker.js"]

FROM ${NGINX_IMAGE} AS web
COPY infra/nginx/site.conf.template /etc/nginx/templates/default.conf.template
ENV NGINX_ENVSUBST_FILTER="^(FRAME_ORIGIN|CAMERA)$" FRAME_ORIGIN="" CAMERA="()"
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=3s CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/healthz"]

FROM web AS web-admin
# The video consultation opens inside the page: name the address of your Jitsi server here. The camera is also used to scan codes.
ENV FRAME_ORIGIN="https://meet.jit.si" CAMERA="(self \"https://meet.jit.si\")"
COPY --from=build /src/apps/web-admin/dist /usr/share/nginx/html

FROM web AS web-platform
COPY --from=build /src/apps/web-platform/dist /usr/share/nginx/html

# Runs once for each release (database changes) and every night (backups). It has PostgreSQL's own programs, of the same version as the server.
FROM source AS ops-files
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --offline --frozen-lockfile --store-dir /pnpm/store --filter @hms/db... && pnpm db:generate
FROM ${NODE_IMAGE} AS node
FROM ${POSTGRES_IMAGE} AS ops
COPY --from=node /usr/local/bin/node /usr/local/bin/node
WORKDIR /src
COPY --from=ops-files --chown=999:999 /src/package.json /src/pnpm-workspace.yaml ./
COPY --from=ops-files --chown=999:999 /src/node_modules ./node_modules
COPY --from=ops-files --chown=999:999 /src/packages ./packages
COPY --from=ops-files --chown=999:999 /src/infra ./infra
ENV NODE_ENV=production PRISMA_HIDE_UPDATE_MESSAGE=1 CHECKPOINT_DISABLE=1
RUN mkdir -p /backups && chown 999:999 /backups
USER 999:999
ENTRYPOINT ["/bin/sh", "/src/infra/docker/ops.sh"]
CMD ["migrate"]
