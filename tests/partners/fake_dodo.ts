// A small stand-in for the Dodo Payments API used by the local tests.
// It models only what the partner flow relies on, following Dodo's documented API:
// discounts (percentage in basis points, restricted_to, subscription_cycles,
// per_customer_usage_limit, times_used), payments / refunds / disputes (single and list),
// subscriptions, and webhook endpoints with a signing secret. Prices include VAT.

export interface FakeDiscount {
  discount_id: string;
  code: string;
  type: string;
  amount: number; // basis points
  restricted_to: string[];
  subscription_cycles: number | null;
  per_customer_usage_limit: number | null;
  usage_limit: number | null;
  times_used: number;
  uses: Map<string, number>;
}

interface Sub {
  subscription_id: string;
  product_id: string;
  customer_id: string;
  discount: FakeDiscount | null;
  cycles_left: number;
  trial: boolean;
  status: string;
  cancel_at_next_billing_date: boolean;
}

export const BUSINESS = "bus_test_hushblock";
export const MONTHLY = "pdt_test_monthly";
export const YEARLY = "pdt_test_yearly";
const PRICES: Record<string, number> = { [MONTHLY]: 499, [YEARLY]: 2999 }; // EUR cents incl. VAT

// deno-lint-ignore no-explicit-any
type Obj = Record<string, any>;

export class FakeDodo {
  discounts = new Map<string, FakeDiscount>();
  payments = new Map<string, Obj>();
  refunds: Obj[] = [];
  disputes: Obj[] = [];
  subs = new Map<string, Sub>();
  webhooks: Obj[] = [];
  webhookSecrets = new Map<string, string>();
  calls: string[] = [];
  private n = 0;
  private clock = Date.now() - 60 * 60_000;
  private server?: Deno.HttpServer;
  base = "";
  apiKey = "test_api_key_local";

  id(prefix: string) {
    return `${prefix}_${String(++this.n).padStart(6, "0")}`;
  }
  now() {
    this.clock += 1000;
    return new Date(this.clock).toISOString();
  }

  private discountJson(d: FakeDiscount) {
    const { uses: _u, ...rest } = d;
    return { ...rest, business_id: BUSINESS, created_at: "2026-12-12T00:00:00Z", customer_eligibility: "any", metadata: {}, preserve_on_plan_change: false };
  }

  createDiscount(body: Obj) {
    const code = String(body.code).toUpperCase();
    if (this.discounts.has(code)) throw new Error("exists");
    const d: FakeDiscount = {
      discount_id: this.id("dsc"),
      code,
      type: body.type,
      amount: body.amount,
      restricted_to: body.restricted_to ?? [],
      subscription_cycles: body.subscription_cycles ?? null,
      per_customer_usage_limit: body.per_customer_usage_limit ?? null,
      usage_limit: body.usage_limit ?? null,
      times_used: 0,
      uses: new Map(),
    };
    this.discounts.set(code, d);
    return d;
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
      disc.times_used++;
    }
    const sub: Sub = {
      subscription_id: this.id("sub"),
      product_id: productId,
      customer_id: customerId,
      discount: disc,
      cycles_left: disc?.subscription_cycles ?? Infinity,
      trial: !!opts.trial,
      status: "active",
      cancel_at_next_billing_date: false,
    };
    this.subs.set(sub.subscription_id, sub);
    return { subscription_id: sub.subscription_id, payment: this.charge(sub) };
  }

  /** One billing cycle. A Dodo-side free trial charges 0 first. */
  charge(sub: Sub) {
    const list = PRICES[sub.product_id];
    let price = list;
    const discounts: Obj[] = [];
    if (sub.trial) {
      price = 0;
      sub.trial = false;
      if (sub.discount) discounts.push({ discount_id: sub.discount.discount_id, code: sub.discount.code, amount: sub.discount.amount, type: "percentage", position: 0, cycles_remaining: sub.cycles_left });
    } else if (sub.discount && sub.cycles_left > 0) {
      price = Math.round(list * (10000 - sub.discount.amount) / 10000);
      sub.cycles_left -= 1;
      discounts.push({ discount_id: sub.discount.discount_id, code: sub.discount.code, amount: sub.discount.amount, type: "percentage", position: 0, cycles_remaining: sub.cycles_left });
    }
    const p = {
      payment_id: this.id("pay"),
      business_id: BUSINESS,
      status: "succeeded",
      subscription_id: sub.subscription_id,
      customer: { customer_id: sub.customer_id, email: `${sub.customer_id}@example.com` },
      total_amount: price,
      tax: Math.round(price * 21 / 121), // VAT included in the price
      currency: "EUR",
      created_at: this.now(),
      discount_id: (discounts[0]?.discount_id as string) ?? null,
      discounts: discounts.length ? discounts : null,
      refunds: [] as Obj[],
      disputes: [] as Obj[],
      product_cart: null,
    };
    this.payments.set(p.payment_id, p);
    return p;
  }

  renew(subscriptionId: string) {
    return this.charge(this.subs.get(subscriptionId)!);
  }

  cancel(subscriptionId: string) {
    this.subs.get(subscriptionId)!.status = "cancelled";
  }

  refund(paymentId: string, amount: number) {
    const p = this.payments.get(paymentId)!;
    const r = { refund_id: this.id("ref"), payment_id: paymentId, business_id: BUSINESS, amount, status: "succeeded", is_partial: amount < p.total_amount, currency: "EUR", created_at: this.now() };
    p.refunds.push(r);
    this.refunds.push(r);
    return r;
  }

  dispute(paymentId: string, status: string, amount: string) {
    const p = this.payments.get(paymentId)!;
    const existing = p.disputes[0];
    if (existing) {
      existing.dispute_status = status;
      return existing;
    }
    const d = { dispute_id: this.id("dsp"), payment_id: paymentId, business_id: BUSINESS, amount, currency: "EUR", dispute_status: status, dispute_stage: "dispute", created_at: this.now() };
    p.disputes.push(d);
    this.disputes.push(d);
    return d;
  }

  private page(items: Obj[], u: URL) {
    const size = Math.min(Number(u.searchParams.get("page_size") ?? 10), 100);
    const page = Number(u.searchParams.get("page_number") ?? 0);
    return { items: items.slice(page * size, page * size + size) };
  }

  private subJson(s: Sub) {
    return {
      subscription_id: s.subscription_id, product_id: s.product_id, status: s.status,
      customer: { customer_id: s.customer_id }, cancel_at_next_billing_date: s.cancel_at_next_billing_date,
      next_billing_date: "2027-01-12T00:00:00Z", currency: "EUR", recurring_pre_tax_amount: 412, trial_period_days: 0,
    };
  }

  private async route(req: Request): Promise<Response> {
    const u = new URL(req.url);
    const p = u.pathname;
    const m = (re: RegExp) => p.match(re);
    const body = async () => JSON.parse((await req.text()) || "{}");
    const gte = (o: Obj) => !u.searchParams.get("created_at_gte") || Date.parse(o.created_at) >= Date.parse(u.searchParams.get("created_at_gte")!);
    let x: RegExpMatchArray | null;

    if (req.method === "GET" && (x = m(/^\/payments\/([^/]+)$/))) {
      const pay = this.payments.get(decodeURIComponent(x[1]));
      return pay ? Response.json(pay) : new Response("not found", { status: 404 });
    }
    if (req.method === "GET" && p === "/payments") {
      const status = u.searchParams.get("status");
      const list = [...this.payments.values()].filter((q) => gte(q) && (!status || q.status === status))
        .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at))
        .map((q) => ({
          payment_id: q.payment_id, business_id: q.business_id, created_at: q.created_at, status: q.status,
          subscription_id: q.subscription_id, customer: q.customer, total_amount: q.total_amount, currency: q.currency,
          refund_status: q.refunds.length ? (q.refunds.reduce((s: number, r: Obj) => s + r.amount, 0) >= q.total_amount ? "full" : "partial") : null,
          dispute_status: q.disputes[0]?.dispute_status ?? null,
        }));
      return Response.json(this.page(list, u));
    }
    if (req.method === "GET" && p === "/refunds") return Response.json(this.page(this.refunds.filter(gte), u));
    if (req.method === "GET" && p === "/disputes") return Response.json(this.page(this.disputes.filter(gte), u));
    if (req.method === "GET" && (x = m(/^\/subscriptions\/([^/]+)$/))) {
      const s = this.subs.get(decodeURIComponent(x[1]));
      return s ? Response.json(this.subJson(s)) : new Response("not found", { status: 404 });
    }
    if (req.method === "GET" && (x = m(/^\/discounts\/code\/([^/]+)$/))) {
      const d = this.discounts.get(decodeURIComponent(x[1]).toUpperCase());
      return d ? Response.json(this.discountJson(d)) : new Response(JSON.stringify({ message: "Discount code not found" }), { status: 404 });
    }
    if (req.method === "GET" && p === "/discounts") {
      const q = (u.searchParams.get("code") ?? "").toUpperCase();
      return Response.json(this.page([...this.discounts.values()].filter((d) => d.code.includes(q)).map((d) => this.discountJson(d)), u));
    }
    if (req.method === "POST" && p === "/discounts") {
      try {
        return Response.json(this.discountJson(this.createDiscount(await body())));
      } catch {
        return new Response(JSON.stringify({ message: "Code already exists" }), { status: 409 });
      }
    }
    if (req.method === "PATCH" && (x = m(/^\/discounts\/([^/]+)$/))) {
      const d = [...this.discounts.values()].find((v) => v.discount_id === decodeURIComponent(x![1]));
      if (!d) return new Response("not found", { status: 404 });
      Object.assign(d, await body());
      return Response.json(this.discountJson(d));
    }
    if (req.method === "GET" && p === "/webhooks") return Response.json({ data: this.webhooks, done: true, iterator: null });
    if (req.method === "POST" && p === "/webhooks") {
      const b = await body();
      const w = { id: this.id("wh"), url: b.url, filter_types: b.filter_types ?? [], description: b.description ?? "", disabled: false, metadata: {}, created_at: this.now(), updated_at: this.now() };
      this.webhooks.push(w);
      this.webhookSecrets.set(w.id, "whsec_" + btoa(crypto.randomUUID() + crypto.randomUUID()).slice(0, 40));
      return Response.json(w);
    }
    if (req.method === "GET" && (x = m(/^\/webhooks\/([^/]+)\/secret$/))) {
      const s = this.webhookSecrets.get(decodeURIComponent(x[1]));
      return s ? Response.json({ secret: s }) : new Response("not found", { status: 404 });
    }
    return new Response("not found", { status: 404 });
  }

  start() {
    this.server = Deno.serve({ port: 0, hostname: "127.0.0.1", onListen: () => {} }, (req) => {
      this.calls.push(`${req.method} ${new URL(req.url).pathname}`);
      if (req.headers.get("authorization") !== `Bearer ${this.apiKey}`) return new Response("unauthorized", { status: 401 });
      return this.route(req);
    });
    this.base = `http://127.0.0.1:${(this.server.addr as Deno.NetAddr).port}`;
    return this;
  }

  async stop() {
    await this.server?.shutdown();
  }
}
