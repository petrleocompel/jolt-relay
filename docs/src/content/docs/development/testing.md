---
title: Testing
description: The checks Jolt Relay runs, from lint and type checks to the OpenAPI drift check, the unit tests and the docs build.
---

Run these before opening a pull request. CI runs the same.

```bash
pnpm lint
pnpm generate-routes && pnpm typecheck
pnpm openapi:check
pnpm test
```

## Lint and types

- `pnpm lint` runs ESLint with the TanStack configuration. `pnpm check`
  checks Prettier formatting, and `pnpm format` fixes both.
- `pnpm typecheck` runs `tsc --noEmit`. Run `pnpm generate-routes` first on a
  fresh checkout: the route tree, `src/routeTree.gen.ts`, is generated from
  the files in `src/routes/`.

## OpenAPI drift check

`openapi/relay-v1.yaml` is the contract, and `src/api/schemas.ts` is the Zod
mirror the relay actually validates with. `pnpm openapi:check` compares them
and exits non-zero when they drift apart. It compares what clients depend on,
not the documents byte for byte:

- the properties of every named component, and which are required;
- enum members;
- that every path and method in the spec has a route file implementing it,
  and that no route file under `/v1/` or `/healthz` serves a path the spec
  leaves out.

Descriptions, examples and key order are free to differ.
`pnpm openapi:generate` prints the signatures it compares.

## Unit tests

`pnpm test` runs Vitest. The tests need no database and no network: the send
flow, the quota store and the providers take their dependencies as
parameters, and the tests pass in fakes.

| Area                 | What is covered                                                                                   |
| -------------------- | ------------------------------------------------------------------------------------------------- |
| Spec vectors         | `serverId` derivation and the envelope against the protocol's normative vectors, positive and negative cases |
| JWT                  | Signature, `aud`, `iss`/`kid`, the 300-second lifetime cap, clock skew, tokens from the future   |
| Providers            | The APNs alert and silent bodies and headers, the skip-silent rule, the FCM body, and how each provider's answers map to statuses |
| Limits               | Token buckets, daily quotas, per-server overrides                                                 |
| Send flow            | Per-message ordering of checks, another server's token answering `unregistered`, retiring dead devices, the stats rows, with fake providers |
| App Attest           | Attestation and assertion verification against a synthetic certificate chain, since a real one needs a real device; the pinned Apple root; the CBOR and DER parsing |
| Attestation          | Challenges (forged, expired, reused), the `off`/`log`/`enforce` modes and outcomes, and that Android registrations are never attested or refused for it |

### The vectors

The protocol's vectors live in `spec/vectors/`. The tests use copies in
`tests/vectors/`, each with an added `source` key that says where it was
copied from. A test checks that each copy, minus that key, still equals the
spec's file, so the two cannot drift apart unnoticed. If they differ, the
spec wins: update the copy from it.

## Smoke test

`pnpm smoke` walks the real API against a running relay; see
[Local setup](@BASE@/development/local-setup/#walk-the-api). It needs a
database and a running relay, so it is not part of `pnpm test`.

## Docs

The documentation is an [Astro Starlight](https://starlight.astro.build/) site
in `docs/`, with the API endpoint pages generated from
`openapi/relay-v1.yaml`. The build fails on any broken internal link.

```bash
cd docs
npm ci
npm run build      # or npm run dev for a live preview
```
