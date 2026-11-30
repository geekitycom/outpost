# Development

This page covers how to run, test, and release Outpost from a checkout.

## Set up a checkout

You need Node 24.22.1 or later. The version is in `.nvmrc` and in the
`engines` field of `package.json`. Outpost uses pnpm through
[corepack](https://github.com/nodejs/corepack). The `packageManager` field in
`package.json` pins the pnpm version, so you do not install pnpm globally.

Node 24 includes corepack. Node 25 and later do not, so on those versions
install it from npm first.

```sh
npm install -g corepack   # Node 25+ only
corepack enable           # once: turns on the pinned pnpm
pnpm install
pnpm dev                  # dev server with reload, on http://127.0.0.1:3000
```

The dev server serves the welcome page from `domains.example/default/` until
you add your own folders under `domains/`. See
[Domains and routing](domains.md#the-cascade).

## Scripts

| Command | Description |
|---------|-------------|
| `pnpm dev` | Run locally and reload on changes (`tsx watch src/index.ts`). |
| `pnpm build` | Compile TypeScript to `dist/`. |
| `pnpm start` | Run the compiled output (`node dist/index.js`). |
| `pnpm lint` | Run ESLint (`eslint .`). |
| `pnpm typecheck` | Run `tsc --noEmit`. It must pass with no errors. |
| `pnpm test` | Run the Vitest suite (`vitest run`). |
| `pnpm hash-password` | Print a `passwordHash` for the [admin page](admin.md#make-a-password-hash). |
| `pnpm docker:build-push` | Build and push a multi-platform image to `ghcr.io`. See [Deployment](deployment.md#push-an-image-by-hand). |
| `pnpm docker:dry-run` | Show what `docker:build-push` would do. |

## Code layout

- Outpost is Node, ESM, and strict TypeScript, with `NodeNext` module
  resolution. Relative imports use the `.js` extension in `.ts` files, for
  example `import { loadConfig } from "./config.js"`. NodeNext requires this.
- Source is in `src/`. The entry point is `src/index.ts`, which calls
  `createApp()` in `src/app.ts`.
- Server-wide settings come only from environment variables, through
  `src/config.ts`. Per-domain settings come from `config.json`, through
  `src/domainConfig.ts`.
- Tests are in `test/`.

## Commits

Commit messages follow [Conventional Commits](https://www.conventionalcommits.org/),
for example `fix(webdav): keep the ETag on MOVE`. Husky runs two Git hooks:

- `pre-commit` runs `pnpm lint`, `pnpm typecheck`, and `pnpm test`.
- `commit-msg` runs commitlint with `@commitlint/config-conventional`.

CI runs the same lint, typecheck, and test steps on every pull request and on
every push to `main`.

## Releases

[release-please](https://github.com/googleapis/release-please) manages
releases. On each push to `main`, it opens or updates a release pull request
from the commit messages. That pull request bumps the version in
`package.json` and updates `CHANGELOG.md`.

When you merge the release pull request, release-please creates the Git tag
and the GitHub release. The same workflow then builds the Docker image for
`linux/amd64` and `linux/arm64` and pushes it to `ghcr.io/geekitycom/outpost`
with the tags `X.Y.Z`, `X.Y`, `X`, and `latest`.
