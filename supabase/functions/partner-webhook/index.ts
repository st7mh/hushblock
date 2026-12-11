// Hushblock — "partner-webhook" Edge Function.
// Receives Dodo Payments webhooks and records partner promo-code sales in the private
// "partners" schema (see supabase/migrations/20261211220000_partner_promo_codes.sql).
//
// Endpoint URLs to add in Dodo → Developer → Webhooks:
//   test mode: https://<project>.supabase.co/functions/v1/partner-webhook?env=test
//   live mode: https://<project>.supabase.co/functions/v1/partner-webhook
// Events: payment.succeeded, refund.succeeded, refund.failed, dispute.* (others are ignored).
//
// Secrets (Supabase → Edge Functions → Secrets):
//   DODO_WEBHOOK_SECRET        – signing secret of the live endpoint (whsec_…)
//   DODO_API_KEY               – live API key (already used by the "account" function)
//   DODO_TEST_WEBHOOK_SECRET   – signing secret of the test-mode endpoint
//   DODO_TEST_API_KEY          – test-mode API key
// Provided by Supabase: SUPABASE_DB_URL.
// Function setting: "Verify JWT" OFF (Dodo signs its requests; the signature is checked here).

import postgres from "npm:postgres@3.4.5";
import { handle, type Mode, pgIngest } from "./handler.ts";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2 });

Deno.serve((req) =>
  handle(req, {
    secret: (m: Mode) => Deno.env.get(m === "test" ? "DODO_TEST_WEBHOOK_SECRET" : "DODO_WEBHOOK_SECRET"),
    apiKey: (m: Mode) => Deno.env.get(m === "test" ? "DODO_TEST_API_KEY" : "DODO_API_KEY"),
    apiBase: (m: Mode) => m === "test" ? "https://test.dodopayments.com" : "https://live.dodopayments.com",
    ingest: pgIngest(sql),
  })
);
