import { createFileRoute, Link } from "@tanstack/react-router";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "#/components/ui/card";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "#/components/ui/table";
import { formatDateTime } from "#/lib/format";
import { fetchAuditLog } from "#/server/admin";

export const Route = createFileRoute("/admin/audit")({
  loader: () => fetchAuditLog(),
  component: AdminAudit,
});

function AdminAudit() {
  const entries = Route.useLoaderData();

  return (
    <Card>
      <CardHeader>
        <CardTitle>Audit log</CardTitle>
        <CardDescription>
          Every change made in this admin UI, newest first (the latest 300).
        </CardDescription>
      </CardHeader>
      <CardContent>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>When</TableHead>
              <TableHead>Who</TableHead>
              <TableHead>Action</TableHead>
              <TableHead>Target</TableHead>
              <TableHead>Detail</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.length === 0 && (
              <TableRow>
                <TableCell colSpan={5} className="text-muted-foreground">
                  Nothing has been changed yet.
                </TableCell>
              </TableRow>
            )}
            {entries.map((entry) => (
              <TableRow key={entry.id}>
                <TableCell className="text-muted-foreground whitespace-nowrap">
                  {formatDateTime(entry.at)}
                </TableCell>
                <TableCell>{entry.adminEmail}</TableCell>
                <TableCell className="font-medium">{entry.action}</TableCell>
                <TableCell>
                  {entry.targetType === "server" && entry.targetId ? (
                    <Link
                      to="/admin/servers/$serverId"
                      params={{ serverId: entry.targetId }}
                      className="font-mono text-xs hover:underline"
                    >
                      {entry.targetId}
                    </Link>
                  ) : (
                    entry.targetType
                  )}
                </TableCell>
                <TableCell>
                  {entry.detail && (
                    <code className="text-muted-foreground text-xs break-all">{entry.detail}</code>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </CardContent>
    </Card>
  );
}
