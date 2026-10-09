import { createFileRoute, Link } from "@tanstack/react-router";
import { JoltMark } from "#/components/jolt-mark";
import { Button } from "#/components/ui/button";

export const Route = createFileRoute("/")({ component: Home });

function Home() {
  return (
    <main className="brand-glow flex min-h-screen flex-col items-center justify-center p-8">
      <div className="flex w-full max-w-xl flex-col items-center gap-6 text-center">
        <JoltMark className="size-10" />
        <div>
          <h1 className="text-4xl font-bold tracking-tight">Jolt Relay</h1>
          <p className="text-muted-foreground mt-3 text-lg">
            Delivers end-to-end encrypted pushes from self-hosted Jolt servers to the Jolt apps.
            It cannot read them.
          </p>
        </div>

        <Button asChild variant="outline">
          <Link to="/admin">Operator sign-in</Link>
        </Button>

        <p className="text-muted-foreground text-sm">
          API contract:{" "}
          <a href="/openapi.yaml" className="text-foreground underline underline-offset-4">
            <code>openapi.yaml</code>
          </a>{" "}
          — served under <code className="text-foreground">/v1</code>.
        </p>
      </div>
    </main>
  );
}
