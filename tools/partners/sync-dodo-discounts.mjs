#!/usr/bin/env node
// Creates the partner discount codes in Dodo Payments and prints the SQL that stores
// their Dodo discount IDs in partners.codes. Safe to run again: a code that already
// exists in Dodo is looked up, not created twice.
//
//   DODO_API_KEY=... node tools/partners/sync-dodo-discounts.mjs --env test --monthly pdt_xxx [--codes HB-KYLE-20,HB-P007-20 | --all]
//
// --env test   uses https://test.dodopayments.com (test mode, no real money)
// --env live   uses https://live.dodopayments.com — run it only after the go-ahead for live codes
// By default only codes that are reserved or assigned in the registry are synced; free codes
// stay inactive in Dodo until they are given to a blogger. --codes picks exact codes.
// The key is read from the environment and never printed or written anywhere.

import { readFileSync } from "node:fs";
import { discountPayload } from "../../supabase/functions/_shared/discount-config.js";

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, all) => {
    if (a.startsWith("--")) acc.push([a.slice(2), all[i + 1] && !all[i + 1].startsWith("--") ? all[i + 1] : true]);
    return acc;
  }, []),
);
const env = args.env;
if (env !== "test" && env !== "live") {
  console.error("Use --env test or --env live");
  process.exit(2);
}
const monthly = args.monthly || (env === "live" ? "pdt_0NrmYGNB15mZohFfnClwT" : "");
if (!monthly) {
  console.error("Pass --monthly <test-mode Monthly Pro product id>");
  process.exit(2);
}
const key = process.env.DODO_API_KEY;
if (!key) {
  console.error("Set DODO_API_KEY in the environment (a " + env + "-mode key).");
  process.exit(2);
}
const base = env === "live" ? "https://live.dodopayments.com" : "https://test.dodopayments.com";

const all = JSON.parse(readFileSync(new URL("./codes.json", import.meta.url), "utf8"));
let codes;
if (typeof args.codes === "string") codes = args.codes.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
else if (args.all) codes = all.map((c) => c.code);
else codes = all.filter((c) => c.status !== "free").map((c) => c.code);
for (const c of codes) if (!all.some((x) => x.code === c)) throw new Error(`${c} is not in the registry`);

async function dodo(method, path, body) {
  const r = await fetch(base + path, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const text = await r.text();
  return { ok: r.ok, status: r.status, json: text ? JSON.parse(text) : null };
}

const column = env === "live" ? "discount_id_live" : "discount_id_test";
const sql = [];
for (const code of codes) {
  const want = discountPayload(code, monthly);
  let d = await dodo("GET", `/discounts/code/${encodeURIComponent(code)}`);
  if (d.status === 404) d = await dodo("POST", "/discounts", want);
  if (!d.ok) {
    console.error(`${code}: Dodo answered ${d.status}`, d.json);
    process.exitCode = 1;
    continue;
  }
  const got = d.json;
  const problems = [];
  if (got.type !== "percentage" || got.amount !== want.amount) problems.push("amount");
  if (JSON.stringify(got.restricted_to ?? []) !== JSON.stringify(want.restricted_to)) problems.push("restricted_to");
  if (got.subscription_cycles !== 1) problems.push("subscription_cycles");
  if (got.per_customer_usage_limit !== 1) problems.push("per_customer_usage_limit");
  if (problems.length) {
    console.error(`${code}: exists in Dodo with different settings (${problems.join(", ")}); fix it in Dodo first.`);
    process.exitCode = 1;
    continue;
  }
  console.error(`${code}: ${got.discount_id}`);
  sql.push(`update partners.codes set ${column} = '${got.discount_id}' where code = '${code}';`);
}
console.log(`-- Run in Supabase → SQL editor (${env} mode)\nbegin;\n${sql.join("\n")}\ncommit;`);
