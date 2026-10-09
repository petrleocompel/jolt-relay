---
title: FAQ
description: Common questions about Jolt Relay, its privacy, its limits and running your own.
---

## What is Jolt Relay?

A push relay for Jolt. It holds the Apple and Google push credentials for the
official Jolt apps and delivers pushes on behalf of self-hosted
[Jolt servers](https://petrleocompel.github.io/jolt-server/), which have no
credentials of their own for those apps. See
[How it works](/jolt-relay/guides/how-it-works/).

## Do I need it?

Only if you run a jolt-server for the official apps and want pokes to reach
phones whose app is in the background. A jolt-server with its own APNs
credentials pushes directly and does not use the relay. Without either, pokes
still arrive whenever the app is open.

## Can the relay read my pokes?

No. Every message is encrypted by your jolt-server with a key that the app
generated and gave only to that server. The relay never receives the key. It
sees which server sent a message, to which registration, whether it is a poke
or a test, its size and when, and nothing of the content: not the stimulus,
not the intensity, not who sent it to whom. See
[What the relay sees](/jolt-relay/guides/privacy/).

## What does the relay store?

Servers' public keys, device push tokens with their registrations, and hourly
message counts per server and outcome. Only a hash of each `relayToken`. No
per-message log and no envelopes. The full list, with retention periods, is
in [What the relay sees](/jolt-relay/guides/privacy/#what-is-stored-and-for-how-long).

## What happens if the relay is down?

Your jolt-server gets a network error or a `transient` status and treats the
push as a temporary failure. The poke itself is still recorded on your
server, and the app shows it the next time it is opened. Nothing is lost on
the relay's side, because the relay never held anything but the push in
flight.

## Can another server use my users' relay tokens?

No. A `relayToken` only works for the server it was issued for. Another
server that sends with it gets `unregistered`, the same answer as for a
token that does not exist, so it cannot even tell the token is real. See
[A leaked relayToken](/jolt-relay/guides/privacy/#a-leaked-relaytoken).

## Why does my server get `unregistered`?

For one of these reasons, which the relay deliberately does not tell apart:

- the app was uninstalled, or Apple or Google retired the push token;
- the app registered again with your server, which replaced the old
  `relayToken`;
- the app signed out and revoked its registration;
- the registration was revoked more than a week ago and has been deleted;
- the `relayToken` was issued for a different server.

Your server should forget that registration. The app registers again the
next time it starts with push enabled.

## Why does my server get `rate_limited`?

It hit a daily limit (500 messages per device per day, 20 000 per server per
day by default) or a burst limit. jolt-server treats it as a temporary
failure. See [Fair use](/jolt-relay/guides/fair-use/).

## My server gets `404 unknown_server`. What now?

The relay does not know your server's key, for example after a relay
restore. Your server should register again with `POST /v1/servers`, which it
does on its own. If your server lost its own key, it registers as a new
server, and every device has to register with it again.

## Can I use the official relay with my fork of the apps?

No. The official relay only accepts the official app IDs, and its Apple key
and Firebase project only reach the official builds. A fork with its own
bundle ID needs its own relay. See
[Running a relay for a fork](/jolt-relay/self-hosting/forks/).

## Can I point the official apps at my own relay?

No. The apps only register with relays on a list built into the app, so that
a self-hosted server cannot redirect device tokens. A relay of your own is
only useful with your own build of the apps.

## Does the relay know who I am?

No. There are no user accounts on the relay. It knows a device by its push
token and the servers it registered with, and cannot link it to a Jolt
account or handle.

## Where is the API documented?

In the [API overview](/jolt-relay/reference/api-overview/), the generated
[endpoint reference](/jolt-relay/reference/api/) and the
[protocol](/jolt-relay/reference/protocol/). Every relay also serves its spec
at `/openapi.yaml`.

## What is the license?

Jolt Relay is open source under the AGPL-3.0-only license. The source is at
[github.com/petrleocompel/jolt-relay](https://github.com/petrleocompel/jolt-relay).
