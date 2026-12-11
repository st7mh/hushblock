// Request handling for the partner-webhook function, kept free of Supabase specifics so
// the same code runs in the local test environment (tests/partners).
//
// 1. Check the Standard Webhooks signature with the endpoint secret.
// 2. Ignore events that cannot change a partner sale.
// 3. Re-read the payment (and its subscription) from the Dodo API: attribution, amounts,
//    refunds and chargebacks are taken from Dodo's own record, not from the webhook body.
// 4. Hand the snapshot to partners.ingest(), which dedupes by webhook-id and stores it.
// A non-2xx answer makes Dodo retry the delivery.

import { verifyWebhook, WebhookVerificationError } from "../_shared/standard-webhooks.ts";

export type Mode = "test" | "live";

export interface PaymentSnapshot {
  payment_id: string;
  business_id: string | null;
  status: string | null;
  subscription_id: string | null;
  customer: { customer_id: string | null };
  total_amount: number;
  tax: number;
  currency: string;
  created_at: string | null;
  discount_id: string | null;
  discounts: { discount_id: string; code?: string | null }[];
  refunds: { refund_id: string; amount: number | null; status: string | null }[];
  disputes: { dispute_id: string; amount: string | number | null; dispute_status: string | null }[];
}

export interface Deps {
  secret(mode: Mode): string | undefined;
  apiKey(mode: Mode): string | undefined;
  apiBase(mode: Mode): string;
  ingest(
    mode: Mode,
    webhookId: string,
    eventType: string,
    payment: PaymentSnapshot,
    productId: string | null,
  ): Promise<{ result: string }>;
  fetch?: typeof fetch;
  nowSeconds?: () => number;
  log?: (...args: unknown[]) => void;
}

/** partners.ingest() through a postgres.js client (used by index.ts and the tests). */
// deno-lint-ignore no-explicit-any
export function pgIngest(sql: any): Deps["ingest"] {
  return async (mode, webhookId, eventType, payment, productId) => {
    const [row] = await sql`
      select partners.ingest(${mode}, ${webhookId}, ${eventType}, ${sql.json(payment)}, ${productId}) as r`;
    return row.r as { result: string };
  };
}

// Events that create a sale or change its refunds / chargebacks.
const RELEVANT = /^(payment\.succeeded|refund\.(succeeded|failed)|dispute\.[a-z_]+)$/;
const MAX_BODY = 512 * 1024;

function reply(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

class DodoError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

async function dodoGet(deps: Deps, mode: Mode, path: string): Promise<Record<string, unknown>> {
  const f = deps.fetch ?? fetch;
  const r = await f(deps.apiBase(mode) + path, { headers: { Authorization: `Bearer ${deps.apiKey(mode)}` } });
  if (!r.ok) throw new DodoError(r.status, `Dodo GET ${path.split("?")[0]} -> ${r.status}`);
  return await r.json();
}

function int(v: unknown): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : 0;
}

export function snapshot(p: Record<string, unknown>): PaymentSnapshot {
  const arr = (v: unknown) => (Array.isArray(v) ? v as Record<string, unknown>[] : []);
  const customer = (p.customer ?? {}) as Record<string, unknown>;
  return {
    payment_id: String(p.payment_id ?? ""),
    business_id: (p.business_id as string) ?? null,
    status: (p.status as string) ?? null,
    subscription_id: (p.subscription_id as string) || null,
    customer: { customer_id: (customer.customer_id as string) || null },
    total_amount: int(p.total_amount),
    tax: int(p.tax ?? 0),
    currency: String(p.currency ?? ""),
    created_at: (p.created_at as string) ?? null,
    discount_id: (p.discount_id as string) || null,
    discounts: arr(p.discounts).filter((d) => d.discount_id).map((d) => ({
      discount_id: String(d.discount_id),
      code: (d.code as string) ?? null,
    })),
    refunds: arr(p.refunds).filter((x) => x.refund_id).map((x) => ({
      refund_id: String(x.refund_id),
      amount: x.amount === null || x.amount === undefined ? null : int(x.amount),
      status: (x.status as string) ?? null,
    })),
    disputes: arr(p.disputes).filter((x) => x.dispute_id).map((x) => ({
      dispute_id: String(x.dispute_id),
      amount: (x.amount as string | number) ?? null,
      dispute_status: (x.dispute_status as string) ?? null,
    })),
  };
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const log = deps.log ?? console.log;
  if (req.method !== "POST") return reply(405, { error: "Use POST" });

  const env = new URL(req.url).searchParams.get("env");
  if (env !== null && env !== "test" && env !== "live") return reply(400, { error: "env must be test or live" });
  const mode: Mode = env === "test" ? "test" : "live";

  const secret = deps.secret(mode);
  if (!secret || !deps.apiKey(mode)) {
    log(`partner-webhook: ${mode} is not configured`);
    return reply(503, { error: `${mode} webhook is not configured` });
  }

  const raw = await req.text();
  if (raw.length > MAX_BODY) return reply(413, { error: "Payload too large" });

  let webhookId: string;
  try {
    ({ id: webhookId } = await verifyWebhook(secret, raw, req.headers, deps.nowSeconds?.()));
  } catch (e) {
    if (e instanceof WebhookVerificationError) return reply(401, { error: "Invalid signature" });
    throw e;
  }

  let event: Record<string, unknown>;
  try {
    event = JSON.parse(raw);
  } catch {
    return reply(400, { error: "Body is not JSON" });
  }
  const type = String(event.type ?? "");
  const data = (event.data ?? {}) as Record<string, unknown>;
  const paymentId = typeof data.payment_id === "string" ? data.payment_id : "";
  if (!RELEVANT.test(type) || !paymentId) return reply(200, { result: "ignored", type });

  try {
    // Confirmed data: Dodo's own payment record (status, discounts, amounts, refunds, disputes).
    const payment = snapshot(await dodoGet(deps, mode, `/payments/${encodeURIComponent(paymentId)}`));
    if (payment.payment_id !== paymentId) throw new Error("Dodo returned a different payment");
    const eventBusiness = typeof event.business_id === "string" ? event.business_id : null;
    if (eventBusiness && payment.business_id && eventBusiness !== payment.business_id) {
      log(`partner-webhook: business mismatch for ${paymentId}`);
      return reply(200, { result: "ignored", reason: "business mismatch" });
    }

    let productId: string | null = null;
    if (payment.subscription_id) {
      const sub = await dodoGet(deps, mode, `/subscriptions/${encodeURIComponent(payment.subscription_id)}`);
      productId = (sub.product_id as string) ?? null;
    }

    const out = await deps.ingest(mode, webhookId, type, payment, productId);
    log(`partner-webhook: ${mode} ${type} ${paymentId} -> ${out.result}`);
    return reply(200, { result: out.result });
  } catch (e) {
    if (e instanceof DodoError && e.status === 404) {
      // Not a payment of this Dodo account/mode: nothing to record, do not retry forever.
      log(`partner-webhook: payment ${paymentId} not found in ${mode}`);
      return reply(200, { result: "payment_not_found" });
    }
    log("partner-webhook error", e instanceof Error ? e.message : e);
    return reply(500, { error: "Temporary error, please retry" });
  }
}
