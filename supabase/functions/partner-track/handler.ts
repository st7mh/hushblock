// Request handling for the partner-track function (public, no personal data).
// The website calls it once per browser per day when someone arrives through a partner link
// (hushblock.app/?code=HB-NAME-20), and when that visitor clicks "Get Pro monthly".
// Only the code and the day are counted: no IP address, no cookie, no user ID.

import type { Sql } from "../_shared/partners.ts";

export interface TrackDeps {
  track(code: string, event: "visit" | "checkout"): Promise<boolean>;
  origins?: string[];
}

const DEFAULT_ORIGINS = ["https://hushblock.app", "https://www.hushblock.app", "https://st7mh.github.io"];
const CODE = /^HB-[A-Z0-9]{2,10}-20$/;

export function pgTrack(sql: Sql): TrackDeps["track"] {
  return async (code, event) => {
    const [row] = await sql`select partners.track(${code}, ${event}) as ok`;
    return row.ok === true;
  };
}

export async function handle(req: Request, deps: TrackDeps): Promise<Response> {
  const origins = deps.origins ?? DEFAULT_ORIGINS;
  const origin = req.headers.get("origin") ?? "";
  const allowed = origins.includes(origin) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(origin);
  const headers = {
    "Access-Control-Allow-Origin": allowed ? origin : origins[0],
    "Access-Control-Allow-Headers": "content-type, apikey, authorization, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    Vary: "Origin",
  };
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return new Response(null, { status: 405, headers });
  // Count only visits that come from the website itself.
  if (!allowed) return new Response(null, { status: 204, headers });

  let body: Record<string, unknown> = {};
  try {
    const text = await req.text();
    if (text.length > 512) return new Response(null, { status: 413, headers });
    body = JSON.parse(text);
  } catch {
    return new Response(null, { status: 400, headers });
  }
  const code = String(body.code ?? "").trim().toUpperCase();
  const event = body.event === "checkout" ? "checkout" : body.event === "visit" ? "visit" : null;
  if (!event || !CODE.test(code) || code.length > 16) return new Response(null, { status: 204, headers });
  try {
    await deps.track(code, event);
  } catch (e) {
    console.error("partner-track", e instanceof Error ? e.message : e);
  }
  return new Response(null, { status: 204, headers });
}
