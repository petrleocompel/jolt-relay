import { createFileRoute } from "@tanstack/react-router";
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
import { formatCount, formatDateTime } from "#/lib/format";
import { fetchDeviceAggregates } from "#/server/admin";

export const Route = createFileRoute("/admin/devices")({
  loader: () => fetchDeviceAggregates(),
  component: AdminDevices,
});

function AdminDevices() {
  const data = Route.useLoaderData();
  const totals = data.groups.reduce(
    (sum, group) => ({
      devices: sum.devices + group.devices,
      withRegistrations: sum.withRegistrations + group.withRegistrations,
      retired: sum.retired + group.retired,
    }),
    { devices: 0, withRegistrations: 0, retired: 0 },
  );

  return (
    <div className="flex flex-col gap-6">
      <Card>
        <CardHeader>
          <CardTitle>Devices by platform, environment and attestation</CardTitle>
          <CardDescription>
            Counts only: the relay does not list devices. "Registered" devices have at least one
            live registration; "retired" ones were reported gone by their provider and are deleted
            after a week. App Attest applies to iOS only: Android registrations carry no
            attestation, so their column is empty. Attestation mode:{" "}
            <Badge variant="outline">{data.attestationMode}</Badge>
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>Platform</TableHead>
                <TableHead>Provider</TableHead>
                <TableHead>Environment</TableHead>
                <TableHead>Attestation</TableHead>
                <TableHead className="text-right">Registered</TableHead>
                <TableHead className="text-right">Retired</TableHead>
                <TableHead className="text-right">All</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.groups.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-muted-foreground">
                    No device has registered yet.
                  </TableCell>
                </TableRow>
              )}
              {data.groups.map((group) => (
                <TableRow
                  key={`${group.platform}-${group.provider}-${group.environment}-${group.attestation}`}
                >
                  <TableCell>{group.platform}</TableCell>
                  <TableCell>{group.provider}</TableCell>
                  <TableCell>{group.environment ?? "—"}</TableCell>
                  <TableCell>
                    {group.attestation ? (
                      <Badge variant={group.attestation === "failed" ? "destructive" : "outline"}>
                        {group.attestation}
                      </Badge>
                    ) : (
                      <span className="text-muted-foreground">—</span>
                    )}
                  </TableCell>
                  <TableCell className="text-right tabular-nums">{formatCount(group.withRegistrations)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCount(group.retired)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCount(group.devices)}</TableCell>
                </TableRow>
              ))}
              {data.groups.length > 1 && (
                <TableRow className="font-medium">
                  <TableCell colSpan={4}>Total</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCount(totals.withRegistrations)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCount(totals.retired)}</TableCell>
                  <TableCell className="text-right tabular-nums">{formatCount(totals.devices)}</TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>Recent attestation failures</CardTitle>
          <CardDescription>
            The latest 50 iOS devices whose last registration failed App Attest. Worth watching
            before switching <code>ATTESTATION_MODE</code> to <code>enforce</code>: every row here
            would then have been refused. Tokens are shown by their last characters only.
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Token</TableHead>
                <TableHead>Platform</TableHead>
                <TableHead>App</TableHead>
                <TableHead>Type</TableHead>
                <TableHead>Why</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.failures.length === 0 && (
                <TableRow>
                  <TableCell colSpan={6} className="text-muted-foreground">
                    None.
                  </TableCell>
                </TableRow>
              )}
              {data.failures.map((failure) => (
                <TableRow key={`${failure.tokenSuffix}-${failure.at}`}>
                  <TableCell className="text-muted-foreground whitespace-nowrap">
                    {formatDateTime(failure.at)}
                  </TableCell>
                  <TableCell className="font-mono text-xs">{failure.tokenSuffix}</TableCell>
                  <TableCell>
                    {failure.platform}
                    {failure.environment ? ` (${failure.environment})` : ""}
                  </TableCell>
                  <TableCell>{failure.appId}</TableCell>
                  <TableCell>{failure.type ?? "—"}</TableCell>
                  <TableCell className="text-muted-foreground">{failure.detail ?? "—"}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </CardContent>
      </Card>
    </div>
  );
}
