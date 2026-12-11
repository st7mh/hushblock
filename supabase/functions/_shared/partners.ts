// Shared logic of the partner promo-code functions: reading Dodo objects, keeping the Dodo
// discounts and the Dodo webhook in place, and the API sync that fills the ledger.
//
// The ledger itself lives in Postgres (schema "partners", see the migration). Every amount,
// discount and refund comes from Dodo's API; webhooks only tell us when to look.

import { Dodo, DodoError, type Json, type Mode } from "./dodo.ts";
import { discountPayload } from "./discount-config.js";

// deno-lint-ignore no-explicit-any
export type Sql = any;

/** An error whose message can be shown to the owner as is. */
export class UserError extends Error {}

export const WEBHOOK_EVENTS = [
  "payment.succeeded",
  "refund.succeeded",
  "refund.failed",
  "dispute.opened",
  "dispute.challenged",
  "dispute.accepted",
  "dispute.cancelled",
  "dispute.expired",
  "dispute.won",
  "dispute.lost",
  "subscription.active",
  "subscription.renewed",
  "subscription.updated",
  "subscription.on_hold",
  "subscription.paused",
  "subscription.unpaused",
  "subscription.past_due",
  "subscription.cancelled",
  "subscription.failed",
  "subscription.expired",
  "subscription.plan_changed",
];

const enc = encodeURIComponent;

function int(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

/** The parts of a Dodo payment the ledger needs. */
export function snapshot(p: Json) {
  const arr = (v: unknown) => (Array.isArray(v) ? v as Json[] : []);
  const customer = p?.customer ?? {};
  return {
    payment_id: String(p?.payment_id ?? ""),
    business_id: p?.business_id ?? null,
    status: p?.status ?? null,
    subscription_id: p?.subscription_id || null,
    customer: { customer_id: customer.customer_id || null },
    total_amount: int(p?.total_amount),
    tax: int(p?.tax ?? 0),
    currency: String(p?.currency ?? ""),
    created_at: p?.created_at ?? null,
    discount_id: p?.discount_id || null,
    discounts: arr(p?.discounts).filter((d) => d?.discount_id).map((d) => ({ discount_id: String(d.discount_id), code: d.code ?? null })),
    refunds: arr(p?.refunds).filter((x) => x?.refund_id).map((x) => ({
      refund_id: String(x.refund_id),
      amount: x.amount === null || x.amount === undefined ? null : int(x.amount),
      status: x.status ?? null,
    })),
    disputes: arr(p?.disputes).filter((x) => x?.dispute_id).map((x) => ({
      dispute_id: String(x.dispute_id),
      amount: x.amount ?? null,
      dispute_status: x.dispute_status ?? null,
    })),
  };
}
export type PaymentSnapshot = ReturnType<typeof snapshot>;

/** The parts of a Dodo subscription the ledger needs. */
export function subSnapshot(s: Json) {
  return {
    subscription_id: String(s?.subscription_id ?? ""),
    product_id: s?.product_id ?? null,
    status: s?.status ?? null,
    cancel_at_next_billing_date: typeof s?.cancel_at_next_billing_date === "boolean" ? s.cancel_at_next_billing_date : null,
    next_billing_date: s?.next_billing_date ?? null,
  };
}
export type SubscriptionSnapshot = ReturnType<typeof subSnapshot>;

// ---------------------------------------------------------------- discounts

function discountProblems(d: Json, want: Json): string[] {
  const p: string[] = [];
  if (d?.type !== want.type || Number(d?.amount) !== want.amount) p.push("размер скидки");
  const got = [...(Array.isArray(d?.restricted_to) ? d.restricted_to : [])].sort();
  if (JSON.stringify(got) !== JSON.stringify(want.restricted_to)) p.push("продукт");
  if (d?.subscription_cycles !== want.subscription_cycles) p.push("число месяцев");
  if (d?.per_customer_usage_limit !== want.per_customer_usage_limit) p.push("лимит на покупателя");
  return p;
}

/** Makes sure the code exists in Dodo with our settings and stores its discount ID. Idempotent. */
export async function ensureDiscount(sql: Sql, dodo: Dodo, mode: Mode, code: string) {
  const [s] = await sql`select monthly_product_id from partners.settings where mode = ${mode}`;
  if (!s?.monthly_product_id) throw new UserError("Не указан продукт Monthly Pro в настройках");
  const want = discountPayload(code, s.monthly_product_id);
  let d: Json;
  let created = false;
  try {
    d = await dodo.get(`/discounts/code/${enc(code)}`);
  } catch (e) {
    if (!(e instanceof DodoError && e.status === 404)) throw e;
    d = await dodo.post("/discounts", want);
    created = true;
  }
  if (discountProblems(d, want).length) {
    // A code with this name already exists in Dodo: bring it to the partner settings.
    d = await dodo.patch(`/discounts/${enc(d.discount_id)}`, {
      type: want.type,
      amount: want.amount,
      restricted_to: want.restricted_to,
      subscription_cycles: want.subscription_cycles,
      per_customer_usage_limit: want.per_customer_usage_limit,
    });
    const left = discountProblems(d, want);
    if (left.length) throw new UserError(`В Dodo уже есть код ${code} с другими настройками: ${left.join(", ")}`);
  }
  await sql`select partners.set_discount(${mode}, ${code}, ${d.discount_id}, ${d.times_used ?? null})`;
  return { discount_id: String(d.discount_id), created };
}

// ---------------------------------------------------------------- webhook

const secretName = (mode: Mode) => `hushblock_partner_webhook_${mode}`;
const secretCache = new Map<Mode, { value: string | undefined; at: number }>();

/** The webhook signing secret: an env secret if set, else the one stored in Supabase Vault. */
export async function webhookSecret(sql: Sql, mode: Mode, env: (name: string) => string | undefined): Promise<string | undefined> {
  const fromEnv = env(mode === "test" ? "DODO_TEST_WEBHOOK_SECRET" : "DODO_WEBHOOK_SECRET");
  if (fromEnv) return fromEnv;
  const hit = secretCache.get(mode);
  if (hit && Date.now() - hit.at < 5 * 60_000) return hit.value;
  const [row] = await sql`select decrypted_secret from vault.decrypted_secrets where name = ${secretName(mode)} limit 1`;
  const value = row?.decrypted_secret || undefined;
  secretCache.set(mode, { value, at: Date.now() });
  return value;
}

/** Creates (or finds) the Dodo webhook that points at partner-webhook and keeps its signing
 *  secret in Supabase Vault. The secret never leaves the server. Idempotent. */
export async function ensureWebhook(sql: Sql, dodo: Dodo, mode: Mode, url: string) {
  const [st] = await sql`select webhook_id from partners.settings where mode = ${mode}`;
  const [sec] = await sql`select id from vault.secrets where name = ${secretName(mode)} limit 1`;
  if (st?.webhook_id && sec) return { webhook_id: String(st.webhook_id), created: false };

  let id: string | null = null;
  let iterator: string | null = null;
  for (let i = 0; i < 20 && !id; i++) {
    const r: Json = await dodo.get(`/webhooks?limit=100${iterator ? `&iterator=${enc(iterator)}` : ""}`);
    for (const w of Array.isArray(r?.data) ? r.data : []) if (w?.url === url) id = String(w.id);
    if (r?.done || !r?.iterator) break;
    iterator = r.iterator;
  }
  let created = false;
  if (!id) {
    const w = await dodo.post("/webhooks", {
      url,
      description: "Hushblock partner promo codes",
      filter_types: WEBHOOK_EVENTS,
    });
    id = String(w.id);
    created = true;
  }
  const key: Json = await dodo.get(`/webhooks/${enc(id)}/secret`);
  if (!key?.secret) throw new Error("Dodo did not return a signing secret");
  if (sec) await sql`select vault.update_secret(${sec.id}, ${key.secret})`;
  else await sql`select vault.create_secret(${key.secret}, ${secretName(mode)}, 'Dodo webhook signing secret (partner codes)')`;
  await sql`update partners.settings set webhook_id = ${id}, updated_at = now() where mode = ${mode}`;
  secretCache.delete(mode);
  return { webhook_id: id, created };
}

// ---------------------------------------------------------------- sync

export interface SyncResult {
  ok: boolean;
  complete: boolean;
  payments_seen: number;
  payments_read: number;
  recorded: Record<string, number>;
  refunds_checked: number;
  disputes_checked: number;
  subscriptions_checked: number;
  codes_checked: number;
  error?: string;
}

const OVERLAP_MS = 10 * 60_000;
const FINAL_DISPUTES = ["dispute_won", "dispute_lost", "dispute_accepted", "dispute_cancelled", "dispute_expired"];

/** Reads new payments, refunds, disputes, subscription statuses and code usage from Dodo
 *  and records partner sales. Safe to run often: everything is idempotent. */
export async function syncFromDodo(sql: Sql, dodo: Dodo, mode: Mode, budgetMs = 20_000): Promise<SyncResult> {
  const started = Date.now();
  const over = () => Date.now() - started > budgetMs;
  const out: SyncResult = {
    ok: true, complete: true, payments_seen: 0, payments_read: 0, recorded: {},
    refunds_checked: 0, disputes_checked: 0, subscriptions_checked: 0, codes_checked: 0,
  };
  const [st] = await sql`select * from partners.sync_state where mode = ${mode}`;
  const iso = (d: Date | string) => new Date(d).toISOString();
  const since = (d: Date | string) => iso(new Date(new Date(d).getTime() - OVERLAP_MS));

  async function record(paymentId: string) {
    const p = snapshot(await dodo.get(`/payments/${enc(paymentId)}`));
    out.payments_read++;
    let sub = null;
    if (p.subscription_id) sub = subSnapshot(await dodo.get(`/subscriptions/${enc(p.subscription_id)}`));
    const [row] = await sql`select partners.upsert_payment(${mode}, ${sql.json(p)}, ${sub ? sql.json(sub) : null}) as r`;
    const result = String(row.r?.result ?? "unknown");
    out.recorded[result] = (out.recorded[result] ?? 0) + 1;
  }
  async function tracked(paymentId: string) {
    const r = await sql`select 1 from partners.payments where mode = ${mode} and payment_id = ${paymentId}`;
    return r.length > 0;
  }

  try {
    // 1. New payments. Partner codes only work on subscriptions, so other payments are skipped.
    const pays = await dodo.listAll(`/payments?status=succeeded&created_at_gte=${enc(since(st.payments_since))}`);
    if (!pays.complete) out.complete = false;
    pays.items.sort((a: Json, b: Json) => Date.parse(a.created_at) - Date.parse(b.created_at));
    let cursor = new Date(st.payments_since);
    for (const it of pays.items) {
      if (over()) { out.complete = false; break; }
      out.payments_seen++;
      if (it?.subscription_id) {
        const known = await tracked(it.payment_id);
        if (!known || it.refund_status || it.dispute_status) {
          const subTracked = await sql`select 1 from partners.subscriptions where mode = ${mode} and subscription_id = ${it.subscription_id}`;
          if (!known && !subTracked.length) {
            // Unknown subscription: only its first payment can carry a partner discount.
            const p = snapshot(await dodo.get(`/payments/${enc(it.payment_id)}`));
            out.payments_read++;
            if (p.discounts.length || p.discount_id) {
              const sub = subSnapshot(await dodo.get(`/subscriptions/${enc(p.subscription_id!)}`));
              const [row] = await sql`select partners.upsert_payment(${mode}, ${sql.json(p)}, ${sql.json(sub)}) as r`;
              const result = String(row.r?.result ?? "unknown");
              out.recorded[result] = (out.recorded[result] ?? 0) + 1;
            }
          } else {
            await record(it.payment_id);
          }
        }
      }
      const t = new Date(it.created_at);
      if (t > cursor) cursor = t;
    }
    await sql`update partners.sync_state set payments_since = ${cursor} where mode = ${mode}`;

    // 2. Refunds of partner payments.
    if (!over()) {
      const refs = await dodo.listAll(`/refunds?created_at_gte=${enc(since(st.refunds_since))}`);
      let rc = new Date(st.refunds_since);
      for (const it of refs.items) {
        if (over()) { out.complete = false; break; }
        if (it?.payment_id && await tracked(it.payment_id)) {
          await record(it.payment_id);
          out.refunds_checked++;
        }
        const t = new Date(it.created_at);
        if (t > rc) rc = t;
      }
      await sql`update partners.sync_state set refunds_since = ${rc} where mode = ${mode}`;
    }

    // 3. Disputes: new ones, and open ones whose outcome may have changed.
    if (!over()) {
      const dis = await dodo.listAll(`/disputes?created_at_gte=${enc(since(st.disputes_since))}`);
      const ids = new Set<string>();
      let dc = new Date(st.disputes_since);
      for (const it of dis.items) {
        if (it?.payment_id && await tracked(it.payment_id)) ids.add(it.payment_id);
        const t = new Date(it.created_at);
        if (t > dc) dc = t;
      }
      const open = await sql`select distinct payment_id from partners.adjustments
        where mode = ${mode} and kind = 'dispute' and not (coalesce(status, '') = any(${FINAL_DISPUTES}))`;
      for (const r of open) ids.add(r.payment_id);
      for (const id of ids) {
        if (over()) { out.complete = false; break; }
        await record(id);
        out.disputes_checked++;
      }
      await sql`update partners.sync_state set disputes_since = ${dc} where mode = ${mode}`;
    }

    // 4. Subscription statuses (active / cancelled …), at most every 6 hours each.
    if (!over()) {
      const subs = await sql`select subscription_id from partners.subscriptions
        where mode = ${mode} and (checked_at is null or checked_at < now() - interval '6 hours')
          and coalesce(status, '') not in ('cancelled', 'expired', 'failed')
        order by checked_at nulls first limit 100`;
      for (const s of subs) {
        if (over()) { out.complete = false; break; }
        const sub = subSnapshot(await dodo.get(`/subscriptions/${enc(s.subscription_id)}`));
        await sql`select partners.update_subscription(${mode}, ${sql.json(sub)})`;
        out.subscriptions_checked++;
      }
    }

    // 5. How many times Dodo counted each code; adopt codes created by hand in Dodo.
    if (!over()) {
      const ds = await dodo.listAll(`/discounts?code=${enc("HB-")}`, 10);
      const ours = new Set((await sql`select code from partners.codes where status in ('reserved', 'assigned')`).map((r: Json) => r.code));
      for (const d of ds.items) {
        const code = String(d?.code ?? "").toUpperCase();
        if (!ours.has(code)) continue;
        await sql`select partners.set_discount(${mode}, ${code}, ${d.discount_id}, ${d.times_used ?? null})`;
        out.codes_checked++;
      }
    }
  } catch (e) {
    out.ok = false;
    out.error = e instanceof Error ? e.message : String(e);
  }

  await sql`update partners.sync_state set last_run_at = now(), last_ok = ${out.ok},
    last_message = ${out.ok ? (out.complete ? "ok" : "partial") : out.error ?? "error"} where mode = ${mode}`;
  return out;
}
