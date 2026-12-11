// Request handling for the partner-report function (owner only).
// GET/POST ?env=live|test&format=json|csv with the signed-in owner's access token.

export type Mode = "test" | "live";
export type Row = Record<string, unknown>;

export interface Deps {
  /** Returns the signed-in user for an access token, or null. */
  getUser(token: string): Promise<{ email: string; verified: boolean } | null>;
  /** Lower-case emails allowed to see the report (secret OWNER_EMAILS). */
  owners: string[];
  report(mode: Mode): Promise<Row[]>;
  origins?: string[];
}

export const COLUMNS = [
  "row_type", "partner", "code", "code_status", "rate_percent", "rate_status", "currency",
  "first_paid_subscriptions", "payments_total", "taxes", "refunds_and_chargebacks", "commission_base",
  "commission", "commission_status", "renewals", "renewals_total", "paid_out",
  "adjustment_after_last_payout", "last_payout_on", "to_pay",
] as const;

/** partners.report() through a postgres.js client (used by index.ts and the tests). */
// deno-lint-ignore no-explicit-any
export function pgReport(sql: any): Deps["report"] {
  return async (mode) => await sql`select * from partners.report(${mode})`;
}

const DEFAULT_ORIGINS = ["https://hushblock.app", "https://www.hushblock.app", "https://st7mh.github.io"];

function cors(req: Request, origins: string[]) {
  const o = req.headers.get("origin") ?? "";
  const ok = origins.includes(o) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o);
  return {
    "Access-Control-Allow-Origin": ok ? o : origins[0],
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Cache-Control": "no-store",
    Vary: "Origin",
  };
}

function cell(v: unknown): string {
  if (v === null || v === undefined) return "";
  let s = v instanceof Date ? v.toISOString().slice(0, 10) : String(v);
  // Keep spreadsheet apps from treating text as a formula.
  if (/^[=+\-@\t\r]/.test(s) && !/^-?\d+(\.\d+)?$/.test(s)) s = "'" + s;
  return /[",\n\r;]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

export function toCsv(rows: Row[]): string {
  const lines = [COLUMNS.join(",")];
  for (const r of rows) lines.push(COLUMNS.map((c) => cell(r[c])).join(","));
  return "﻿" + lines.join("\r\n") + "\r\n";
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const headers = cors(req, deps.origins ?? DEFAULT_ORIGINS);
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "GET" && req.method !== "POST") {
    return Response.json({ error: "Use GET or POST" }, { status: 405, headers });
  }

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const user = token ? await deps.getUser(token).catch(() => null) : null;
  if (!user) return Response.json({ error: "Please sign in." }, { status: 401, headers });
  const email = user.email.toLowerCase();
  if (!user.verified || !deps.owners.includes(email)) {
    return Response.json({ error: "This report is for the owner only." }, { status: 403, headers });
  }

  const url = new URL(req.url);
  let params: Record<string, string> = Object.fromEntries(url.searchParams);
  if (req.method === "POST") {
    try {
      params = { ...params, ...(await req.json()) };
    } catch { /* no body */ }
  }
  const env = params.env ?? "live";
  if (env !== "live" && env !== "test") return Response.json({ error: "env must be live or test" }, { status: 400, headers });
  const mode = env as Mode;
  const rows = await deps.report(mode);

  if (params.format === "csv") {
    const day = new Date().toISOString().slice(0, 10);
    return new Response(toCsv(rows), {
      headers: {
        ...headers,
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="hushblock-partners-${mode}-${day}.csv"`,
      },
    });
  }
  return Response.json({ mode, generated_at: new Date().toISOString(), columns: COLUMNS, rows }, { headers });
}
