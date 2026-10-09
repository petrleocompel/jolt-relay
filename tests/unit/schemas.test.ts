import { describe, expect, it } from "vitest";
import { DeviceRegistration } from "#/api/schemas";

const SERVER = "srv_kzdvvj2umnduyauf35o36k6kw4";
const ios = {
  platform: "ios",
  provider: "apns",
  token: "ab".repeat(32),
  environment: "production",
  appId: "cz.peelco.jolt",
  serverId: SERVER,
};
const android = { platform: "android", provider: "fcm", token: "fcm-token", appId: "cz.peelco.jolt", serverId: SERVER };

describe("DeviceRegistration", () => {
  it("accepts an iOS registration with or without App Attest", () => {
    expect(DeviceRegistration.safeParse(ios).success).toBe(true);
    expect(
      DeviceRegistration.safeParse({
        ...ios,
        attestation: { type: "apple-app-attest", challenge: "c", keyId: "k", assertion: "a" },
      }).success,
    ).toBe(true);
  });

  it("accepts an Android registration, which carries no attestation (C22)", () => {
    expect(DeviceRegistration.safeParse(android).success).toBe(true);
  });

  it("refuses an attestation on Android, Play Integrity included", () => {
    for (const attestation of [
      { type: "play-integrity", challenge: "c", token: "t" },
      { type: "apple-app-attest", challenge: "c", keyId: "k" },
    ]) {
      expect(DeviceRegistration.safeParse({ ...android, attestation }).success).toBe(false);
    }
  });

  it("pairs ios with apns and android with fcm only (C14)", () => {
    expect(DeviceRegistration.safeParse({ ...ios, provider: "fcm" }).success).toBe(false);
    expect(DeviceRegistration.safeParse({ ...android, provider: "apns", environment: "production" }).success).toBe(false);
  });

  it("requires an APNs environment", () => {
    expect(DeviceRegistration.safeParse({ ...ios, environment: undefined }).success).toBe(false);
  });
});
