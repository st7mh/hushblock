// End-to-end tests of partner promo codes in the local test environment:
// real Postgres with the migration, the real partner-admin, partner-webhook and partner-track
// handlers, Standard-Webhooks-signed deliveries, and FakeDodo (fake_dodo.ts) as the Dodo API.
// Run with tests/partners/run.sh (it starts a throwaway Postgres with a Vault stand-in).

import postgres from "npm:postgres@3.4.5";
import { Webhook } from "npm:standardwebhooks@1.0.0";
import { handle as webhook, pgIngest } from "../../supabase/functions/partner-webhook/handler.ts";
import { handle as admin, toCsv } from "../../supabase/functions/partner-admin/handler.ts";
import { handle as track, pgTrack } from "../../supabase/functions/partner-track/handler.ts";
import { signWebhook, verifyWebhook } from "../../supabase/functions/_shared/standard-webhooks.ts";
import { Dodo } from "../../supabase/functions/_shared/dodo.ts";
import { webhookSecret } from "../../supabase/functions/_shared/partners.ts";
import { discountPayload } from "../../supabase/functions/_shared/discount-config.js";
import { BUSINESS, FakeDodo, MONTHLY, YEARLY } from "./fake_dodo.ts";

const DB = Deno.env.get("PARTNERS_TEST_DB_URL");
if (!DB) throw new Error("PARTNERS_TEST_DB_URL is not set (use tests/partners/run.sh)");
const OWNER = "owner@example.com";
const SITE = "https://hushblock.app";
const WEBHOOK_URL = "https://example.supabase.co/functions/v1/partner-webhook?env=test";

const sql = postgres(DB, { prepare: false, max: 4, onnotice: () => {} });
const dodo = new FakeDodo().start();
const results: { check: string; ok: boolean; detail: string }[] = [];
const noEnv = () => undefined;

// ---------------------------------------------------------------- wiring (as in the index.ts files)
const users: Record<string, { email: string; verified: boolean }> = {
  tok_owner: { email: OWNER, verified: true },
  tok_other: { email: "someone@example.com", verified: true },
  tok_unverified: { email: OWNER, verified: false },
};
const adminDeps = {
  owners: [OWNER],
  sql,
  getUser: (t: string) => Promise.resolve(users[t] ?? null),
  dodo: (m: string) => (m === "test" ? new Dodo(dodo.base, dodo.apiKey) : null),
  webhookUrl: () => WEBHOOK_URL,
  siteUrl: SITE,
  syncEveryMs: 10 * 60_000,
  log: () => {},
};
const webhookDeps = {
  secret: (m: "test" | "live") => webhookSecret(sql, m, noEnv),
  dodo: (m: string) => (m === "test" ? new Dodo(dodo.base, dodo.apiKey) : null),
  ingest: pgIngest(sql),
  log: () => {},
};

async function call(body: Record<string, unknown>, token = "tok_owner") {
  const res = await admin(new Request("https://x/functions/v1/partner-admin", {
    method: "POST",
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: JSON.stringify({ mode: "test", ...body }),
  }), adminDeps as never);
  const type = res.headers.get("content-type") ?? "";
  return { status: res.status, body: type.includes("json") ? await res.json() : await res.text(), headers: res.headers };
}

async function currentSecret() {
  const s = await webhookSecret(sql, "test", noEnv);
  if (!s) throw new Error("webhook secret is not in Vault");
  return s;
}

async function deliver(
  type: string,
  ids: { payment_id?: string; subscription_id?: string },
  opts: { id?: string; secret?: string; ts?: number; tamper?: boolean } = {},
) {
  const body = JSON.stringify({ business_id: BUSINESS, type, timestamp: new Date().toISOString(), data: { payload_type: type.split(".")[0], ...ids } });
  const id = opts.id ?? `msg_${crypto.randomUUID()}`;
  const ts = opts.ts ?? Math.floor(Date.now() / 1000);
  const sig = await signWebhook(opts.secret ?? await currentSecret(), id, ts, body);
  const target = ids.payment_id ?? ids.subscription_id ?? "";
  const res = await webhook(new Request(WEBHOOK_URL, {
    method: "POST",
    headers: { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": sig, "content-type": "application/json" },
    body: opts.tamper ? body.replace(target, target + "x") : body,
  }), webhookDeps as never);
  return { status: res.status, body: await res.json(), id };
}
const pay = (type: string, payment_id: string, o = {}) => deliver(type, { payment_id }, o);

async function report() {
  return await sql`select * from partners.report('test')`;
}
function row(rows: Record<string, unknown>[], code: string) {
  const r = rows.find((x) => x.row_type === "code" && x.code === code);
  if (!r) throw new Error(`no report row for ${code}`);
  return r;
}
function total(rows: Record<string, unknown>[], partner: string) {
  const r = rows.find((x) => x.row_type === "partner_total" && x.partner === partner);
  if (!r) throw new Error(`no partner_total row for ${partner}`);
  return r;
}
async function ov() {
  const [r] = await sql`select partners.overview('test') as o`;
  return r.o;
}
// deno-lint-ignore no-explicit-any
function code(o: any, c: string) {
  // deno-lint-ignore no-explicit-any
  const r = o.codes.find((x: any) => x.code === c);
  if (!r) throw new Error(`no overview row for ${c}`);
  return r;
}
function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
function eq(actual: unknown, expected: unknown, msg: string) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg}: expected ${e}, got ${a}`);
}
const num = (v: unknown) => Number(v);
async function count(q: string) {
  const [r] = await sql.unsafe(q);
  return Number(Object.values(r)[0]);
}
function buy(customer: string, product: string, c?: string, o?: { trial?: boolean }) {
  const r = dodo.checkout(customer, product, c, o);
  if ("error" in r) throw new Error(`checkout ${customer} ${c}: ${r.error}`);
  return r;
}

Deno.test("partner promo codes — local test environment", async (t) => {
  async function check(name: string, fn: () => Promise<string | void>) {
    let ok = true, detail = "";
    try {
      detail = (await fn()) ?? "";
    } catch (e) {
      ok = false;
      detail = e instanceof Error ? e.message : String(e);
    }
    results.push({ check: name, ok, detail });
    await t.step(name, () => {
      if (!ok) throw new Error(detail);
    });
  }

  await sql`update partners.settings set monthly_product_id = ${MONTHLY}, yearly_product_id = ${YEARLY} where mode = 'test'`;

  // ---------------------------------------------------------------- registry
  await check("1. Реестр: ровно 50 стартовых кодов, повторное заполнение без дублей", async () => {
    eq(await count("select count(*) from partners.codes"), 50, "codes");
    eq(await count("select count(distinct code) from partners.codes"), 50, "distinct codes");
    const reserved = await sql`select c.code from partners.codes c where c.status = 'reserved' order by c.code`;
    eq(reserved.map((r) => r.code), ["HB-AAKASH-20", "HB-DAPHNE-20", "HB-KYLE-20", "HB-LILACH-20", "HB-ROHAN-20", "HB-TIAGO-20"], "reserved codes");
    const free = await sql`select code from partners.codes where status = 'free' order by code`;
    eq([free.length, free[0].code, free[43].code], [44, "HB-P007-20", "HB-P050-20"], "free pool");
    const [{ seed_codes }] = await sql`select partners.seed_codes()`;
    eq([seed_codes, await count("select count(*) from partners.codes")], [50, 50], "seed again");
    const json = JSON.parse(await Deno.readTextFile(new URL("../../tools/partners/codes.json", import.meta.url)));
    eq(json.map((c: { code: string }) => c.code).sort(), (await sql`select code from partners.codes`).map((c) => c.code).sort(), "codes.json = registry");
    return "50 кодов (6 зарезервированных + HB-P007-20…HB-P050-20); seed_codes() ещё раз → 50, дублей нет";
  });

  await check("2. Скидка в Dodo: 20%, только Monthly, только 1-й месяц, 1 раз на покупателя", () => {
    const p = discountPayload("HB-KYLE-20", MONTHLY);
    eq([p.type, p.amount, p.restricted_to, p.subscription_cycles, p.per_customer_usage_limit, p.usage_limit],
      ["percentage", 2000, [MONTHLY], 1, 1, null], "discount payload");
    return Promise.resolve("percentage 2000, restricted_to=[Monthly], subscription_cycles=1, per_customer_usage_limit=1");
  });

  // ---------------------------------------------------------------- admin access + first connect
  await check("3. Админка закрыта: без входа 401, чужой и неподтверждённый — 403", async () => {
    eq([(await call({}, "")).status, (await call({}, "tok_other")).status, (await call({}, "tok_unverified")).status], [401, 403, 403], "statuses");
    const get = await admin(new Request("https://x/functions/v1/partner-admin", { headers: { authorization: "Bearer tok_owner" } }), adminDeps as never);
    eq(get.status, 405, "GET not allowed");
    return "401 / 403 / 403; только POST";
  });

  await check("4. Первое открытие админки само подключает Dodo: вебхук + коды в работе", async () => {
    const r = await call({ action: "overview" });
    eq(r.status, 200, "overview");
    eq(r.body.connect.errors, [], "no errors");
    eq(r.body.connect.webhook, "created", "webhook created");
    eq(dodo.webhooks.length, 1, "one webhook in Dodo");
    eq(dodo.webhooks[0].url, WEBHOOK_URL, "webhook url");
    assert(dodo.webhooks[0].filter_types.includes("payment.succeeded") && dodo.webhooks[0].filter_types.includes("refund.succeeded"), "filter types");
    eq(await currentSecret(), dodo.webhookSecrets.get(dodo.webhooks[0].id), "secret stored in Vault");
    eq(r.body.connect.activated.sort(), ["HB-AAKASH-20", "HB-DAPHNE-20", "HB-KYLE-20", "HB-LILACH-20", "HB-ROHAN-20", "HB-TIAGO-20"], "reserved codes created in Dodo");
    for (const c of r.body.connect.activated) {
      const d = dodo.discounts.get(c)!;
      eq([d.type, d.amount, d.restricted_to, d.subscription_cycles, d.per_customer_usage_limit], ["percentage", 2000, [MONTHLY], 1, 1], `${c} settings`);
    }
    eq(dodo.discounts.has("HB-P007-20"), false, "free codes stay out of Dodo");
    eq([r.body.codes.length, r.body.free_codes, r.body.next_free_code], [50, 44, "HB-P007-20"], "overview");
    const again = await call({ action: "overview" });
    eq([again.body.connect.webhook, again.body.connect.activated, dodo.webhooks.length, dodo.discounts.size], ["ok", [], 1, 6], "second open changes nothing");
    assert(!JSON.stringify(again.body).includes(await currentSecret()), "secret never sent to the browser");
    return "вебхук создан через API, ключ подписи — в Vault (в браузер не уходит); 6 зарезервированных кодов созданы в Dodo; свободные — нет; повторное открытие ничего не дублирует";
  });

  await check("5. Добавление промокода: следующий свободный и свой код, сразу в Dodo", async () => {
    const a = await call({ action: "add_code", partner: "Test Blogger", contact: "blogger@example.com", rate_percent: 30 });
    eq([a.status, a.body.code, a.body.active_in_dodo, a.body.link], [200, "HB-P007-20", true, `${SITE}/?code=HB-P007-20`], "next free");
    const b = await call({ action: "add_code", partner: "Anna", code: " hb-anna-20 ", rate_percent: "25", agreed: true });
    eq([b.status, b.body.code, b.body.active_in_dodo], [200, "HB-ANNA-20", true], "custom");
    eq([dodo.discounts.get("HB-ANNA-20")!.amount, dodo.discounts.get("HB-ANNA-20")!.restricted_to], [2000, [MONTHLY]], "custom code settings in Dodo");
    const bad = await call({ action: "add_code", partner: "X", code: "ANNA" });
    eq(bad.status, 400, "bad format");
    assert(String(bad.body.error).includes("HB-ИМЯ-20"), "readable error");
    const taken = await call({ action: "add_code", partner: "Someone", code: "HB-KYLE-20" });
    eq(taken.status, 400, "taken");
    assert(String(taken.body.error).includes("Kyle"), "says who owns it");
    const noName = await call({ action: "add_code", partner: "  " });
    eq(noName.status, 400, "name required");
    const o = await ov();
    eq([code(o, "HB-P007-20").partner, code(o, "HB-P007-20").status, code(o, "HB-ANNA-20").rate_bps, o.free_codes], ["Test Blogger", "assigned", 2500, 43], "overview");
    return "HB-P007-20 → Test Blogger, свой HB-ANNA-20 (25%) — оба сразу созданы в Dodo; неверный формат, чужой код и пустое имя отклоняются понятным текстом";
  });

  // ---------------------------------------------------------------- partner links
  await check("6. Переходы по партнёрской ссылке и нажатия «купить» считаются по коду", async () => {
    const send = (body: unknown, origin = SITE) => track(new Request("https://x/functions/v1/partner-track", {
      method: "POST", headers: { origin, "content-type": "application/json" }, body: JSON.stringify(body),
    }), { track: pgTrack(sql) });
    const r1 = await send({ code: "hb-kyle-20", event: "visit" });
    await send({ code: "HB-KYLE-20", event: "visit" });
    await send({ code: "HB-KYLE-20", event: "checkout" });
    await send({ code: "HB-P009-20", event: "visit" });                   // free code: not counted
    await send({ code: "HB-KYLE-20", event: "visit" }, "https://evil.example"); // other site: not counted
    await send({ code: "<script>", event: "visit" });
    eq(r1.status, 204, "no content");
    const k = code(await ov(), "HB-KYLE-20");
    eq([k.visits, k.checkouts, k.visits_30d], [2, 1, 2], "Kyle counters");
    eq(await count("select count(*) from partners.visits where code = 'HB-P009-20'"), 0, "free code");
    return "2 перехода и 1 нажатие у HB-KYLE-20; свободные коды, чужие сайты и мусор не считаются; хранится только код и день";
  });

  // ---------------------------------------------------------------- sales through webhooks
  let kyleSubA = "", kylePayA = "";
  await check("7. Скидка на первый платёж, обычная цена при продлении", async () => {
    const c = buy("cus_A", MONTHLY, "HB-KYLE-20");
    kyleSubA = c.subscription_id;
    kylePayA = c.payment.payment_id;
    eq(c.payment.total_amount, 399, "first month price (4.99 − 20%)");
    eq((await pay("payment.succeeded", kylePayA)).body.result, "first", "first payment");
    const ren = dodo.renew(kyleSubA);
    eq([ren.total_amount, ren.discounts], [499, null], "renewal at full price");
    eq((await pay("payment.succeeded", ren.payment_id)).body.result, "renewal", "renewal");
    const k = row(await report(), "HB-KYLE-20");
    eq([k.first_paid_subscriptions, num(k.payments_total), num(k.taxes), num(k.commission_base), num(k.commission), k.renewals, num(k.renewals_total)],
      [1, 3.99, 0.69, 3.3, 0.99, 1, 4.99], "Kyle row");
    return "1-й месяц €3.99, продление €4.99; комиссия 30% × (3.99 − НДС 0.69) = €0.99; продление отдельно, без начисления";
  });

  await check("8. Годовой план без скидки", async () => {
    const c = dodo.checkout("cus_Y", YEARLY, "HB-KYLE-20");
    eq("error" in c ? c.error : "accepted", "not_applicable", "code on Yearly");
    const plain = buy("cus_Y", YEARLY);
    eq(plain.payment.total_amount, 2999, "yearly full price");
    eq((await pay("payment.succeeded", plain.payment.payment_id)).body.result, "not_partner", "yearly without code");
    const d = dodo.discounts.get("HB-LILACH-20")!;
    const saved = d.restricted_to;
    d.restricted_to = [];
    const forced = buy("cus_Y2", YEARLY, "HB-LILACH-20");
    d.restricted_to = saved;
    eq((await pay("payment.succeeded", forced.payment.payment_id)).body.result, "not_eligible", "yearly with a partner discount");
    eq(num(row(await report(), "HB-LILACH-20").commission), 0, "no commission for Yearly");
    return "Dodo не принимает код на Yearly; если годовой платёж всё же придёт со скидкой — not_eligible, комиссия 0";
  });

  await check("9. Повторное использование: тот же покупатель — нет, разные — да", async () => {
    const again = dodo.checkout("cus_A", MONTHLY, "HB-KYLE-20");
    eq("error" in again ? again.error : "accepted", "usage_limit", "same buyer");
    for (const cus of ["cus_B", "cus_C"]) {
      const c = buy(cus, MONTHLY, "HB-KYLE-20");
      eq(c.payment.total_amount, 399, `${cus} price`);
      eq((await pay("payment.succeeded", c.payment.payment_id)).body.result, "first", `${cus} first`);
    }
    dodo.discounts.get("HB-KYLE-20")!.uses.set("cus_A", 0);
    const twice = buy("cus_A", MONTHLY, "HB-KYLE-20");
    eq((await pay("payment.succeeded", twice.payment.payment_id)).body.result, "not_eligible", "repeat buyer");
    const k = row(await report(), "HB-KYLE-20");
    eq([k.first_paid_subscriptions, num(k.commission)], [3, 2.97], "Kyle after B and C");
    return "тот же покупатель: Dodo отклоняет (лимит 1), учёт — not_eligible; cus_B и cus_C — по €3.99, у Kyle 3 покупателя";
  });

  let blogPay = "", daphnePay = "";
  await check("10. Привязка продажи к блогеру по discount_id", async () => {
    blogPay = buy("cus_E", MONTHLY, "HB-P007-20").payment.payment_id;
    eq((await pay("payment.succeeded", blogPay)).body.result, "first", "E");
    daphnePay = buy("cus_F", MONTHLY, "HB-DAPHNE-20").payment.payment_id;
    eq((await pay("payment.succeeded", daphnePay)).body.result, "first", "F");
    const anna = buy("cus_H", MONTHLY, "HB-ANNA-20").payment.payment_id;
    eq((await pay("payment.succeeded", anna)).body.result, "first", "H");
    eq((await pay("payment.succeeded", buy("cus_N", MONTHLY).payment.payment_id)).body.result, "not_partner", "no code");
    const rows = await sql`select p.code, pa.name from partners.payments p join partners.partners pa on pa.id = p.partner_id where p.payment_id in ${sql([blogPay, daphnePay, anna])} order by p.code`;
    eq(rows.map((r) => `${r.code}→${r.name}`), ["HB-ANNA-20→Anna", "HB-DAPHNE-20→Daphne", "HB-P007-20→Test Blogger"], "attribution");
    eq(num(row(await report(), "HB-ANNA-20").commission), 0.83, "Anna 25%: 3.30 × 25% = 0.825 → 0.83");
    return "HB-P007-20 → Test Blogger, HB-DAPHNE-20 → Daphne, HB-ANNA-20 → Anna (25% → €0.83); без кода в учёт не попадает";
  });

  await check("11. Повторная доставка уведомления не создаёт второго начисления", async () => {
    const first = buy("cus_G", MONTHLY, "HB-ROHAN-20");
    const id = `msg_dup_${crypto.randomUUID()}`;
    const a = await pay("payment.succeeded", first.payment.payment_id, { id });
    const b = await pay("payment.succeeded", first.payment.payment_id, { id });
    const c = await pay("payment.succeeded", first.payment.payment_id);
    const parallel = await Promise.all([1, 2, 3].map(() => pay("payment.succeeded", first.payment.payment_id, { id: `${id}-p` })));
    eq([a.body.result, b.body.result, c.body.result], ["first", "duplicate", "updated"], "results");
    eq(parallel.map((p) => p.body.result).sort(), ["duplicate", "duplicate", "updated"], "3 parallel deliveries");
    eq(await count(`select count(*) from partners.payments where payment_id = '${first.payment.payment_id}'`), 1, "one row");
    const r = row(await report(), "HB-ROHAN-20");
    eq([r.first_paid_subscriptions, num(r.commission)], [1, 0.99], "Rohan once");
    return "тот же webhook-id → duplicate; новый id того же платежа → updated; 3 параллельные доставки → одна запись";
  });

  await check("12. Частичный возврат пересчитывает комиссию, полный — обнуляет", async () => {
    dodo.refund(daphnePay, 200);
    eq((await pay("refund.succeeded", daphnePay)).body.result, "updated", "partial refund webhook");
    let d = row(await report(), "HB-DAPHNE-20");
    eq([num(d.refunds_and_chargebacks), num(d.commission_base), num(d.commission)], [2, 1.65, 0.5], "after partial");
    await pay("refund.succeeded", daphnePay);
    eq(num(row(await report(), "HB-DAPHNE-20").refunds_and_chargebacks), 2, "same refund counted once");
    dodo.refund(daphnePay, 199);
    await pay("refund.succeeded", daphnePay);
    d = row(await report(), "HB-DAPHNE-20");
    eq([num(d.refunds_and_chargebacks), num(d.commission_base), num(d.commission)], [3.99, 0, 0], "after full");
    return "возврат €2.00 из €3.99 → база €1.65, комиссия €0.50; повтор не удваивает; полный возврат → €0";
  });

  await check("13. Чарджбэк (проигранный спор) тоже вычитается", async () => {
    dodo.dispute(blogPay, "dispute_opened", "3.99");
    await pay("dispute.opened", blogPay);
    eq(num(row(await report(), "HB-P007-20").commission), 0.99, "open dispute does not reduce yet");
    dodo.dispute(blogPay, "dispute_lost", "3.99");
    await pay("dispute.lost", blogPay);
    const b = row(await report(), "HB-P007-20");
    eq([num(b.refunds_and_chargebacks), num(b.commission)], [3.99, 0], "after lost dispute");
    return "открытый спор не уменьшает; проигранный → комиссия €0";
  });

  await check("14. Выплата через админку → возврат после неё виден корректировкой", async () => {
    let k = total(await report(), "Kyle");
    eq([num(k.commission), num(k.to_pay), k.commission_status], [2.97, 2.97, "preliminary"], "before payout");
    const p = await call({ action: "payout", partner: "Kyle", paid_on: "2026-12-31", amount: "2,97", currency: "eur", note: "December" });
    eq(p.status, 200, "payout saved");
    eq((await call({ action: "payout", partner: "Kyle", paid_on: "31.12.2026", amount: 1, currency: "EUR" })).status, 400, "bad date");
    eq((await call({ action: "payout", partner: "Nobody", paid_on: "2026-12-31", amount: 1, currency: "EUR" })).status, 400, "unknown partner");
    k = total(await report(), "Kyle");
    eq([num(k.paid_out), num(k.to_pay)], [2.97, 0], "after payout");
    await new Promise((r) => setTimeout(r, 20));
    dodo.refund(kylePayA, 399);
    await pay("refund.succeeded", kylePayA);
    k = total(await report(), "Kyle");
    eq([num(k.commission), num(k.paid_out), num(k.adjustment_after_last_payout), num(k.to_pay), k.last_payout_on],
      [1.98, 2.97, -0.99, -0.99, "2026-12-31"], "after refund");
    return "выплата €2,97 отмечена; потом полный возврат → корректировка −€0.99, к выплате −€0.99";
  });

  await check("15. Пробный период в Dodo (если появится): комиссия — с первого оплаченного месяца", async () => {
    const c = buy("cus_T", MONTHLY, "HB-TIAGO-20", { trial: true });
    eq((await pay("payment.succeeded", c.payment.payment_id)).body.result, "trial", "0 payment");
    const paid = dodo.renew(c.subscription_id);
    eq([paid.total_amount, (await pay("payment.succeeded", paid.payment_id)).body.result], [399, "first"], "first paid");
    const next = dodo.renew(c.subscription_id);
    eq([next.total_amount, (await pay("payment.succeeded", next.payment_id)).body.result], [499, "renewal"], "then full price");
    const t2 = row(await report(), "HB-TIAGO-20");
    eq([t2.first_paid_subscriptions, num(t2.commission), t2.renewals], [1, 0.99, 1], "Tiago");
    return "платёж €0 → trial; первый оплаченный месяц €3.99 → комиссия €0.99; дальше €4.99";
  });

  // ---------------------------------------------------------------- sync without webhooks + subscriptions
  await check("16. Синхронизация с Dodo без вебхуков: покупки, продления, отмены", async () => {
    const s1 = buy("cus_S1", MONTHLY, "HB-AAKASH-20");                  // no webhook delivered
    const s2 = buy("cus_S2", MONTHLY, "HB-ANNA-20");
    const ren = dodo.renew(s1.subscription_id);
    buy("cus_S3", MONTHLY);                                               // ordinary purchase
    const r = await call({ action: "sync" });
    eq(r.status, 200, "sync");
    assert(r.body.sync_result.ok, `sync ok: ${r.body.sync_result.error}`);
    eq([r.body.sync_result.recorded.first, r.body.sync_result.recorded.renewal], [2, 1], "recorded by sync");
    eq([code(r.body, "HB-AAKASH-20").buyers, code(r.body, "HB-AAKASH-20").renewals, code(r.body, "HB-ANNA-20").buyers], [1, 1, 2], "counts");
    const again = await call({ action: "sync" });
    eq(again.body.sync_result.recorded.first ?? 0, 0, "second sync records nothing new");
    eq(await count(`select count(*) from partners.payments where payment_id = '${ren.payment_id}'`), 1, "renewal once");
    // Cancellation: via webhook, and via sync for an older status.
    eq(code(r.body, "HB-ANNA-20").active_subscriptions, 2, "Anna active before");
    dodo.cancel(s2.subscription_id);
    eq((await deliver("subscription.cancelled", { subscription_id: s2.subscription_id })).body.result, "updated", "cancel webhook");
    dodo.cancel(s1.subscription_id);
    await sql`update partners.subscriptions set checked_at = now() - interval '7 hours' where subscription_id = ${s1.subscription_id}`;
    const r3 = await call({ action: "sync" });
    eq([code(r3.body, "HB-ANNA-20").active_subscriptions, code(r3.body, "HB-ANNA-20").ended_subscriptions, code(r3.body, "HB-AAKASH-20").active_subscriptions], [1, 1, 0], "after cancellations");
    eq(code(r3.body, "HB-KYLE-20").dodo_times_used, 4, "times used from Dodo (A, B, C, A again)");
    return "без вебхуков синхронизация нашла 2 покупки и продление; повторный запуск ничего не дублирует; отмена подписки видна (активные 2 → 1); счётчик использований взят из Dodo";
  });

  await check("17. Использованный код нельзя передать другому партнёру", async () => {
    const errors: string[] = [];
    for (const q of [
      () => sql`select partners.assign_code('HB-KYLE-20', 'Someone Else')`,
      () => sql`select partners.release_code('HB-KYLE-20')`,
      () => sql`update partners.codes set partner_id = (select id from partners.partners where name = 'Daphne') where code = 'HB-KYLE-20'`,
      () => sql`delete from partners.codes where code = 'HB-KYLE-20'`,
    ]) {
      try {
        await q();
        errors.push("allowed");
      } catch (e) {
        errors.push((e as Error).message);
      }
    }
    assert(!errors.includes("allowed"), `a change went through: ${errors}`);
    return "переназначение, освобождение, прямой UPDATE и удаление использованного кода — запрещены";
  });

  await check("18. Ставка: предварительная, пока не согласована (меняется из админки)", async () => {
    eq(row(await report(), "HB-P007-20").commission_status, "preliminary", "before");
    eq((await call({ action: "set_rate", code: "HB-P007-20", rate_percent: 30, agreed: true })).status, 200, "set_rate");
    const r = row(await report(), "HB-P007-20");
    eq([r.rate_status, r.commission_status, num(r.rate_percent)], ["agreed", "final", 30], "after agreeing");
    eq((await call({ action: "set_rate", code: "HB-P007-20", rate_percent: 150, agreed: true })).status, 400, "rate > 100%");
    return "preliminary → final после «Ставка согласована»; ставка больше 100% отклоняется";
  });

  // ---------------------------------------------------------------- security
  await check("19. Подпись уведомлений: чужой ключ, подмена тела, старое время — отклоняются", async () => {
    const c = buy("cus_X", MONTHLY, "HB-AAKASH-20");
    const before = await count("select count(*) from partners.webhook_events");
    const bad = await pay("payment.succeeded", c.payment.payment_id, { secret: "whsec_" + btoa("another-secret-another-secret-12") });
    const tampered = await pay("payment.succeeded", c.payment.payment_id, { tamper: true });
    const stale = await pay("payment.succeeded", c.payment.payment_id, { ts: Math.floor(Date.now() / 1000) - 3600 });
    eq([bad.status, tampered.status, stale.status], [401, 401, 401], "rejected");
    eq(await count("select count(*) from partners.webhook_events"), before, "nothing stored");
    const wh = new Webhook(await currentSecret());
    const ts = new Date();
    const body = JSON.stringify({ type: "payment.succeeded", data: { payment_id: "pay_x" } });
    await verifyWebhook(await currentSecret(), body, new Headers({ "webhook-id": "msg_ref", "webhook-timestamp": String(Math.floor(ts.getTime() / 1000)), "webhook-signature": wh.sign("msg_ref", ts, body) }));
    eq((await pay("license_key.created", c.payment.payment_id)).body.result, "ignored", "unrelated event");
    const live = await webhook(new Request("https://x/functions/v1/partner-webhook", { method: "POST", body: "{}" }), webhookDeps as never);
    eq(live.status, 503, "live without key -> 503 so Dodo retries later");
    return "401 без записи в базу; подпись совместима с библиотекой standardwebhooks; прочие события игнорируются";
  });

  await check("20. CSV из админки и защита от формул", async () => {
    const r = await call({ action: "csv" });
    eq([r.status, r.headers.get("content-type")], [200, "text/csv; charset=utf-8"], "csv");
    const csv = String(r.body);
    assert(csv.startsWith("﻿row_type,partner,code,"), "header");
    assert(csv.includes("partner_total,Kyle,,,,,EUR,3,11.97,2.07,3.99,6.60,1.98,preliminary,1,4.99,2.97,-0.99,2026-12-31,-0.99"), "Kyle total row");
    eq(toCsv([{ partner: "=HYPERLINK(1)" }]).split("\r\n")[1].split(",")[1], "'=HYPERLINK(1)", "formula injection guarded");
    await Deno.writeTextFile(new URL("./report-sample.csv", import.meta.url), csv);
    return "CSV (UTF-8 BOM) со строками кодов и итогами партнёров; текст вида =… не исполняется в Excel";
  });

  await check("21. Схема partners недоступна публичному API", async () => {
    const [r] = await sql`select has_schema_privilege('anon', 'partners', 'USAGE') as anon, has_schema_privilege('authenticated', 'partners', 'USAGE') as auth`;
    eq([r.anon, r.auth], [false, false], "schema usage");
    return "у ролей anon и authenticated нет доступа к схеме partners";
  });

  await Deno.writeTextFile(new URL("./results.json", import.meta.url), JSON.stringify(results, null, 2));
  await dodo.stop();
  await sql.end();
});
