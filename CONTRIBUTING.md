# Contributing

Thanks for wanting to improve Jolt Relay. Bug reports, fixes, docs and
features are all welcome; for anything larger than a fix, open an issue first
so we can agree on the shape before you spend time on it.

## Ground rules

- **The protocol comes first.** `spec/protocol-v1.md` and `spec/vectors/` are
  shared with jolt-server and the apps, and `openapi/relay-v1.yaml` is the
  canonical HTTP form of them. A change there is a change in four codebases:
  open an issue before touching either. Change the OpenAPI document and
  `src/api/schemas.ts` together; `pnpm openapi:check` fails when they drift.
- **The relay stays blind.** It never decrypts, and nothing about individual
  messages is stored or logged: no envelopes, no relay tokens, no full
  provider tokens. Counts are the only record. Changes that would let the
  relay learn more will not be merged.
- **Servers cannot tell each other's registrations apart from dead ones.**
  Every way a registration is unusable to a server answers `unregistered`.

## Development setup

Node 22, pnpm (the version pinned in `package.json`, via `corepack enable`) and
Docker for Postgres.

```bash
cp .env.example .env          # set BETTER_AUTH_SECRET: openssl rand -base64 48
docker compose --env-file .env -f deploy/docker-compose.yml -f deploy/docker-compose.dev.yml up -d db
pnpm install
pnpm db:migrate
pnpm dev                      # http://localhost:3000
```

## Before you open a pull request

```bash
pnpm lint
pnpm generate-routes && pnpm typecheck
pnpm openapi:check
pnpm test
```

API changes also need the end-to-end walk against a running relay:

```bash
pnpm dev &
pnpm smoke
```

Schema changes come with a migration from `pnpm db:generate`. Add or update
tests for behaviour you change, and the docs in `docs/` when it is
user-visible (`cd docs && npm ci && npm run build`). CI runs the checks above
on every pull request.

## Commit messages

Describe the change from the user's point of view in the subject ("Let a
server learn its limits when it registers"), and explain the why in the body.

## Contributor License Agreement

The first time you open a pull request, a bot asks you to sign the
[CLA](CLA.md) by posting a comment. You keep the copyright in your work; the
agreement lets the maintainer use contributions beyond the AGPL as well, for
example in a hosted service. It covers all your future contributions too.

## Code of Conduct

This project follows the [Contributor Covenant](CODE_OF_CONDUCT.md).
