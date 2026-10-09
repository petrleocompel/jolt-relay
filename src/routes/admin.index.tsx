import { createFileRoute } from "@tanstack/react-router";
import { Send, Server, ShieldAlert, Smartphone } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { OutcomeChart } from "#/components/outcome-chart";
import { Badge } from "#/components/ui/badge";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "#/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#/components/ui/table";
import { formatCount, formatPercent } from "#/lib/format";
import { errorRate, sumSeries, total } from "#/lib/outcomes";
import type { OutcomeCounts } from "#/lib/outcomes";
import { fetchOverview } from "#/server/admin";

export const Route = createFileRoute("/admin/")({
  loader: () => fetchOverview(),
  component: AdminOverview,
});

const PROVIDER_STATE_LABEL = {
  live: "live",
  console: "console (logs only)",
  off: "not configured",
} as const;

function AdminOverview() {
  const data = Route.useLoaderData();
  const day = sumSeries(data.hourly);
  const month = sumSeries(data.daily);

  const stats: Array<{ label: string; value: string; hint: string; icon: LucideIcon }> = [
    {
      label: "Messages, 24 h",
      value: formatCount(total(day)),
      hint: `${formatCount(total(month))} in 30 days`,
      icon: Send,
    },
    {
      label: "Error rate, 24 h",
      value: formatPercent(errorRate(day)),
      hint: `${formatPercent(errorRate(month))} over 30 days · transient + rejected`,
      icon: ShieldAlert,
    },
    {
      label: "Active servers, 24 h",
      value: formatCount(data.activeServers24h),
      hint: `${formatCount(data.activeServers30d)} in 30 days · ${formatCount(data.servers)} registered, ${formatCount(data.blockedServers)} blocked`,
      icon: Server,
    },
    {
      label: "Registered devices",
      value: formatCount(data.activeDevices),
      hint: `${formatCount(data.devicesSentTo30d)} sent to in 30 days`,
      icon: Smartphone,
    },
  ];

  return (
    <div className="flex flex-col gap-6">
      {data.providerState.apns !== "live" && (
        <div className="rounded-lg border border-dashed border-muted-foreground/30 bg-muted/40 p-4 text-sm">
          <strong>APNs is {PROVIDER_STATE_LABEL[data.providerState.apns]}.</strong> Set{" "}
          <code>APNS_KEY_ID</code>, <code>APNS_TEAM_ID</code> and <code>APNS_KEY_P8</code> to
          deliver to iOS devices.
        </div>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {stats.map((stat) => (
          <Card key={stat.label}>
            <CardHeader className="flex flex-row items-center justify-between pb-2">
              <CardTitle className="text-muted-foreground text-sm font-medium">{stat.label}</CardTitle>
              <stat.icon className="text-jolt-400 size-4" />
            </CardHeader>
            <CardContent>
              <p className="text-3xl font-semibold">{stat.value}</p>
              <p className="text-muted-foreground mt-1 text-xs">{stat.hint}</p>
            </CardContent>
          </Card>
        ))}
      </div>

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

      <Card>
        <CardHeader>
          <CardTitle>By provider</CardTitle>
          <CardDescription>
            APNs is {PROVIDER_STATE_LABEL[data.providerState.apns]}, FCM is{" "}
            {PROVIDER_STATE_LABEL[data.providerState.fcm]}. Attestation mode:{" "}
            <Badge variant="outline">{data.attestationMode}</Badge>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <ProviderTable label="24 h" rows={data.providers24h} />
          <ProviderTable label="30 days" rows={data.providers30d} />
        </CardContent>
      </Card>
    </div>
  );
}

function ProviderTable({
  label,
  rows,
}: {
  label: string;
  rows: Array<{ provider: string; counts: OutcomeCounts }>;
}) {
  return (
    <Table className="mb-4">
      <TableHeader>
        <TableRow>
          <TableHead>Provider, {label}</TableHead>
          <TableHead className="text-right">Messages</TableHead>
          <TableHead className="text-right">Delivered</TableHead>
          <TableHead className="text-right">Unregistered</TableHead>
          <TableHead className="text-right">Rate limited</TableHead>
          <TableHead className="text-right">Transient</TableHead>
          <TableHead className="text-right">Rejected</TableHead>
          <TableHead className="text-right">Error rate</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {rows.length === 0 ? (
          <TableRow>
            <TableCell colSpan={8} className="text-muted-foreground">
              Nothing sent.
            </TableCell>
          </TableRow>
        ) : (
          rows.map(({ provider, counts }) => (
            <TableRow key={provider}>
              {/* `none`: messages that matched no registration of the sender. */}
              <TableCell>{provider === "none" ? "no registration" : provider}</TableCell>
              <TableCell className="text-right tabular-nums">{formatCount(total(counts))}</TableCell>
              <TableCell className="text-right tabular-nums">{formatCount(counts.ok)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatCount(counts.unregistered)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatCount(counts.rate_limited)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatCount(counts.transient)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatCount(counts.rejected)}</TableCell>
              <TableCell className="text-right tabular-nums">{formatPercent(errorRate(counts))}</TableCell>
            </TableRow>
          ))
        )}
      </TableBody>
    </Table>
  );
}
