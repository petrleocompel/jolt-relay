import { createFileRoute, Link } from "@tanstack/react-router";
import { Badge } from "#/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "#/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#/components/ui/table";
import { formatAgo, formatCount } from "#/lib/format";
import { fetchServers } from "#/server/admin";

export const Route = createFileRoute("/admin/servers/")({
  loader: () => fetchServers(),
  component: AdminServers,
});

function AdminServers() {
  const servers = Route.useLoaderData();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Servers</CardTitle>
        <p className="text-muted-foreground text-sm">
          Servers register themselves. Name and URL are only known when the server opted in to
          sending them. Errors are transient and rejected messages; both counts cover 7 days.
        </p>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Server</TableHead>
              <TableHead>Version</TableHead>
              <TableHead className="text-right">Registrations</TableHead>
              <TableHead className="text-right">Sent 24 h</TableHead>
              <TableHead className="text-right">Sent 7 d</TableHead>
              <TableHead className="text-right">Errors</TableHead>
              <TableHead className="text-right">Limit hits</TableHead>
              <TableHead>Last seen</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {servers.length === 0 && (
              <TableRow>
                <TableCell colSpan={8} className="text-muted-foreground">
                  No server has registered yet.
                </TableCell>
              </TableRow>
            )}
            {servers.map((row) => (
              <TableRow key={row.id}>
                <TableCell>
                  <Link
                    to="/admin/servers/$serverId"
                    params={{ serverId: row.id }}
                    className="flex flex-col gap-0.5 hover:underline"
                  >
                    <span className="flex items-center gap-2 font-medium">
                      {row.name ?? <span className="text-muted-foreground italic">unnamed</span>}
                      {row.status === "blocked" && <Badge variant="destructive">blocked</Badge>}
                    </span>
                    <span className="text-muted-foreground font-mono text-xs">{row.id}</span>
                    {row.publicUrl && (
                      <span className="text-muted-foreground text-xs">{row.publicUrl}</span>
                    )}
                  </Link>
                </TableCell>
                <TableCell className="text-muted-foreground">{row.version ?? "—"}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCount(row.registrations)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCount(row.sent24h)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCount(row.sent7d)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCount(row.errors7d)}</TableCell>
                <TableCell className="text-right tabular-nums">{formatCount(row.limited7d)}</TableCell>
                <TableCell className="text-muted-foreground whitespace-nowrap" title={row.lastSeenAt}>
                  {formatAgo(row.lastSeenAt)}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
