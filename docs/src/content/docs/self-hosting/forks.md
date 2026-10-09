---
title: Running a relay for a fork
description: When and how to run your own Jolt Relay for your own build of the Jolt apps, with your own Apple and Firebase credentials.
---

If you run a Jolt server for the official Jolt apps, you do not need your own
relay: your server uses the official one. This page is for people who build
and ship **their own version of the apps**, under their own bundle ID and
package name.

## Why a fork needs its own relay

Push credentials are tied to the app they deliver to:

- An APNs key only pushes to apps signed by the Apple team it belongs to. The
  official relay holds the key for the official bundle. Your build is signed
  by your team, with your bundle ID, so Apple refuses pushes from the
  official key to it.
- An FCM registration token belongs to the Firebase project the app was built
  with. Your Android build uses your own Firebase project, so the official
  relay's service account cannot reach it.
- The official relay only accepts registrations for the official app IDs
  (`ALLOWED_APP_IDS`). A registration from your build gets
  `403 app_not_allowed`.

So a fork needs a relay that holds the fork's credentials. Running one is the
same as running any relay; only the credentials and the allowed app IDs
differ.

## Steps

1. **Apple.** Have an Apple Developer Program membership and an App ID for
   your bundle ID, with the Push Notifications and App Attest capabilities.
   Create an APNs key for your team. See [APNs](/jolt-relay/operations/apns/).
2. **Firebase**, if you ship Android. Create a Firebase project, add your
   Android package, and create a service account key with FCM access. For
   attestation, link the project to Play Integrity in the Play Console. See
   [FCM](/jolt-relay/operations/fcm/).
3. **Configure the relay** with your values:

   ```dotenv
   APP_HOST=relay.example
   ALLOWED_APP_IDS=com.example.jolt,com.example.jolt.android
   APNS_KEY_ID=ABC123DEFG
   APNS_TEAM_ID=XXXXXXXXXX
   APNS_KEY_P8=-----BEGIN PRIVATE KEY-----\nMIG...\n-----END PRIVATE KEY-----
   APP_ATTEST_TEAM_ID=XXXXXXXXXX      # only if it differs from APNS_TEAM_ID
   FCM_SERVICE_ACCOUNT=<JSON or base64>
   ```

   The full list is in the [configuration reference](/jolt-relay/operations/configuration/).
4. **Deploy** it; see [Deploy](/jolt-relay/operations/deploy/). Check
   `https://relay.example/healthz` and create an admin.
5. **Change the relay allow-list in your apps.** The apps only register with
   relays on a list built into the app, so that a self-hosted server cannot
   send device tokens to a relay of its choosing. A self-hosted jolt-server
   cannot change that list. In your fork of the apps, replace the official
   relay with yours, and build with your bundle ID, package and Firebase
   configuration.
6. **Point jolt-servers at your relay.** Set the relay URL in jolt-server's
   configuration to `https://relay.example/` on every server your users use.
   The server registers itself with your relay on first use, and tells the
   app which relay to use. The app registers there only if your build allows
   that relay.

## What to check

- Send a test push from a jolt-server through your relay to a device running
  your build. The [admin overview](/jolt-relay/operations/admin/) shows the
  message and its outcome.
- `403 app_not_allowed` on registration: the app's bundle ID or package is
  not in `ALLOWED_APP_IDS`.
- `503 provider_unavailable` on registration: the relay has no credentials
  for that platform, or runs in production without APNs credentials.
- `rejected` for every iOS message: the bundle ID does not belong to the team
  of your APNs key.
- `unregistered` for every Android message, with `SENDER_ID_MISMATCH` in the
  relay's log: the app was built with a different Firebase project from the
  service account's.

Your relay applies the same [fair-use limits](/jolt-relay/guides/fair-use/)
by default; change them in the admin UI if your servers need more.

## The license

Jolt Relay is licensed under the
[AGPL-3.0-only](https://github.com/petrleocompel/jolt-relay/blob/main/LICENSE).
If you run a **modified** relay as a network service, the AGPL requires you
to offer the people who interact with it over the network, which includes the
servers and apps that talk to it, the corresponding source of your modified
version. Publishing your fork of the repository, with the changes you run,
is the simplest way to do that. Running the relay unmodified, only with your
own configuration, needs no source changes to publish. This is a summary,
not legal advice; the license text is what applies.
