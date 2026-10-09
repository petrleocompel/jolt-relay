import { z } from "zod";

/**
 * An error with a contract-defined status and the `Error` body,
 * `{ "error": "<code>", "message": "…" }`. `code` is what clients branch on;
 * `message` is for people reading logs.
 */
export class RelayError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message?: string,
    /** Extra response headers, e.g. `Retry-After` on a 429. */
    readonly headers?: Record<string, string>,
  ) {
    super(message ?? code);
    this.name = "RelayError";
  }

  static unauthorized(message: string) {
    return new RelayError(401, "unauthorized", message);
  }
  static serverBlocked() {
    return new RelayError(403, "server_blocked", "This server is blocked by the relay operator.");
  }
  static unknownServer() {
    return new RelayError(404, "unknown_server", "Register with POST /v1/servers first.");
  }
}

export function json(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "cache-control": "no-store", ...headers },
  });
}

export function noContent(): Response {
  return new Response(null, { status: 204 });
}

export function errorResponse(error: unknown): Response {
  if (error instanceof RelayError) {
    return json({ error: error.code, message: error.message }, error.status, error.headers);
  }
  if (error instanceof z.ZodError) {
    const first = error.issues[0];
    const path = first?.path.join(".");
    return json(
      {
        error: "invalid_request",
        message: path ? `${path}: ${first?.message}` : (first?.message ?? "Invalid request."),
      },
      422,
    );
  }
  console.error("[api] unhandled", error);
  return json({ error: "internal_error", message: "Internal server error." }, 500);
}

/**
 * Wraps a route handler so thrown RelayError/ZodError become contract-shaped
 * responses. Path params arrive on the handler context.
 */
export function handler(
  fn: (request: Request, params: Record<string, string>) => Promise<Response>,
) {
  return async (ctx: {
    request: Request;
    params?: Record<string, string>;
  }): Promise<Response> => {
    try {
      return await fn(ctx.request, ctx.params ?? {});
    } catch (error) {
      return errorResponse(error);
    }
  };
}

export function bearerToken(request: Request): string | null {
  const header = request.headers.get("authorization");
  if (!header) return null;
  const [scheme, ...rest] = header.split(" ");
  if (scheme?.toLowerCase() !== "bearer") return null;
  return rest.join(" ").trim() || null;
}

/** Large enough for 100 messages at the envelope cap, with room for JSON overhead. */
export const MAX_BODY_BYTES = 1024 * 1024;

/**
 * Reads and validates a JSON body: 413 past `maxBytes`, 400 for anything
 * that is not JSON, 422 when it does not match `schema`.
 */
export async function parseBody<T extends z.ZodType>(
  request: Request,
  schema: T,
  maxBytes = 64 * 1024,
): Promise<z.infer<T>> {
  const declared = Number(request.headers.get("content-length") ?? 0);
  if (declared > maxBytes) throw new RelayError(413, "payload_too_large");
  const text = await request.text();
  if (Buffer.byteLength(text) > maxBytes) throw new RelayError(413, "payload_too_large");
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new RelayError(400, "invalid_json", "Body must be valid JSON.");
  }
  return schema.parse(raw);
}
