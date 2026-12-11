// Settings of every partner discount in Dodo Payments (POST /discounts).
// Used by sync-dodo-discounts.mjs and checked by the tests in tests/partners.
//
//   type percentage, amount 2000      -> 20% off (Dodo counts in basis points)
//   restricted_to [Monthly Pro]       -> the code does not work on Yearly Pro
//   subscription_cycles 1             -> only the first billing cycle is discounted;
//                                        renewals are charged the normal price
//   per_customer_usage_limit 1        -> once per buyer; different buyers may all use it
//   usage_limit null                  -> no overall cap

export const DISCOUNT_BPS = 2000;

export function discountPayload(code, monthlyProductId) {
  if (!/^HB-[A-Z0-9]{2,10}-20$/.test(code) || code.length > 16) throw new Error(`Bad code ${code}`);
  if (!monthlyProductId) throw new Error("monthlyProductId is required");
  return {
    code,
    name: `Hushblock partner ${code}`,
    type: "percentage",
    amount: DISCOUNT_BPS,
    restricted_to: [monthlyProductId],
    subscription_cycles: 1,
    per_customer_usage_limit: 1,
    usage_limit: null,
    customer_eligibility: "any",
    preserve_on_plan_change: false,
    metadata: { source: "hushblock-partners", partner_code: code },
  };
}
