// Request handling for the partner-webhook function, kept free of Supabase specifics so
// the same code runs in the local test environment (tests/partners).
//
// 1. Check the Standard Webhooks signature with the endpoint's signing secret.
// 2. Ignore events that cannot change a partner sale.
// 3. Re-read the payment / subscription from the Dodo API: attribution, amounts, refunds and
//    chargebacks are taken from Dodo's own record, not from the webhook body.
// 4. Hand the snapshot to partners.ingest(), which drops repeated deliveries by webhook-id.
// A non-2xx answer makes Dodo retry the delivery.

import { verifyWebhook, WebhookVerificationError } from "../_shared/standard-webhooks.ts";
import { Dodo, DodoError, type Mode } from "../_shared/dodo.ts";
import { type PaymentSnapshot, type Sql, snapshot, type SubscriptionSnapshot, subSnapshot } from "../_shared/partners.ts";

export type { Mode };

export interface Deps {
  secret(mode: Mode): Promise<string | undefined> | string | undefined;
  dodo(mode: Mode): Dodo | null;
  ingest(
    mode: Mode,
    webhookId: string,
    eventType: string,
    payment: PaymentSnapshot | null,
    subscription: SubscriptionSnapshot | null,
  ): Promise<{ result: string }>;
  nowSeconds?: () => number;
  log?: (...args: unknown[]) => void;
}

/** partners.ingest() through a postgres.js client (used by index.ts and the tests). */
export function pgIngest(sql: Sql): Deps["ingest"] {
  return async (mode, webhookId, eventType, payment, subscription) => {
    const [row] = await sql`
      select partners.ingest(${mode}, ${webhookId}, ${eventType},
        ${payment ? sql.json(payment) : null}, ${subscription ? sql.json(subscription) : null}) as r`;
    return row.r as { result: string };
  };
}

// Events that create a sale, change its refunds / chargebacks, or change a subscription.
const PAYMENT_EVENTS = /^(payment\.succeeded|refund\.(succeeded|failed)|dispute\.[a-z_]+)$/;
const SUBSCRIPTION_EVENTS = /^subscription\.[a-z_]+$/;
const MAX_BODY = 512 * 1024;

function reply(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });
}

export async function handle(req: Request, deps: Deps): Promise<Response> {
  const log = deps.log ?? console.log;
  if (req.method !== "POST") return reply(405, { error: "Use POST" });

  const env = new URL(req.url).searchParams.get("env");
  if (env !== null && env !== "test" && env !== "live") return reply(400, { error: "env must be test or live" });
  const mode: Mode = env === "test" ? "test" : "live";

  const secret = await deps.secret(mode);
  const dodo = deps.dodo(mode);
  if (!secret || !dodo) {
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
  const subscriptionId = typeof data.subscription_id === "string" ? data.subscription_id : "";

  try {
    if (PAYMENT_EVENTS.test(type) && paymentId) {
      // Confirmed data: Dodo's own payment record (status, discounts, amounts, refunds, disputes).
      const payment = snapshot(await dodo.get(`/payments/${encodeURIComponent(paymentId)}`));
      if (payment.payment_id !== paymentId) throw new Error("Dodo returned a different payment");
      const eventBusiness = typeof event.business_id === "string" ? event.business_id : null;
      if (eventBusiness && payment.business_id && eventBusiness !== payment.business_id) {
        log(`partner-webhook: business mismatch for ${paymentId}`);
        return reply(200, { result: "ignored", reason: "business mismatch" });
      }
      const sub = payment.subscription_id
        ? subSnapshot(await dodo.get(`/subscriptions/${encodeURIComponent(payment.subscription_id)}`))
        : null;
      const out = await deps.ingest(mode, webhookId, type, payment, sub);
      log(`partner-webhook: ${mode} ${type} ${paymentId} -> ${out.result}`);
      return reply(200, { result: out.result });
    }
    if (SUBSCRIPTION_EVENTS.test(type) && subscriptionId) {
      const sub = subSnapshot(await dodo.get(`/subscriptions/${encodeURIComponent(subscriptionId)}`));
      const out = await deps.ingest(mode, webhookId, type, null, sub);
      log(`partner-webhook: ${mode} ${type} ${subscriptionId} -> ${out.result}`);
      return reply(200, { result: out.result });
    }
    return reply(200, { result: "ignored", type });
  } catch (e) {
    if (e instanceof DodoError && e.status === 404) {
      // Not an object of this Dodo account/mode: nothing to record, do not retry forever.
      log(`partner-webhook: ${paymentId || subscriptionId} not found in ${mode}`);
      return reply(200, { result: "not_found" });
    }
    log("partner-webhook error", e instanceof Error ? e.message : e);
    return reply(500, { error: "Temporary error, please retry" });
  }
}
