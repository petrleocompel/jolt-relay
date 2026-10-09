import { createFileRoute, Link, notFound, useRouter } from "@tanstack/react-router";
import { useState } from "react";
import { OutcomeChart } from "#/components/outcome-chart";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "#/components/ui/card";
import { Input } from "#/components/ui/input";
import { Label } from "#/components/ui/label";
import { Textarea } from "#/components/ui/textarea";
import { formatAgo, formatCount, formatDateTime, formatPercent } from "#/lib/format";
import { errorRate, sumSeries, total } from "#/lib/outcomes";
import { useHydrated } from "#/lib/use-hydrated";
import { fetchServer, setServerBlocked, setServerLimits, setServerNote } from "#/server/admin";

export const Route = createFileRoute("/admin/servers/$serverId")({
  loader: async ({ params }) => {
    const data = await fetchServer({ data: { serverId: params.serverId } });
    if (!data) throw notFound();
    return data;
  },
  component: ServerDetail,
  notFoundComponent: () => (
    <p className="text-muted-foreground text-sm">
      No such server.{" "}
      <Link to="/admin/servers" className="underline">
        Back to servers
      </Link>
    </p>
  ),
});

/** Runs an admin action, then reloads the page data; reports what went wrong. */
function useAction() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(action: () => Promise<unknown>): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      await action();
      await router.invalidate();
      return true;
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "The change could not be saved.");
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, run };
}

function ServerDetail() {
  const data = Route.useLoaderData();
  const { server } = data;
  const day = sumSeries(data.hourly);
  const month = sumSeries(data.daily);

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle className="flex flex-wrap items-center gap-2">
            {server.name ?? <span className="text-muted-foreground italic">unnamed server</span>}
            {server.status === "blocked" ? (
              <Badge variant="destructive">blocked</Badge>
            ) : (
              <Badge variant="outline">active</Badge>
            )}
          </CardTitle>
          <CardDescription className="font-mono">{server.id}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-x-8 gap-y-2 text-sm sm:grid-cols-2">
          <Detail label="Public URL" value={server.publicUrl ?? "not shared"} />
          <Detail label="Version" value={server.version ?? "—"} />
          <Detail label="Registered" value={formatDateTime(server.createdAt)} />
          <Detail label="Last seen" value={`${formatAgo(server.lastSeenAt)} (${formatDateTime(server.lastSeenAt)})`} />
          <Detail label="Active registrations" value={formatCount(data.registrations)} />
          <Detail
            label="Messages"
            value={`${formatCount(total(day))} in 24 h, ${formatCount(total(month))} in 30 d`}
          />
          <Detail
            label="Error rate"
            value={`${formatPercent(errorRate(day))} in 24 h, ${formatPercent(errorRate(month))} in 30 d`}
          />
          <Detail
            label="Limit hits"
            value={`${formatCount(day.rate_limited)} in 24 h, ${formatCount(month.rate_limited)} in 30 d`}
          />
        </CardContent>
      </Card>

      <div className="grid gap-4 xl:grid-cols-2">
        <Card>
          <CardHeader>
            <CardTitle>Last 24 hours</CardTitle>
            <CardDescription>Messages per hour, by outcome (UTC).</CardDescription>
          </CardHeader>
          <CardContent>
            <OutcomeChart data={data.hourly} bucket="hour" />
          </CardContent>
        </Card>
        <Card>
          <CardHeader>
            <CardTitle>Last 30 days</CardTitle>
            <CardDescription>Messages per day, by outcome (UTC).</CardDescription>
          </CardHeader>
          <CardContent>
            <OutcomeChart data={data.daily} bucket="day" />
          </CardContent>
        </Card>
      </div>

      <div className="grid gap-4 xl:grid-cols-3">
        <BlockCard key={`${server.status}-${server.blockedAt}`} />
        <LimitsCard key={`${server.limitPerRegistrationPerDay}-${server.limitPerServerPerDay}`} />
        <NoteCard key={server.note ?? ""} />
      </div>

      <Card>
        <CardHeader>
          <CardTitle>History</CardTitle>
          <CardDescription>Admin changes to this server.</CardDescription>
        </CardHeader>
        <CardContent className="flex flex-col gap-2 text-sm">
          {data.history.length === 0 && <p className="text-muted-foreground">No changes yet.</p>}
          {data.history.map((entry) => (
            <div key={entry.id} className="flex flex-wrap gap-x-3">
              <span className="text-muted-foreground whitespace-nowrap">{formatDateTime(entry.at)}</span>
              <span className="font-medium">{entry.action}</span>
              <span className="text-muted-foreground">{entry.adminEmail}</span>
              {entry.detail && <code className="text-muted-foreground text-xs">{entry.detail}</code>}
            </div>
          ))}
        </CardContent>
      </Card>
    </div>
  );
}

function Detail({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col">
      <span className="text-muted-foreground text-xs">{label}</span>
      <span className="break-all">{value}</span>
    </div>
  );
}

function BlockCard() {
  const { server } = Route.useLoaderData();
  const hydrated = useHydrated();
  const { busy, error, run } = useAction();
  const [reason, setReason] = useState("");
  const blocked = server.status === "blocked";

  return (
    <Card>
      <CardHeader>
        <CardTitle>{blocked ? "Blocked" : "Block"}</CardTitle>
        <CardDescription>
          A blocked server gets <code>403 server_blocked</code> on every request, and its devices
          cannot register for it. Its registrations are kept, so unblocking restores delivery.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        {blocked ? (
          <>
            <p className="text-sm">
              Since {formatDateTime(server.blockedAt)}
              {server.blockedReason ? `: ${server.blockedReason}` : "."}
            </p>
            <Button
              variant="outline"
              disabled={busy || !hydrated}
              onClick={() =>
                void run(() => setServerBlocked({ data: { serverId: server.id, blocked: false } }))
              }
            >
              {busy ? "Unblocking…" : "Unblock"}
            </Button>
          </>
        ) : (
          <>
            <div className="grid gap-2">
              <Label htmlFor="block-reason">Reason (kept in the audit log)</Label>
              <Input
                id="block-reason"
                value={reason}
                maxLength={500}
                onChange={(event) => setReason(event.target.value)}
              />
            </div>
            <Button
              variant="destructive"
              disabled={busy || !hydrated}
              onClick={() =>
                void run(() =>
                  setServerBlocked({ data: { serverId: server.id, blocked: true, reason } }),
                )
              }
            >
              {busy ? "Blocking…" : "Block server"}
            </Button>
          </>
        )}
        {error && <p className="text-destructive text-sm">{error}</p>}
      </CardContent>
    </Card>
  );
}

/** Empty input means "follow the global limit". */
function parseLimit(raw: string): number | null | "invalid" {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const value = Number(trimmed);
  return Number.isInteger(value) && value > 0 ? value : "invalid";
}

function LimitsCard() {
  const data = Route.useLoaderData();
  const { server } = data;
  const hydrated = useHydrated();
  const { busy, error, run } = useAction();
  const [perRegistration, setPerRegistration] = useState(
    server.limitPerRegistrationPerDay?.toString() ?? "",
  );
  const [perServer, setPerServer] = useState(server.limitPerServerPerDay?.toString() ?? "");
  const [invalid, setInvalid] = useState(false);

  function save() {
    const registrationLimit = parseLimit(perRegistration);
    const serverLimit = parseLimit(perServer);
    if (registrationLimit === "invalid" || serverLimit === "invalid") {
      setInvalid(true);
      return;
    }
    setInvalid(false);
    void run(() =>
      setServerLimits({
        data: {
          serverId: server.id,
          perRegistrationPerDay: registrationLimit,
          perServerPerDay: serverLimit,
        },
      }),
    );
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle>Daily limits</CardTitle>
        <CardDescription>
          In effect: {formatCount(data.limits.perRegistrationPerDay)} per registration,{" "}
          {formatCount(data.limits.perServerPerDay)} per server. Leave a field empty to follow the
          global value.
        </CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="grid gap-2">
          <Label htmlFor="limit-registration">Per registration per day</Label>
          <Input
            id="limit-registration"
            inputMode="numeric"
            placeholder={`global: ${data.globalLimits.perRegistrationPerDay}`}
            value={perRegistration}
            onChange={(event) => setPerRegistration(event.target.value)}
          />
        </div>
        <div className="grid gap-2">
          <Label htmlFor="limit-server">Per server per day</Label>
          <Input
            id="limit-server"
            inputMode="numeric"
            placeholder={`global: ${data.globalLimits.perServerPerDay}`}
            value={perServer}
            onChange={(event) => setPerServer(event.target.value)}
          />
        </div>
        <Button disabled={busy || !hydrated} onClick={save}>
          {busy ? "Saving…" : "Save limits"}
        </Button>
        {invalid && <p className="text-destructive text-sm">Limits are positive whole numbers.</p>}
        {error && <p className="text-destructive text-sm">{error}</p>}
      </CardContent>
    </Card>
  );
}

function NoteCard() {
  const { server } = Route.useLoaderData();
  const hydrated = useHydrated();
  const { busy, error, run } = useAction();
  const [note, setNote] = useState(server.note ?? "");

  return (
    <Card>
      <CardHeader>
        <CardTitle>Note</CardTitle>
        <CardDescription>For operators only. The server never sees it.</CardDescription>
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <Textarea
          aria-label="Note"
          rows={5}
          maxLength={2000}
          value={note}
          onChange={(event) => setNote(event.target.value)}
        />
        <Button
          variant="outline"
          disabled={busy || !hydrated}
          onClick={() => void run(() => setServerNote({ data: { serverId: server.id, note } }))}
        >
          {busy ? "Saving…" : "Save note"}
        </Button>
        {error && <p className="text-destructive text-sm">{error}</p>}
      </CardContent>
    </Card>
  );
}
