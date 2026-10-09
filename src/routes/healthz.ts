import { createFileRoute } from "@tanstack/react-router";
import { sql } from "drizzle-orm";
import { json } from "#/api/http";
import { db } from "#/db";

export const Route = createFileRoute("/healthz")({
  server: {
    handlers: {
      GET: async () => {
        try {
          await db.execute(sql`select 1`);
          return json({ status: "ok", db: "up" });
        } catch {
          return json({ status: "degraded", db: "down" }, 503);
        }
      },
    },
  },
});
