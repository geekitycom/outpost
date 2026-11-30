# Deployment

Outpost runs in Docker behind a reverse proxy. The proxy handles HTTPS and
forwards each request to Outpost with its original `Host` header. This page
uses Caddy as the proxy and Docker Compose, or Dockge, to run the container.

## The Docker image

The `Dockerfile` compiles the TypeScript in a build stage. The runtime stage
uses `node:24.22.1-slim` with production dependencies only, and it runs as the
unprivileged `node` user.

The image sets these defaults:

| Variable | Value |
|----------|-------|
| `PORT` | `3000` |
| `HOST` | `0.0.0.0` |
| `OUTPOST_DOMAINS_DIR` | `/domains` |
| `OUTPOST_DEFAULT_DOMAIN` | `default` |
| `OUTPOST_INDEX_FILENAME` | `index` |
| `OUTPOST_DEFAULT_TYPE` | `text/html` |
| `TRUST_FORWARDED_HEADERS` | `on` |

The image has a health check that requests `/healthz` every 30 seconds.

## Run the published image

Each release publishes a multi-platform image, for `linux/amd64` and
`linux/arm64`, to `ghcr.io/geekitycom/outpost`. The image has four tags:
`X.Y.Z`, `X.Y`, `X`, and `latest`. For example, release 1.2.0 is tagged
`1.2.0`, `1.2`, `1`, and `latest`.

Paste this stack into Dockge, or save it as `compose.yaml` and run
`docker compose up -d`:

```yaml
services:
  outpost:
    image: ghcr.io/geekitycom/outpost:latest
    restart: unless-stopped
    ports:
      - 127.0.0.1:3000:3000
    volumes:
      - ./domains:/domains
networks: {}
```

Point the volume at the directory that holds your domain folders. The port
mapping publishes on `127.0.0.1`, so only the host machine can reach the
container, which means only through Caddy.

No environment variables are required. To override one from
[Configuration](configuration.md#environment-variables), add an
`env_file: [.env]` entry or an `environment:` block.

## Build the image yourself

The repository's `compose.yaml` builds the image from source. It publishes
`127.0.0.1:3000:3000`, mounts `./domains` at `/domains`, sets every
environment variable explicitly, and uses `restart: unless-stopped` with a
`/healthz` health check.

```sh
docker compose up -d --build
```

To build and run without Compose:

```sh
docker build -t outpost:latest .
docker run --rm -p 127.0.0.1:3000:3000 -v "$PWD/domains:/domains" outpost:latest
curl http://127.0.0.1:3000/healthz     # ok
```

## Volume permissions

The container runs as `node`, uid 1000. The `/domains` volume must be writable
by that user for the [admin page](admin.md) and [WebDAV](webdav.md) to save
files. On the host, give the directory to uid 1000:

```sh
sudo chown -R 1000:1000 ./domains
```

If nothing is mounted, the image's own `/domains` directory belongs to `node`,
so the container also starts without a volume.

## Make a password hash in the container

The admin page and WebDAV need a `passwordHash`. Run the hash command inside
the running container and type the password:

```sh
docker compose exec outpost node dist/cli/hash-password.js
```

With plain `docker`, use the container name, for example
`docker exec -it outpost node dist/cli/hash-password.js`.

## Caddy

Caddy on the host handles HTTPS and forwards requests to Outpost. Caddy v2
keeps the original `Host` header by default, and Outpost routes on that
header, so no extra proxy settings are needed. The repository includes a sample
`Caddyfile`:

```caddyfile
example.com, www.example.com {
	reverse_proxy localhost:3000
}

blog.example.org {
	reverse_proxy localhost:3000
}

*.example.net {
	reverse_proxy localhost:3000
}
```

List every domain that Outpost serves. They can all forward to the same
address. Outpost picks the `domains/<host>` folder from the `Host` header. A
wildcard site such as `*.example.net` needs a wildcard TLS certificate, which
Caddy gets through a DNS challenge.

## Operational endpoints

- `GET /healthz` returns `ok` as plain text. Use it for Docker and Caddy
  health checks.
- `GET /version` returns the app version.

Outpost logs one line per request to stdout, with the method, host, path, and
status.

## Push an image by hand

Releases publish images automatically. See
[Development](development.md#releases). To build and push a multi-platform
image from your machine, run:

```sh
pnpm docker:build-push          # tags the package.json version and latest
pnpm docker:build-push beta     # adds a beta tag as well
pnpm docker:dry-run             # prints what it would do
```

The script needs a running Docker and a login to `ghcr.io`. It runs
`pnpm typecheck`, `pnpm lint`, and `pnpm test` before it builds.
