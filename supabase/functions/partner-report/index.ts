// Hushblock — "partner-report" Edge Function (owner only).
// Partner promo-code report: per blogger and code — first paid subscriptions, payments,
// taxes, refunds/chargebacks, currency, rate, commission (preliminary until the rate is
// agreed), renewals, payouts and the amount still to pay. ?format=csv downloads a CSV.
//
// Secrets: OWNER_EMAILS – comma-separated emails that may open the report.
// Provided by Supabase: SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY (or SUPABASE_SECRET_KEYS), SUPABASE_DB_URL.
// Function setting: "Verify JWT" OFF (the token is checked here, like the "account" function).

import { createClient } from "npm:@supabase/supabase-js@2.118.0";
import postgres from "npm:postgres@3.4.5";
import { handle, pgReport } from "./handler.ts";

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

const admin = createClient(Deno.env.get("SUPABASE_URL")!, serviceKey(), {
  auth: { persistSession: false, autoRefreshToken: false },
});
const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2 });
const owners = (Deno.env.get("OWNER_EMAILS") ?? "")
  .split(",").map((s) => s.trim().toLowerCase()).filter(Boolean);

Deno.serve((req) =>
  handle(req, {
    owners,
    getUser: async (token) => {
      const { data, error } = await admin.auth.getUser(token);
      if (error || !data?.user?.email) return null;
      const providers: string[] = (data.user.app_metadata?.providers as string[]) ?? [];
      return { email: data.user.email, verified: !!data.user.email_confirmed_at || providers.includes("google") };
    },
    report: pgReport(sql),
  })
);
