---
title: APNs
description: Create an APNs auth key, give it to the relay, and set up App Attest so the relay can deliver to and verify iOS devices.
---

The relay delivers to iPhones through Apple Push Notification service (APNs)
with token-based authentication: one `.p8` auth key, signed into a short-lived
JWT that the relay renews itself.

:::caution
An APNs key only works for apps signed by the same Apple team. The official
relay holds the key for the official Jolt builds. A relay you run yourself can
only push to builds signed by your own team, with your own bundle ID; see
[Running a relay for a fork](/jolt-relay/self-hosting/forks/).
:::

## Without credentials

If any of `APNS_KEY_ID`, `APNS_TEAM_ID` and `APNS_KEY_P8` is missing:

- outside production (`NODE_ENV` is not `production`), the relay uses its
  console provider. It accepts iOS registrations and logs each push it would
  have sent, with the token's last characters and the envelope's size, and
  reports `ok`. Useful for development, useless for a phone.
- in production, the relay refuses iOS registrations with
  `503 provider_unavailable` and logs a warning. It does not accept tokens it
  cannot deliver to.

## Create the key

You need an Apple Developer Program membership for the team that signs the
app.

1. In the [Apple Developer portal](https://developer.apple.com/account/), open
   **Certificates, Identifiers & Profiles → Keys** and add a new key.
2. Give it a name, tick **Apple Push Notifications service (APNs)**, and
   continue. Recent versions of the portal let you choose the environment;
   pick **Sandbox & Production** so one key serves both.
3. Register the key and **download the `.p8` file**. Apple lets you download
   it only once. Store it somewhere safe.
4. Note the **Key ID** shown for the key: 10 characters.
5. Note your **Team ID**: 10 characters, shown under **Membership details** and
   in the top corner of the portal.

The app's App ID (its bundle ID) must have the **Push Notifications**
capability enabled. The key itself is not tied to one app: it can push to any
app of the team.

## Configure the relay

```dotenv
APNS_KEY_ID=ABC123DEFG
APNS_TEAM_ID=XXXXXXXXXX
APNS_KEY_P8=-----BEGIN PRIVATE KEY-----\nMIG...\n-----END PRIVATE KEY-----
ALLOWED_APP_IDS=cz.peelco.jolt
```

- `APNS_KEY_P8` is the full content of the `.p8` file. If you put it on one
  line, as in a `.env` file or a CI variable, write the line breaks as
  literal `\n`; the relay turns them back into newlines.
- All three values are required. A key that does not parse is reported as a
  `rejected` send with the reason in the relay's log, not as a startup error,
  so send a test after configuring it.
- `ALLOWED_APP_IDS` must list the app's bundle ID; see below.

Recreate the containers so they pick up the values:

```bash
docker compose up -d
```

## Sandbox and production

One key serves both APNs gateways. You do not configure an environment on the
relay: each device registers with `environment` set to `sandbox` (a debug
build run from Xcode) or `production` (TestFlight and App Store builds), and
the relay sends to `api.sandbox.push.apple.com` or `api.push.apple.com`
accordingly. A development and a production build of the same app can use the
same relay at the same time.

## The topic is the app ID

APNs requires a topic, and for the relay it is the device's `appId`, the
bundle ID it registered with. That is why `ALLOWED_APP_IDS` matters for iOS:
every bundle ID listed there must belong to the team of your key, or Apple
refuses the push and the message comes back `rejected`.

## App Attest

The relay can verify that an iOS registration comes from a genuine copy of
your app on a real device, using Apple's App Attest. On the Apple side:

1. Enable the **App Attest** capability for the App ID in
   **Certificates, Identifiers & Profiles → Identifiers**, and in the app's
   entitlements. A production build needs the App Attest environment
   entitlement set to `production`.
2. Tell the relay which team signs the app, if it differs from the key's team:

   ```dotenv
   APP_ATTEST_TEAM_ID=XXXXXXXXXX
   ```

   It defaults to `APNS_TEAM_ID`. The relay checks attestations against
   `<team id>.<bundle id>`.

Without a team ID, App Attest outcomes are recorded as `unverified`.
[Attestation](/jolt-relay/operations/attestation/) explains the modes and
what is checked.

## Check delivery

From a jolt-server that sends through this relay, send yourself a test push
with jolt-server's push test. On the relay:

- the [admin overview](/jolt-relay/operations/admin/) shows the message under
  APNs with its outcome;
- `rejected` with `TopicDisallowed` or `BadTopic` in the relay's log means the
  bundle ID is not one of the key's team;
- `rejected` with `InvalidProviderToken` means the Key ID, Team ID or key
  contents do not belong together;
- `unregistered` right after registering usually means the device registered
  with the wrong `environment` for its build.

The relay logs provider failures as one line per reason and batch, for example
`[send] srv_… apns rejected: BadTopic (x1)`, without tokens or content.
