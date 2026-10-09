import { createFileRoute, Outlet } from "@tanstack/react-router";
import { LayoutDashboard, ScrollText, Server, Settings, Smartphone } from "lucide-react";
import { AppShell } from "#/components/app-shell";
import { assertAdmin } from "#/server/admin";
import type { NavItem } from "#/components/app-shell";

export const Route = createFileRoute("/admin")({
  loader: () => assertAdmin(),
  component: AdminShell,
});

const NAV: Array<NavItem> = [
  { to: "/admin", label: "Overview", icon: LayoutDashboard, exact: true },
  { to: "/admin/servers", label: "Servers", icon: Server },
  { to: "/admin/devices", label: "Devices", icon: Smartphone },
  { to: "/admin/settings", label: "Settings", icon: Settings },
  { to: "/admin/audit", label: "Audit log", icon: ScrollText },
];

function AdminShell() {
  const { email } = Route.useLoaderData();

  return (
    <AppShell nav={NAV} email={email}>
      <Outlet />
    </AppShell>
  );
}
