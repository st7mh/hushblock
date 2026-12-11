// Hushblock — "partner-admin" Edge Function (owner only), used by hushblock.app/admin/.
// Promo codes for bloggers: add codes (created in Dodo right away), stats per code
// (visits, buyers, active subscriptions, renewals, money, commission), payouts and CSV.
//
// Access: a signed-in, verified account whose email is in OWNER_EMAILS (comma-separated);
// without that secret only grytsaims@gmail.com is allowed.
// Dodo API keys: DODO_API_KEY (live, also used by the "account" function), DODO_TEST_API_KEY.
// Provided by Supabase: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEYS), SUPABASE_DB_URL.
// Function setting: "Verify JWT" OFF (the token is checked here, like the "account" function).

import { createClient } from "npm:@supabase/supabase-js@2.118.0";
import postgres from "npm:postgres@3.4.5";
import { Dodo, dodoBase, type Mode } from "../_shared/dodo.ts";
import { handle } from "./handler.ts";

function serviceKey(): string {
  const legacy = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (legacy) return legacy;
  try {
    const keys = JSON.parse(Deno.env.get("SUPABASE_SECRET_KEYS") ?? "{}");
    return keys.default ?? Object.values(keys)[0] ?? "";
  } catch {
    return "";
  }
}

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const admin = createClient(SUPABASE_URL, serviceKey(), { auth: { persistSession: false, autoRefreshToken: false } });
const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 3 });
const owners = (Deno.env.get("OWNER_EMAILS") ?? "grytsaims@gmail.com")
  .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

Deno.serve((req) =>
  handle(req, {
    owners,
    sql,
    getUser: async (token) => {
      const { data, error } = await admin.auth.getUser(token);
      if (error || !data?.user?.email) return null;
      const providers: string[] = (data.user.app_metadata?.providers as string[]) ?? [];
      return { email: data.user.email, verified: !!data.user.email_confirmed_at || providers.includes("google") };
    },
    dodo: (m: Mode) => {
      const key = Deno.env.get(m === "test" ? "DODO_TEST_API_KEY" : "DODO_API_KEY");
      return key ? new Dodo(dodoBase(m), key) : null;
    },
    webhookUrl: (m: Mode) => `${SUPABASE_URL}/functions/v1/partner-webhook${m === "test" ? "?env=test" : ""}`,
  })
);
