// Hushblock — "partner-track" Edge Function (public).
// Counts visits through partner links and clicks on "Get Pro monthly" per promo code and day.
// No personal data is stored. Provided by Supabase: SUPABASE_DB_URL.
// Function setting: "Verify JWT" OFF (public counter; it only increments per-code counters).

import postgres from "npm:postgres@3.4.5";
import { handle, pgTrack } from "./handler.ts";

const sql = postgres(Deno.env.get("SUPABASE_DB_URL")!, { prepare: false, max: 2 });

Deno.serve((req) => handle(req, { track: pgTrack(sql) }));
