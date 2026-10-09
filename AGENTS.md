# Agent notes

Read `README.md` and `CONTRIBUTING.md` first. `spec/protocol-v1.md` and the
vectors in `spec/vectors/` are the contract shared with jolt-server and the
apps; `openapi/relay-v1.yaml` is the canonical HTTP form of it. Do not change
either on your own: a change there is a change in four codebases.

`pnpm lint`, `pnpm generate-routes && pnpm typecheck`, `pnpm openapi:check`
and `pnpm test` must pass. The docs site in `docs/` is a separate Astro
project (`npm ci && npm run build` there).

Nothing about individual messages may be stored or logged: no envelope, no
relay token, no full provider token. Counts in `send_stats_hourly` are the
only record of sending.

## Remotes and deploys

- GitHub is the public repository; pull requests go there.
- If you are petrleocompel's agent: `origin` in this clone is his private GitLab, whose pipeline runs the checks and deploys the test instance, and `github` is the public repository. Push every `main` commit to both (`git push origin main && git push github main`), and push to `github` only `main` and release tags.
- Everyone else: GitHub Actions cover checks, the Docker image, releases and the docs site.

## Where the repository's name is spelled

The repository is `petrleocompel/jolt-relay`, matching `jolt-server`,
`jolt-ios` and `jolt-android`. Links to it and to the docs site are kept in
few places, so they stay consistent:

- `docs/repo.config.mjs` for the whole docs site; pages write placeholders
  such as `@REPO_URL@` and `@BASE@` instead of the name.
- The link definitions at the end of `README.md`.
- The rest, one line each: `package.json` (`homepage`, `repository`, `bugs`),
  `compose.yaml` (the image name), `.env.example` (two comments), `SECURITY.md`
  and `.github/ISSUE_TEMPLATE/config.yml`. GitHub Actions use
  `github.repository` and need no change.
