// End-to-end tests of partner promo codes in the local test environment:
// real Postgres with the migration, the real partner-webhook and partner-report handlers,
// Standard-Webhooks-signed deliveries, and FakeDodo (fake_dodo.ts) as the Dodo API.
// Run with tests/partners/run.sh (it starts a throwaway Postgres).

import postgres from "npm:postgres@3.4.5";
import { Webhook } from "npm:standardwebhooks@1.0.0";
import { handle as webhook, pgIngest } from "../../supabase/functions/partner-webhook/handler.ts";
import { handle as reportHandler, pgReport, toCsv } from "../../supabase/functions/partner-report/handler.ts";
import { signWebhook, verifyWebhook } from "../../supabase/functions/_shared/standard-webhooks.ts";
import { discountPayload } from "../../tools/partners/discount-config.mjs";
import { BUSINESS, FakeDodo, MONTHLY, YEARLY } from "./fake_dodo.ts";

const DB = Deno.env.get("PARTNERS_TEST_DB_URL");
if (!DB) throw new Error("PARTNERS_TEST_DB_URL is not set (use tests/partners/run.sh)");
const SECRET = "whsec_" + btoa("local-test-signing-secret-32-bytes!!");
const OWNER = "owner@example.com";

const sql = postgres(DB, { prepare: false, max: 4, onnotice: () => {} });
const dodo = new FakeDodo().start();
const results: { check: string; ok: boolean; detail: string }[] = [];

const deps = {
  secret: (m: string) => (m === "test" ? SECRET : undefined),
  apiKey: (m: string) => (m === "test" ? dodo.apiKey : undefined),
  apiBase: () => dodo.base,
  ingest: pgIngest(sql),
  log: () => {},
};

function assert(cond: unknown, msg: string): asserts cond {
  if (!cond) throw new Error(msg);
}
function eq(actual: unknown, expected: unknown, msg: string) {
  const a = JSON.stringify(actual), e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${msg}: expected ${e}, got ${a}`);
}

async function deliver(
  type: string,
  paymentId: string,
  opts: { id?: string; secret?: string; ts?: number; tamper?: boolean; extra?: Record<string, unknown> } = {},
) {
  const body = JSON.stringify({
    business_id: BUSINESS,
    type,
    timestamp: new Date().toISOString(),
    data: { payload_type: type.split(".")[0], payment_id: paymentId, ...(opts.extra ?? {}) },
  });
  const id = opts.id ?? `msg_${crypto.randomUUID()}`;
  const ts = opts.ts ?? Math.floor(Date.now() / 1000);
  const sig = await signWebhook(opts.secret ?? SECRET, id, ts, body);
  const req = new Request("https://example.supabase.co/functions/v1/partner-webhook?env=test", {
    method: "POST",
    headers: { "webhook-id": id, "webhook-timestamp": String(ts), "webhook-signature": sig, "content-type": "application/json" },
    body: opts.tamper ? body.replace(paymentId, paymentId + "x") : body,
  });
  const res = await webhook(req, deps as never);
  return { status: res.status, body: await res.json(), id };
}

async function report() {
  return await pgReport(sql)("test");
}
function row(rows: Record<string, unknown>[], code: string) {
  const r = rows.find((x) => x.row_type === "code" && x.code === code);
  assert(r, `no report row for ${code}`);
  return r;
}
function total(rows: Record<string, unknown>[], partner: string) {
  const r = rows.find((x) => x.row_type === "partner_total" && x.partner === partner);
  assert(r, `no partner_total row for ${partner}`);
  return r;
}
const num = (v: unknown) => Number(v);
async function count(q: string) {
  const [r] = await sql.unsafe(q);
  return Number(Object.values(r)[0]);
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

  // ---------------------------------------------------------------- setup (= sync script in test mode)
  await sql`update partners.settings set monthly_product_id = ${MONTHLY}, yearly_product_id = ${YEARLY} where mode = 'test'`;
  const codes = await sql`select code from partners.codes order by code`;
  for (const { code } of codes) {
    const p = discountPayload(code, MONTHLY);
    const d = dodo.createDiscount({
      code: p.code, amount: p.amount, restricted_to: p.restricted_to,
      subscription_cycles: p.subscription_cycles, per_customer_usage_limit: p.per_customer_usage_limit,
    });
    await sql`update partners.codes set discount_id_test = ${d.discount_id} where code = ${code}`;
  }
  await sql`select partners.assign_code('HB-P007-20', 'Test Blogger', 3000, false, 'blogger@example.com')`;

  // ---------------------------------------------------------------- 1. registry
  await check("1. Ровно 50 уникальных кодов, повторное заполнение без дублей", async () => {
    eq(await count("select count(*) from partners.codes"), 50, "codes");
    eq(await count("select count(distinct code) from partners.codes"), 50, "distinct codes");
    const reserved = await sql`select c.code, p.name from partners.codes c join partners.partners p on p.id = c.partner_id where c.status = 'reserved' order by c.code`;
    eq(reserved.map((r) => r.code), ["HB-AAKASH-20", "HB-DAPHNE-20", "HB-KYLE-20", "HB-LILACH-20", "HB-ROHAN-20", "HB-TIAGO-20"], "reserved codes");
    const free = await sql`select code from partners.codes where code ~ '^HB-P[0-9]{3}-20$' order by code`;
    eq(free.length, 44, "HB-P007..HB-P050");
    eq([free[0].code, free[43].code], ["HB-P007-20", "HB-P050-20"], "range ends");
    const [{ seed_codes }] = await sql`select partners.seed_codes()`;
    eq(seed_codes, 50, "seed again returns 50");
    eq(await count("select count(*) from partners.codes"), 50, "still 50 after re-seed");
    eq(await count("select count(*) from partners.partners where name in ('Lilach','Kyle','Daphne','Tiago','Aakash','Rohan')"), 6, "6 reserved partners, no duplicates");
    const json = JSON.parse(await Deno.readTextFile(new URL("../../tools/partners/codes.json", import.meta.url)));
    eq(json.length, 50, "codes.json has 50 codes");
    eq(new Set(json.map((c: { code: string }) => c.code)).size, 50, "codes.json unique");
    eq(json.map((c: { code: string }) => c.code).sort(), codes.map((c) => c.code).sort(), "codes.json = registry");
    for (const c of json) assert(c.code.length <= 16, `${c.code} fits Dodo's 16 chars`);
    return "50 кодов: 6 зарезервированных + HB-P007-20…HB-P050-20; seed_codes() повторно → 50";
  });

  await check("2. Настройки скидки в Dodo: 20%, только Monthly, 1 цикл, 1 раз на покупателя", () => {
    const p = discountPayload("HB-KYLE-20", MONTHLY);
    eq([p.type, p.amount, p.restricted_to, p.subscription_cycles, p.per_customer_usage_limit, p.usage_limit],
      ["percentage", 2000, [MONTHLY], 1, 1, null], "discount payload");
    return Promise.resolve("type=percentage amount=2000 restricted_to=[Monthly] subscription_cycles=1 per_customer_usage_limit=1");
  });

  // ---------------------------------------------------------------- 2. first month discounted, renewal full price
  let kyleSubA = "", kylePayA = "";
  await check("3. Скидка на первый платёж и обычная цена при продлении", async () => {
    const c = dodo.checkout("cus_A", MONTHLY, "HB-KYLE-20");
    assert(!("error" in c), "checkout failed");
    kyleSubA = c.subscription_id;
    kylePayA = c.payment.payment_id;
    eq(c.payment.total_amount, 399, "first month price (4.99 − 20%)");
    const r1 = await deliver("payment.succeeded", kylePayA);
    eq([r1.status, r1.body.result], [200, "first"], "first payment webhook");
    const ren = dodo.renew(kyleSubA);
    eq(ren.total_amount, 499, "renewal price");
    eq(ren.discounts, null, "no discount on renewal");
    const r2 = await deliver("payment.succeeded", ren.payment_id);
    eq([r2.status, r2.body.result], [200, "renewal"], "renewal webhook");
    const k = row(await report(), "HB-KYLE-20");
    eq([k.first_paid_subscriptions, num(k.payments_total), num(k.taxes), num(k.commission_base), num(k.commission), k.renewals, num(k.renewals_total)],
      [1, 3.99, 0.69, 3.3, 0.99, 1, 4.99], "Kyle row");
    return "1-й месяц €3.99 (−20%), продление €4.99; комиссия 30% × (3.99 − НДС 0.69) = €0.99; продление показано отдельно, без начисления";
  });

  // ---------------------------------------------------------------- 3. yearly
  await check("4. Годовой план без скидки", async () => {
    const c = dodo.checkout("cus_Y", YEARLY, "HB-KYLE-20");
    eq("error" in c ? c.error : "accepted", "not_applicable", "code on Yearly");
    const plain = dodo.checkout("cus_Y", YEARLY);
    assert(!("error" in plain), "yearly checkout");
    eq(plain.payment.total_amount, 2999, "yearly full price");
    const r = await deliver("payment.succeeded", plain.payment.payment_id);
    eq(r.body.result, "not_partner", "yearly without code is not a partner sale");
    // Even if a Yearly payment ever carried a partner discount, no commission.
    const d = dodo.discounts.get("HB-LILACH-20")!;
    const saved = d.restricted_to;
    d.restricted_to = [];
    const forced = dodo.checkout("cus_Y2", YEARLY, "HB-LILACH-20");
    d.restricted_to = saved;
    assert(!("error" in forced), "forced");
    const r2 = await deliver("payment.succeeded", forced.payment.payment_id);
    eq(r2.body.result, "not_eligible", "yearly with a partner discount");
    const [p] = await sql`select reason from partners.payments where payment_id = ${forced.payment.payment_id}`;
    eq(p.reason, "product", "reason");
    eq(num(row(await report(), "HB-LILACH-20").commission), 0, "no commission for Yearly");
    return "Dodo не принимает код на Yearly (restricted_to); годовой платёж с кодом учитывается как not_eligible, комиссия 0";
  });

  // ---------------------------------------------------------------- 4. reuse
  await check("5. Повторное использование: тот же покупатель — нет, разные — да", async () => {
    const again = dodo.checkout("cus_A", MONTHLY, "HB-KYLE-20");
    eq("error" in again ? again.error : "accepted", "usage_limit", "same buyer second time");
    for (const cus of ["cus_B", "cus_C"]) {
      const c = dodo.checkout(cus, MONTHLY, "HB-KYLE-20");
      assert(!("error" in c), `${cus} checkout`);
      eq(c.payment.total_amount, 399, `${cus} price`);
      const r = await deliver("payment.succeeded", c.payment.payment_id);
      eq(r.body.result, "first", `${cus} first`);
    }
    // If Dodo ever let the same buyer through twice, the ledger still pays commission once.
    const d = dodo.discounts.get("HB-KYLE-20")!;
    d.uses.set("cus_A", 0);
    const twice = dodo.checkout("cus_A", MONTHLY, "HB-KYLE-20");
    assert(!("error" in twice), "forced repeat");
    const r = await deliver("payment.succeeded", twice.payment.payment_id);
    eq(r.body.result, "not_eligible", "repeat buyer");
    const k = row(await report(), "HB-KYLE-20");
    eq([k.first_paid_subscriptions, num(k.commission)], [3, 2.97], "Kyle after B and C");
    return "cus_A второй раз: Dodo отклоняет (per_customer_usage_limit=1), а в учёте — not_eligible; cus_B и cus_C: по €3.99, у Kyle 3 первые подписки";
  });

  // ---------------------------------------------------------------- 5. attribution
  let blogPay = "", daphnePay = "";
  await check("6. Правильная привязка к блогеру по discount_id", async () => {
    const e = dodo.checkout("cus_E", MONTHLY, "HB-P007-20");
    assert(!("error" in e), "E");
    blogPay = e.payment.payment_id;
    eq((await deliver("payment.succeeded", blogPay)).body.result, "first", "E");
    const f = dodo.checkout("cus_F", MONTHLY, "HB-DAPHNE-20");
    assert(!("error" in f), "F");
    daphnePay = f.payment.payment_id;
    eq((await deliver("payment.succeeded", daphnePay)).body.result, "first", "F");
    const none = dodo.checkout("cus_N", MONTHLY);
    assert(!("error" in none), "N");
    eq((await deliver("payment.succeeded", none.payment.payment_id)).body.result, "not_partner", "no code");
    const rows = await sql`select p.payment_id, p.code, pa.name from partners.payments p join partners.partners pa on pa.id = p.partner_id where p.payment_id in ${sql([blogPay, daphnePay])}`;
    const by = Object.fromEntries(rows.map((r) => [r.payment_id, `${r.code}→${r.name}`]));
    eq([by[blogPay], by[daphnePay]], ["HB-P007-20→Test Blogger", "HB-DAPHNE-20→Daphne"], "attribution");
    const rep = await report();
    eq(row(rep, "HB-P007-20").partner, "Test Blogger", "report partner");
    eq(row(rep, "HB-DAPHNE-20").partner, "Daphne", "report partner");
    return "HB-P007-20 → Test Blogger, HB-DAPHNE-20 → Daphne; оплата без кода в учёт не попадает";
  });

  // ---------------------------------------------------------------- 6. duplicate delivery
  await check("7. Повторная доставка уведомления не создаёт второго начисления", async () => {
    const first = dodo.checkout("cus_G", MONTHLY, "HB-ROHAN-20");
    assert(!("error" in first), "G");
    const id = `msg_dup_${crypto.randomUUID()}`;
    const a = await deliver("payment.succeeded", first.payment.payment_id, { id });
    const b = await deliver("payment.succeeded", first.payment.payment_id, { id });
    const c = await deliver("payment.succeeded", first.payment.payment_id); // same event, new webhook-id
    const parallel = await Promise.all([1, 2, 3].map(() => deliver("payment.succeeded", first.payment.payment_id, { id: `${id}-p` })));
    eq([a.body.result, b.body.result, c.body.result], ["first", "duplicate", "updated"], "results");
    eq(parallel.map((p) => p.body.result).sort(), ["duplicate", "duplicate", "updated"], "3 parallel deliveries");
    eq(await count(`select count(*) from partners.payments where payment_id = '${first.payment.payment_id}'`), 1, "one row");
    const r = row(await report(), "HB-ROHAN-20");
    eq([r.first_paid_subscriptions, num(r.commission)], [1, 0.99], "Rohan once");
    return "тот же webhook-id → duplicate; новый webhook-id того же платежа → updated; 3 параллельные доставки → одна запись; комиссия €0.99 один раз";
  });

  // ---------------------------------------------------------------- 7. refunds
  await check("8. Частичный возврат пересчитывает комиссию, полный — обнуляет", async () => {
    const ref1 = dodo.refund(daphnePay, 200);
    const r1 = await deliver("refund.succeeded", daphnePay, { extra: { refund_id: ref1.refund_id } });
    eq(r1.body.result, "updated", "partial refund webhook");
    let d = row(await report(), "HB-DAPHNE-20");
    // base = (3.99 − 0.69) × (3.99 − 2.00) / 3.99 = 1.65; 30% = 0.495 → 0.50
    eq([num(d.refunds_and_chargebacks), num(d.commission_base), num(d.commission)], [2, 1.65, 0.5], "after partial");
    const again = await deliver("refund.succeeded", daphnePay, { extra: { refund_id: ref1.refund_id } });
    eq(again.body.result, "updated", "same refund again");
    d = row(await report(), "HB-DAPHNE-20");
    eq(num(d.refunds_and_chargebacks), 2, "refund counted once");
    const ref2 = dodo.refund(daphnePay, 199);
    await deliver("refund.succeeded", daphnePay, { extra: { refund_id: ref2.refund_id } });
    d = row(await report(), "HB-DAPHNE-20");
    eq([num(d.refunds_and_chargebacks), num(d.commission_base), num(d.commission), d.first_paid_subscriptions], [3.99, 0, 0, 1], "after full");
    return "возврат €2.00 из €3.99 → база €1.65, комиссия €0.50; повтор того же возврата не удваивает; полный возврат → комиссия €0";
  });

  await check("9. Чарджбэк (dispute lost) тоже вычитается", async () => {
    await deliver("dispute.opened", blogPay, { extra: { dispute_id: dodo.dispute(blogPay, "dispute_opened", "3.99").dispute_id } });
    eq(num(row(await report(), "HB-P007-20").commission), 0.99, "open dispute does not reduce yet");
    dodo.dispute(blogPay, "dispute_lost", "3.99");
    await deliver("dispute.lost", blogPay);
    const b = row(await report(), "HB-P007-20");
    eq([num(b.refunds_and_chargebacks), num(b.commission)], [3.99, 0], "after lost dispute");
    return "открытый спор не уменьшает комиссию; проигранный спор → комиссия €0";
  });

  // ---------------------------------------------------------------- 8. payouts and later corrections
  await check("10. Выплата отмечена → возврат после неё виден корректировкой в следующем отчёте", async () => {
    let k = total(await report(), "Kyle");
    eq([num(k.commission), num(k.to_pay), k.commission_status], [2.97, 2.97, "preliminary"], "Kyle before payout");
    await sql`select partners.record_payout('Kyle', '2026-12-31', 2.97, 'EUR', 'December', 'test')`;
    k = total(await report(), "Kyle");
    eq([num(k.paid_out), num(k.to_pay), num(k.adjustment_after_last_payout)], [2.97, 0, 0], "after payout");
    await new Promise((r) => setTimeout(r, 20));
    dodo.refund(kylePayA, 399);
    await deliver("refund.succeeded", kylePayA);
    k = total(await report(), "Kyle");
    eq([num(k.commission), num(k.paid_out), num(k.adjustment_after_last_payout), num(k.to_pay), k.last_payout_on],
      [1.98, 2.97, -0.99, -0.99, "2026-12-31"], "after refund");
    return "выплачено €2.97; затем полный возврат одной продажи → корректировка −€0.99, к выплате −€0.99 (зачтётся в следующей выплате)";
  });

  // ---------------------------------------------------------------- trials
  await check("11. Пробный период: скидка идёт на первый оплаченный месяц", async () => {
    // In Hushblock the 7-day trial is in the app (no card): the first Dodo payment is the
    // first paid month — covered by check 3. If a Dodo-side trial were added, the 0 payment
    // must not take the commission, the first paid one must.
    const c = dodo.checkout("cus_T", MONTHLY, "HB-TIAGO-20", { trial: true });
    assert(!("error" in c), "trial checkout");
    eq(c.payment.total_amount, 0, "trial charge");
    eq((await deliver("payment.succeeded", c.payment.payment_id)).body.result, "trial", "0 payment");
    const paid = dodo.renew(c.subscription_id);
    eq(paid.total_amount, 399, "first paid month discounted");
    eq((await deliver("payment.succeeded", paid.payment_id)).body.result, "first", "first paid");
    const next = dodo.renew(c.subscription_id);
    eq(next.total_amount, 499, "then full price");
    eq((await deliver("payment.succeeded", next.payment_id)).body.result, "renewal", "renewal");
    const t2 = row(await report(), "HB-TIAGO-20");
    eq([t2.first_paid_subscriptions, num(t2.commission), t2.renewals], [1, 0.99, 1], "Tiago");
    return "платёж €0 → trial (без комиссии); первый оплаченный месяц €3.99 → first, комиссия €0.99; дальше €4.99 → продление";
  });

  // ---------------------------------------------------------------- guards
  await check("12. Использованный код нельзя передать другому партнёру", async () => {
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
        errors.push((e as Error).message.split(" ").slice(0, 4).join(" "));
      }
    }
    assert(!errors.includes("allowed"), `a change went through: ${errors}`);
    // A free code used before anyone had it cannot be handed out later.
    const u = dodo.checkout("cus_U", MONTHLY, "HB-P050-20");
    assert(!("error" in u), "U");
    eq((await deliver("payment.succeeded", u.payment.payment_id)).body.result, "first", "unassigned code sale");
    let blocked = false;
    try {
      await sql`select partners.assign_code('HB-P050-20', 'Late Blogger')`;
    } catch {
      blocked = true;
    }
    assert(blocked, "assigning a used free code must fail");
    eq(row(await report(), "HB-P050-20").commission_status, "no partner", "unassigned sale has no commission");
    // An unused free code can be given to a blogger.
    await sql`select partners.assign_code('HB-P008-20', 'New Blogger')`;
    const [c] = await sql`select c.status, p.name from partners.codes c join partners.partners p on p.id = c.partner_id where code = 'HB-P008-20'`;
    eq([c.status, c.name], ["assigned", "New Blogger"], "free code assigned");
    return "переназначение, освобождение, прямой UPDATE и удаление использованного кода блокируются; свободный HB-P008-20 назначается";
  });

  await check("13. Ставка: предварительная, пока не согласована", async () => {
    eq(row(await report(), "HB-P007-20").commission_status, "preliminary", "before");
    await sql`select partners.set_rate('HB-P007-20', 3000, true)`;
    const r = row(await report(), "HB-P007-20");
    eq([r.rate_status, r.commission_status, num(r.rate_percent)], ["agreed", "final", 30], "after agreeing");
    return "до согласования — preliminary; после set_rate(…, true) — final";
  });

  // ---------------------------------------------------------------- webhook security
  await check("14. Подпись: чужой секрет, подмена тела и старое время — отклоняются", async () => {
    const c = dodo.checkout("cus_S", MONTHLY, "HB-AAKASH-20");
    assert(!("error" in c), "S");
    const before = await count("select count(*) from partners.webhook_events");
    const bad = await deliver("payment.succeeded", c.payment.payment_id, { secret: "whsec_" + btoa("another-secret-another-secret-12") });
    const tampered = await deliver("payment.succeeded", c.payment.payment_id, { tamper: true });
    const stale = await deliver("payment.succeeded", c.payment.payment_id, { ts: Math.floor(Date.now() / 1000) - 3600 });
    eq([bad.status, tampered.status, stale.status], [401, 401, 401], "rejected");
    eq(await count("select count(*) from partners.webhook_events"), before, "nothing stored");
    // Compatible with the reference Standard Webhooks library.
    const wh = new Webhook(SECRET);
    const ts = new Date();
    const body = JSON.stringify({ type: "payment.succeeded", data: { payment_id: "pay_x" } });
    const sig = wh.sign("msg_ref", ts, body);
    await verifyWebhook(SECRET, body, new Headers({ "webhook-id": "msg_ref", "webhook-timestamp": String(Math.floor(ts.getTime() / 1000)), "webhook-signature": sig }));
    const ignored = await deliver("subscription.renewed", c.payment.payment_id);
    eq([ignored.status, ignored.body.result], [200, "ignored"], "unrelated event");
    const r = new Request("https://x/functions/v1/partner-webhook", { method: "POST", body: "{}" });
    eq((await webhook(r, deps as never)).status, 503, "live not configured -> 503 so Dodo retries later");
    return "401 без записи в базу; подпись совместима с библиотекой standardwebhooks; прочие события → ignored; не настроено → 503";
  });

  // ---------------------------------------------------------------- report access + CSV
  await check("15. Отчёт закрыт: только владелец, выгрузка CSV", async () => {
    const users: Record<string, { email: string; verified: boolean }> = {
      tok_owner: { email: OWNER, verified: true },
      tok_other: { email: "someone@example.com", verified: true },
      tok_unverified: { email: OWNER, verified: false },
    };
    const rdeps = { owners: [OWNER], getUser: (t: string) => Promise.resolve(users[t] ?? null), report: pgReport(sql) };
    const call = (token?: string, q = "env=test") =>
      reportHandler(new Request(`https://x/functions/v1/partner-report?${q}`, { headers: token ? { Authorization: `Bearer ${token}` } : {} }), rdeps);
    eq([(await call()).status, (await call("tok_other")).status, (await call("tok_unverified")).status], [401, 403, 403], "no access");
    const ok = await call("tok_owner");
    eq(ok.status, 200, "owner JSON");
    const j = await ok.json();
    assert(j.rows.length > 0, "rows");
    const csvRes = await call("tok_owner", "env=test&format=csv");
    eq(csvRes.headers.get("content-type"), "text/csv; charset=utf-8", "csv type");
    const csv = await csvRes.text();
    assert(csv.startsWith("﻿row_type,partner,code,"), "csv header");
    assert(csv.includes("code,Kyle,HB-KYLE-20,reserved,30.00,preliminary,EUR,3,11.97,2.07,3.99,6.60,1.98,preliminary,1,4.99"), "Kyle CSV row");
    assert(csv.includes("partner_total,Kyle,,,,,EUR,3,11.97,2.07,3.99,6.60,1.98,preliminary,1,4.99,2.97,-0.99,2026-12-31,-0.99"), "Kyle total row");
    eq(toCsv([{ partner: "=HYPERLINK(1)" }]).split("\r\n")[1].split(",")[1], "'=HYPERLINK(1)", "formula injection guarded");
    await Deno.writeTextFile(new URL("./report-sample.csv", import.meta.url), csv);
    return "нет токена → 401; не владелец/не подтверждён → 403; владелец → JSON и CSV (UTF-8 BOM)";
  });

  // ---------------------------------------------------------------- API exposure
  await check("16. Схема partners недоступна ролям anon/authenticated", async () => {
    const [r] = await sql`select has_schema_privilege('anon', 'partners', 'USAGE') as anon, has_schema_privilege('authenticated', 'partners', 'USAGE') as auth`;
    eq([r.anon, r.auth], [false, false], "schema usage");
    return "нет USAGE на схему partners для anon и authenticated";
  });

  await Deno.writeTextFile(new URL("./results.json", import.meta.url), JSON.stringify(results, null, 2));
  await dodo.stop();
  await sql.end();
});
