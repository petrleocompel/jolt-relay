import { Link, useRouter, useRouterState } from "@tanstack/react-router";
import { LogOut } from "lucide-react";
import type { LucideIcon } from "lucide-react";
import { authClient } from "#/auth/client";
import { JoltMark } from "#/components/jolt-mark";
import { Badge } from "#/components/ui/badge";
import { Button } from "#/components/ui/button";
import {
  Sidebar,
  SidebarContent,
  SidebarFooter,
  SidebarGroup,
  SidebarHeader,
  SidebarInset,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarProvider,
  SidebarTrigger,
} from "#/components/ui/sidebar";

type NavItem = {
  to: string;
  label: string;
  icon: LucideIcon;
  exact?: boolean;
};

function AppShell({
  nav,
  email,
  children,
}: {
  nav: Array<NavItem>;
  email: string;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const pathname = useRouterState({ select: (state) => state.location.pathname });
  const activeItem = nav.find((item) =>
    item.exact ? pathname === item.to : pathname.startsWith(item.to),
  );

  return (
    <SidebarProvider>
      <Sidebar>
        <SidebarHeader>
          <Link to="/admin" className="flex items-center gap-2 px-1 py-1">
            <JoltMark className="size-5" />
            <span className="font-semibold tracking-tight">Jolt Relay</span>
            <Badge variant="outline" className="ml-auto border-jolt-400/30 text-jolt-300">
              Admin
            </Badge>
          </Link>
        </SidebarHeader>
        <SidebarContent>
          <SidebarGroup>
            <SidebarMenu>
              {nav.map((item) => (
                <SidebarMenuItem key={item.to}>
                  <SidebarMenuButton asChild>
                    <Link
                      to={item.to}
                      activeOptions={{ exact: Boolean(item.exact) }}
                      activeProps={{
                        className: "bg-sidebar-accent text-sidebar-foreground",
                      }}
                    >
                      <item.icon />
                      {item.label}
                    </Link>
                  </SidebarMenuButton>
                </SidebarMenuItem>
              ))}
            </SidebarMenu>
          </SidebarGroup>
        </SidebarContent>
        <SidebarFooter>
          <div className="flex items-center gap-2 px-1">
            <span className="min-w-0 flex-1 truncate text-xs text-sidebar-foreground/60">{email}</span>
            <Button
              size="icon"
              variant="ghost"
              aria-label="Log out"
              onClick={async () => {
                await authClient.signOut();
                await router.navigate({ to: "/login" });
              }}
            >
              <LogOut />
            </Button>
          </div>
        </SidebarFooter>
      </Sidebar>
      <SidebarInset>
        <header className="flex items-center gap-3 border-b border-border px-4 py-3 sm:px-6">
          <SidebarTrigger />
          <p className="text-xs text-muted-foreground">Admin</p>
          <span className="text-muted-foreground/40">/</span>
          <h1 className="text-sm font-semibold text-foreground">{activeItem?.label ?? "Admin"}</h1>
        </header>
        <main className="flex-1 p-4 sm:p-6">{children}</main>
      </SidebarInset>
    </SidebarProvider>
  );
}

export { AppShell };
export type { NavItem };
