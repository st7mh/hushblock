// Request handling for the partner-admin function (owner only).
// POST JSON {action, ...} with the signed-in owner's access token.
//
//   overview  {mode?, refresh?}        – everything the admin panel shows; first connects Dodo
//                                       (webhook + discounts for codes in use) and syncs if stale
//   sync      {mode?}                  – read new payments / refunds / disputes from Dodo now
//   add_code  {partner, contact?, rate_percent?, agreed?, code?} – give a code to a blogger
//   activate  {code}                   – create the code in Dodo (if it is not there yet)
//   set_rate  {code, rate_percent, agreed}
//   payout    {partner, paid_on, amount, currency, note?}
//   csv       {mode?}                  – the partner report as CSV

import { Dodo, DodoError, type Mode } from "../_shared/dodo.ts";
import { ensureDiscount, ensureWebhook, type Sql, syncFromDodo, UserError } from "../_shared/partners.ts";

export interface AdminDeps {
  getUser(token: string): Promise<{ email: string; verified: boolean } | null>;
  owners: string[];
  sql: Sql;
  dodo(mode: Mode): Dodo | null;
  webhookUrl(mode: Mode): string;
  siteUrl?: string;
  origins?: string[];
  syncEveryMs?: number;
  log?: (...args: unknown[]) => void;
}

export const CSV_COLUMNS = [
  "row_type", "partner", "code", "code_status", "rate_percent", "rate_status", "currency",
  "first_paid_subscriptions", "payments_total", "taxes", "refunds_and_chargebacks", "commission_base",
  "commission", "commission_status", "renewals", "renewals_total", "paid_out",
  "adjustment_after_last_payout", "last_payout_on", "to_pay",
] as const;

const DEFAULT_ORIGINS = ["https://hushblock.app", "https://www.hushblock.app", "https://st7mh.github.io"];

function cors(req: Request, origins: string[]) {
  const o = req.headers.get("origin") ?? "";
  const ok = origins.includes(o) || /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?$/.test(o);
  return {
    "Access-Control-Allow-Origin": ok ? o : origins[0],
    "Access-Control-Allow-Headers": "authorization, content-type, apikey, x-client-info",
    "Access-Control-Allow-Methods": "POST, OPTIONS",
    "Access-Control-Expose-Headers": "Content-Disposition",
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

export function toCsv(rows: Record<string, unknown>[]): string {
  const lines = [CSV_COLUMNS.join(",")];
  for (const r of rows) lines.push(CSV_COLUMNS.map((c) => cell(r[c])).join(","));
  return "﻿" + lines.join("\r\n") + "\r\n";
}

function message(e: unknown): string {
  if (e instanceof DodoError) {
    const b = e.body as Record<string, unknown> | null;
    const detail = b && typeof b === "object" ? String(b.message ?? b.error ?? b.code ?? "") : "";
    return `Dodo ответил ошибкой ${e.status}${detail ? `: ${detail}` : ""}`;
  }
  return e instanceof Error ? e.message : String(e);
}

/** Connects Dodo: the webhook and the discounts of every code that is in use. Idempotent. */
async function connect(deps: AdminDeps, dodo: Dodo, mode: Mode) {
  const sql = deps.sql;
  const out = { webhook: "", activated: [] as string[], errors: [] as string[] };
  try {
    out.webhook = (await ensureWebhook(sql, dodo, mode, deps.webhookUrl(mode))).created ? "created" : "ok";
  } catch (e) {
    out.errors.push(`Вебхук Dodo: ${message(e)}`);
  }
  const missing = mode === "live"
    ? await sql`select code from partners.codes where status in ('reserved', 'assigned') and discount_id_live is null order by code`
    : await sql`select code from partners.codes where status in ('reserved', 'assigned') and discount_id_test is null order by code`;
  for (const { code } of missing) {
    try {
      await ensureDiscount(sql, dodo, mode, code);
      out.activated.push(code);
    } catch (e) {
      out.errors.push(`${code}: ${message(e)}`);
    }
  }
  return out;
}

async function overview(deps: AdminDeps, mode: Mode) {
  const [row] = await deps.sql`select partners.overview(${mode}) as o`;
  return row.o;
}

export async function handle(req: Request, deps: AdminDeps): Promise<Response> {
  const headers = cors(req, deps.origins ?? DEFAULT_ORIGINS);
  const json = (body: unknown, status = 200) => Response.json(body, { status, headers });
  if (req.method === "OPTIONS") return new Response("ok", { headers });
  if (req.method !== "POST") return json({ error: "Use POST" }, 405);

  const token = (req.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const user = token ? await deps.getUser(token).catch(() => null) : null;
  if (!user) return json({ error: "Войдите в аккаунт." }, 401);
  if (!user.verified || !deps.owners.includes(user.email.toLowerCase())) {
    return json({ error: "Эта панель доступна только владельцу." }, 403);
  }

  let body: Record<string, unknown> = {};
  try {
    body = await req.json();
  } catch { /* empty body */ }
  const action = String(body.action ?? "overview");
  const mode: Mode = body.mode === "test" ? "test" : "live";
  const sql = deps.sql;
  const dodo = deps.dodo(mode);
  const site = deps.siteUrl ?? "https://hushblock.app";

  try {
    switch (action) {
      case "overview": {
        let connected = null;
        let sync = null;
        if (dodo) {
          connected = await connect(deps, dodo, mode);
          const [st] = await sql`select last_run_at from partners.sync_state where mode = ${mode}`;
          const stale = !st?.last_run_at || Date.now() - new Date(st.last_run_at).getTime() > (deps.syncEveryMs ?? 10 * 60_000);
          if (body.refresh === true || stale) sync = await syncFromDodo(sql, dodo, mode, 15_000);
        }
        return json({ ...(await overview(deps, mode)), dodo_connected: !!dodo, connect: connected, sync_result: sync, owner: user.email, site });
      }
      case "sync": {
        if (!dodo) return json({ error: "Ключ Dodo для этого режима не настроен" }, 400);
        const sync = await syncFromDodo(sql, dodo, mode, 25_000);
        return json({ ...(await overview(deps, mode)), dodo_connected: true, sync_result: sync, owner: user.email, site });
      }
      case "add_code": {
        const rate = body.rate_percent === undefined || body.rate_percent === "" ? 30 : Number(body.rate_percent);
        if (!Number.isFinite(rate)) throw new UserError("Ставка должна быть числом");
        // In FROM, so the function runs exactly once ("select (f()).*" would call it once per column).
        const [r] = await sql`select c.code from partners.add_code(${String(body.partner ?? "")}, ${body.contact ? String(body.contact) : null},
          ${Math.round(rate * 100)}, ${body.agreed === true}, ${body.code ? String(body.code) : null}) as c`;
        let active = false;
        let warning: string | null = null;
        if (dodo) {
          try {
            await ensureDiscount(sql, dodo, mode, r.code);
            active = true;
          } catch (e) {
            warning = `Код сохранён, но в Dodo не создан: ${message(e)}. Нажмите «Активировать» у этого кода.`;
          }
        } else {
          warning = "Ключ Dodo не настроен — код сохранён, но в Dodo пока не создан.";
        }
        return json({ code: r.code, partner: String(body.partner ?? "").trim(), active_in_dodo: active, warning, link: `${site}/?code=${r.code}` });
      }
      case "activate": {
        if (!dodo) return json({ error: "Ключ Dodo для этого режима не настроен" }, 400);
        const code = String(body.code ?? "").toUpperCase().trim();
        const [c] = await sql`select status from partners.codes where code = ${code}`;
        if (!c) throw new UserError("Нет такого кода");
        if (c.status !== "reserved" && c.status !== "assigned") throw new UserError("Сначала выдайте код партнёру");
        const d = await ensureDiscount(sql, dodo, mode, code);
        return json({ code, discount_id: d.discount_id, created: d.created });
      }
      case "set_rate": {
        const rate = Number(body.rate_percent);
        if (!Number.isFinite(rate)) throw new UserError("Ставка должна быть числом");
        await sql`select partners.set_rate(${String(body.code ?? "")}, ${Math.round(rate * 100)}, ${body.agreed === true})`;
        return json({ ok: true });
      }
      case "payout": {
        const amount = Number(String(body.amount ?? "").replace(",", "."));
        if (!Number.isFinite(amount)) throw new UserError("Сумма должна быть числом");
        const paidOn = String(body.paid_on ?? "");
        if (!/^\d{4}-\d{2}-\d{2}$/.test(paidOn)) throw new UserError("Дата выплаты в формате ГГГГ-ММ-ДД");
        await sql`select partners.record_payout(${String(body.partner ?? "")}, ${paidOn}::date, ${amount},
          ${String(body.currency ?? "")}, ${body.note ? String(body.note) : null}, ${mode})`;
        return json({ ok: true });
      }
      case "csv": {
        const rows = await sql`select * from partners.report(${mode})`;
        const day = new Date().toISOString().slice(0, 10);
        return new Response(toCsv(rows), {
          headers: {
            ...headers,
            "Content-Type": "text/csv; charset=utf-8",
            "Content-Disposition": `attachment; filename="hushblock-partners-${mode}-${day}.csv"`,
          },
        });
      }
      default:
        return json({ error: "Неизвестное действие" }, 400);
    }
  } catch (e) {
    // Messages raised by the partners.* functions and UserError are written for the owner.
    const pg = (e as { code?: string })?.code === "P0001";
    if (pg || e instanceof UserError) return json({ error: message(e) }, 400);
    if (e instanceof DodoError) return json({ error: message(e) }, 502);
    (deps.log ?? console.error)("partner-admin error", message(e));
    return json({ error: "Что-то пошло не так. Попробуйте ещё раз через минуту." }, 500);
  }
}
