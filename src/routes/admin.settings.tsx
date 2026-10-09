import { createFileRoute, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "#/components/ui/card";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { Switch } from "#/components/ui/switch";
import { useHydrated } from "#/lib/use-hydrated";
import { fetchSettings, updateGlobalLimits, updateRegistrationOpen } from "#/server/admin";

export const Route = createFileRoute("/admin/settings")({
  loader: () => fetchSettings(),
  component: AdminSettings,
});

const SOURCE_LABEL = {
  env: "locked by environment variable",
  admin: "set here",
  default: "default",
} as const;

const MODE_EXPLANATION = {
  off: "Attestation is not checked at all.",
  log: "Attestation is checked and the outcome recorded per device, but no registration is ever refused.",
  enforce: "A missing or invalid attestation is refused with 403 attestation_failed.",
} as const;

function AdminSettings() {
  const data = Route.useLoaderData();

  return (
    <div className="flex flex-col gap-6">
      <LimitsCard
        key={`${data.settings.perRegistrationPerDay.value}-${data.settings.perServerPerDay.value}`}
      />
      <RegistrationCard />

      <Card>
        <CardHeader>
          <CardTitle>Attestation and providers</CardTitle>
          <CardDescription>Read-only: these come from the environment.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-3 text-sm">
          <p>
            <code>ATTESTATION_MODE</code> <Badge variant="outline">{data.attestationMode}</Badge>{" "}
            {MODE_EXPLANATION[data.attestationMode]}
          </p>
          <p>
            App Attest: {data.appAttestConfigured ? "team id configured" : "no team id — results are unverified"}.
            Play Integrity:{" "}
            {data.playIntegrityConfigured ? "service account configured" : "not configured — results are unverified"}.
          </p>
          <p>
            APNs: {data.providerState.apns}. FCM: {data.providerState.fcm}.
          </p>
          <p>
            Allowed apps:{" "}
            {data.allowedAppIds.map((appId) => (
              <Badge key={appId} variant="outline" className="mr-1">
                {appId}
              </Badge>
            ))}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function LimitsCard() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const hydrated = useHydrated();
  const { perRegistrationPerDay, perServerPerDay } = data.settings;
  const [perRegistration, setPerRegistration] = useState(String(perRegistrationPerDay.value));
  const [perServer, setPerServer] = useState(String(perServerPerDay.value));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const bothLocked = perRegistrationPerDay.source === "env" && perServerPerDay.source === "env";

  async function save() {
    const registrationLimit = Number(perRegistration);
    const serverLimit = Number(perServer);
    if (![registrationLimit, serverLimit].every((value) => Number.isInteger(value) && value > 0)) {
      setError("Limits are positive whole numbers.");
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await updateGlobalLimits({
        data: { perRegistrationPerDay: registrationLimit, perServerPerDay: serverLimit },
      });
      await router.invalidate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the limits.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Global daily limits</CardTitle>
        <CardDescription>
          Messages per UTC day. A server's own override, set on its page, wins over these. Servers
          learn their limits from <code>POST /v1/servers</code>.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-2">
            <Label htmlFor="global-registration" className="flex items-center gap-2">
              Per registration <Badge variant="outline">{SOURCE_LABEL[perRegistrationPerDay.source]}</Badge>
            </Label>
            <Input
              id="global-registration"
              inputMode="numeric"
              disabled={perRegistrationPerDay.source === "env"}
              value={perRegistration}
              onChange={(event) => setPerRegistration(event.target.value)}
            />
          </div>
          <div className="grid gap-2">
            <Label htmlFor="global-server" className="flex items-center gap-2">
              Per server <Badge variant="outline">{SOURCE_LABEL[perServerPerDay.source]}</Badge>
            </Label>
            <Input
              id="global-server"
              inputMode="numeric"
              disabled={perServerPerDay.source === "env"}
              value={perServer}
              onChange={(event) => setPerServer(event.target.value)}
            />
          </div>
        </div>
        {(perRegistrationPerDay.source === "env" || perServerPerDay.source === "env") && (
          <p className="text-muted-foreground text-sm">
            Locked values come from <code>{data.envNames.perRegistrationPerDay}</code> or{" "}
            <code>{data.envNames.perServerPerDay}</code>. Change or unset them and restart to manage
            them here.
          </p>
        )}
        <div>
          <Button disabled={busy || bothLocked || !hydrated} onClick={() => void save()}>
            {busy ? "Saving…" : "Save limits"}
          </Button>
        </div>
        {error && <p className="text-destructive text-sm">{error}</p>}
      </CardContent>
    </Card>
  );
}

function RegistrationCard() {
  const data = Route.useLoaderData();
  const router = useRouter();
  const hydrated = useHydrated();
  const setting = data.settings.registrationOpen;
  const locked = setting.source === "env";
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(open: boolean) {
    setBusy(true);
    setError(null);
    try {
      await updateRegistrationOpen({ data: { open } });
      await router.invalidate();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save the setting.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Server registration</CardTitle>
      </CardHeader>
      <CardContent className="flex flex-col gap-4">
        <div className="flex items-center justify-between gap-4 rounded-lg border p-4">
          <div className="grid gap-1">
            <Label htmlFor="registration-open">Accept new servers</Label>
            <p className="text-muted-foreground text-xs">
              {setting.value
                ? "Any jolt-server registers itself on first use."
                : "Unknown servers get 403 registration_closed. Servers already registered keep working."}
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Badge variant="outline">{SOURCE_LABEL[setting.source]}</Badge>
            <Switch
              id="registration-open"
              checked={setting.value}
              disabled={locked || busy || !hydrated}
              onCheckedChange={(open) => void save(open)}
            />
          </div>
        </div>
        {locked && (
          <p className="text-muted-foreground text-sm">
            Locked by the <code>{data.envNames.registrationOpen}</code> environment variable.
          </p>
        )}
        {error && <p className="text-destructive text-sm">{error}</p>}
      </CardContent>
    </Card>
  );
}
