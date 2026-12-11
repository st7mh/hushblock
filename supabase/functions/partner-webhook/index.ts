// Hushblock — "partner-webhook" Edge Function.
// Receives Dodo Payments webhooks and records partner promo-code sales in the private
// "partners" schema (see supabase/migrations/20261211220000_partner_promo_codes.sql).
//
// The webhook endpoint in Dodo and its signing secret are set up by the partner-admin
// function (the secret is kept in Supabase Vault). An env secret overrides it if present:
//   DODO_WEBHOOK_SECRET / DODO_TEST_WEBHOOK_SECRET.
// Dodo API keys: DODO_API_KEY (live, also used by the "account" function), DODO_TEST_API_KEY.
// Provided by Supabase: SUPABASE_DB_URL.
// Function setting: "Verify JWT" OFF (Dodo signs its requests; the signature is checked here).

import postgres from "npm:postgres@3.4.5";
import { Dodo, dodoBase, type Mode } from "../_shared/dodo.ts";
import { webhookSecret } from "../_shared/partners.ts";
import { handle, pgIngest } from "./handler.ts";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2 });
const env = (name: string) => Deno.env.get(name);

Deno.serve((req) =>
  handle(req, {
    secret: (m: Mode) => webhookSecret(sql, m, env),
    dodo: (m: Mode) => {
      const key = env(m === "test" ? "DODO_TEST_API_KEY" : "DODO_API_KEY");
      return key ? new Dodo(dodoBase(m), key) : null;
    },
    ingest: pgIngest(sql),
  })
);
