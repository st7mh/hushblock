// A small stand-in for the Dodo Payments API used by the local tests.
// It models only what the partner flow relies on, following Dodo's documented discount
// fields: percentage discounts in basis points, restricted_to (products), subscription_cycles
// (billing cycles the discount covers) and per_customer_usage_limit. Prices include VAT.
// Real Dodo behaviour must still be confirmed in Dodo test mode (see docs/partners.md).

export interface FakeDiscount {
  discount_id: string;
  code: string;
  amount: number; // basis points
  restricted_to: string[];
  subscription_cycles: number | null;
  per_customer_usage_limit: number | null;
  uses: Map<string, number>;
}

interface Sub {
  subscription_id: string;
  product_id: string;
  customer_id: string;
  discount: FakeDiscount | null;
  cycles_left: number;
  trial: boolean;
}

export const BUSINESS = "bus_test_hushblock";
export const MONTHLY = "pdt_test_monthly";
export const YEARLY = "pdt_test_yearly";
const PRICES: Record<string, number> = { [MONTHLY]: 499, [YEARLY]: 2999 }; // EUR cents incl. VAT

export class FakeDodo {
  discounts = new Map<string, FakeDiscount>();
  payments = new Map<string, Record<string, unknown>>();
  subs = new Map<string, Sub>();
  private n = 0;
  private server?: Deno.HttpServer;
  base = "";
  apiKey = "test_api_key_local";
  requests = 0;

  id(prefix: string) {
    return `${prefix}_${String(++this.n).padStart(6, "0")}`;
  }

  createDiscount(d: Omit<FakeDiscount, "discount_id" | "uses">) {
    const disc: FakeDiscount = { ...d, discount_id: this.id("dsc"), uses: new Map() };
    this.discounts.set(d.code.toUpperCase(), disc);
    return disc;
  }

  /** Checkout: returns the payment, or an error like Dodo's checkout would show. */
  checkout(customerId: string, productId: string, code?: string, opts: { trial?: boolean } = {}) {
    let disc: FakeDiscount | null = null;
    if (code) {
      disc = this.discounts.get(code.toUpperCase()) ?? null;
      if (!disc) return { error: "invalid_code" as const };
      if (disc.restricted_to.length && !disc.restricted_to.includes(productId)) return { error: "not_applicable" as const };
      const used = disc.uses.get(customerId) ?? 0;
      if (disc.per_customer_usage_limit !== null && used >= disc.per_customer_usage_limit) {
        return { error: "usage_limit" as const };
      }
      disc.uses.set(customerId, used + 1);
    }
    const sub: Sub = {
      subscription_id: this.id("sub"),
      product_id: productId,
      customer_id: customerId,
      discount: disc,
      cycles_left: disc?.subscription_cycles ?? Infinity,
      trial: !!opts.trial,
    };
    this.subs.set(sub.subscription_id, sub);
    return { subscription_id: sub.subscription_id, payment: this.charge(sub) };
  }

  /** One billing cycle. A Dodo-side free trial charges 0 first (modelled as a 0 payment
   *  that keeps the discount for the first paid cycle). */
  charge(sub: Sub, zero = false) {
    const list = PRICES[sub.product_id];
    let price = list;
    const discounts: Record<string, unknown>[] = [];
    if (sub.trial) {
      price = 0;
      sub.trial = false;
      if (sub.discount) discounts.push({ discount_id: sub.discount.discount_id, code: sub.discount.code, amount: sub.discount.amount, type: "percentage", position: 0, cycles_remaining: sub.cycles_left });
    } else if (!zero && sub.discount && sub.cycles_left > 0) {
      price = Math.round(list * (10000 - sub.discount.amount) / 10000);
      sub.cycles_left -= 1;
      discounts.push({ discount_id: sub.discount.discount_id, code: sub.discount.code, amount: sub.discount.amount, type: "percentage", position: 0, cycles_remaining: sub.cycles_left });
    }
    const tax = Math.round(price * 21 / 121); // VAT included in the price
    const p = {
      payment_id: this.id("pay"),
      business_id: BUSINESS,
      status: "succeeded",
      subscription_id: sub.subscription_id,
      customer: { customer_id: sub.customer_id, email: `${sub.customer_id}@example.com` },
      total_amount: price,
      tax,
      currency: "EUR",
      created_at: new Date().toISOString(),
      discount_id: (discounts[0]?.discount_id as string) ?? null,
      discounts: discounts.length ? discounts : null,
      refunds: [] as Record<string, unknown>[],
      disputes: [] as Record<string, unknown>[],
      product_cart: null,
    };
    this.payments.set(p.payment_id, p);
    return p;
  }

  renew(subscriptionId: string) {
    return this.charge(this.subs.get(subscriptionId)!);
  }

  refund(paymentId: string, amount: number) {
    const p = this.payments.get(paymentId)! as { refunds: Record<string, unknown>[]; total_amount: number };
    const r = { refund_id: this.id("ref"), amount, status: "succeeded", is_partial: amount < p.total_amount, currency: "EUR" };
    p.refunds.push(r);
    return r;
  }

  dispute(paymentId: string, status: string, amount: string) {
    const p = this.payments.get(paymentId)! as { disputes: Record<string, unknown>[] };
    const existing = p.disputes[0];
    if (existing) {
      existing.dispute_status = status;
      return existing;
    }
    const d = { dispute_id: this.id("dsp"), amount, dispute_status: status, dispute_stage: "dispute" };
    p.disputes.push(d);
    return d;
  }

  start() {
    this.server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, (req) => {
      this.requests++;
      if (req.headers.get("authorization") !== `Bearer ${this.apiKey}`) return new Response("unauthorized", { status: 401 });
      const u = new URL(req.url);
      let m = u.pathname.match(/^\/payments\/([^/]+)$/);
      if (m) {
        const p = this.payments.get(decodeURIComponent(m[1]));
        return p ? Response.json(p) : new Response("not found", { status: 404 });
      }
      m = u.pathname.match(/^\/subscriptions\/([^/]+)$/);
      if (m) {
        const s = this.subs.get(decodeURIComponent(m[1]));
        return s
          ? Response.json({ subscription_id: s.subscription_id, product_id: s.product_id, customer: { customer_id: s.customer_id }, status: "active" })
          : new Response("not found", { status: 404 });
      }
      return new Response("not found", { status: 404 });
    });
    this.base = `http://127.0.0.1:${(this.server.addr as Deno.NetAddr).port}`;
    return this;
  }

  async stop() {
    await this.server?.shutdown();
  }
}
