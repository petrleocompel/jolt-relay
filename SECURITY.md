# Security policy

## Reporting a vulnerability

Please report security issues privately through GitHub:
**[Report a vulnerability](https://github.com/petrleocompel/jolt-relay/security/advisories/new)**
(the "Security" tab → "Report a vulnerability").

Do not open a public issue for anything that could put a relay, the servers
using it or the people receiving pushes at risk. Include what you found, how
to reproduce it, and what an attacker gains. You will get an answer as soon as
the maintainer can look at it, and credit in the advisory unless you prefer
otherwise.

The relay's promises are what matter most here: it must not be able to read
messages, a server must not be able to reach another server's registrations,
a server must never learn a device's provider token, and the relay must not
keep more about individual messages than counts. A way around any of these is
in scope even if it needs a misbehaving server to exploit.

## Supported versions

Fixes land on `main` and in the next release. Run the latest release (the
`latest` image tag); older releases are not patched.

## Scope

In scope: this relay, its API and protocol (`spec/protocol-v1.md`), the admin
UI and the published container image. jolt-server and the apps are maintained
separately; report issues with them the same way and they will be passed on.
