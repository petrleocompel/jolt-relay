## What and why

<!-- What does this change, and why? Link the issue if there is one. -->

## Checklist

- [ ] `pnpm lint`, `pnpm typecheck`, `pnpm openapi:check` and `pnpm test` pass
- [ ] API changes: `openapi/relay-v1.yaml` and `src/api/schemas.ts` updated together, and they still agree with `spec/protocol-v1.md`
- [ ] Schema changes: migration generated with `pnpm db:generate`
- [ ] Nothing new is stored or logged about individual messages (see docs/guides/privacy)
- [ ] User-visible changes: docs in `docs/` updated
