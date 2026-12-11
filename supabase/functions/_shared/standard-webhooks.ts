// Verifies Dodo Payments webhooks. Dodo follows the Standard Webhooks spec
// (https://www.standardwebhooks.com): headers webhook-id, webhook-timestamp and
// webhook-signature ("v1,<base64 HMAC-SHA256>", several separated by spaces), signed over
// "<webhook-id>.<webhook-timestamp>.<raw body>" with the endpoint secret ("whsec_<base64>").

export class WebhookVerificationError extends Error {}

const TOLERANCE_SECONDS = 5 * 60;

function b64decode(s: string): Uint8Array<ArrayBuffer> {
  const bin = atob(s);
  const out = new Uint8Array(new ArrayBuffer(bin.length));
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

function b64encode(bytes: Uint8Array): string {
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin);
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return diff === 0;
}

export async function signWebhook(secret: string, id: string, timestamp: number, payload: string): Promise<string> {
  const raw = secret.startsWith("whsec_") ? secret.slice("whsec_".length) : secret;
  let keyBytes: Uint8Array<ArrayBuffer>;
  try {
    keyBytes = b64decode(raw);
  } catch {
    throw new WebhookVerificationError("Webhook secret is not valid base64");
  }
  const key = await crypto.subtle.importKey("raw", keyBytes, { name: "HMAC", hash: "SHA-256" }, false, ["sign"]);
  const mac = await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(`${id}.${timestamp}.${payload}`));
  return `v1,${b64encode(new Uint8Array(mac))}`;
}

/** Throws WebhookVerificationError unless the request was signed with `secret`. */
export async function verifyWebhook(
  secret: string,
  payload: string,
  headers: Headers,
  nowSeconds = Math.floor(Date.now() / 1000),
): Promise<{ id: string; timestamp: number }> {
  const id = headers.get("webhook-id") ?? "";
  const ts = headers.get("webhook-timestamp") ?? "";
  const sigHeader = headers.get("webhook-signature") ?? "";
  if (!id || !ts || !sigHeader) throw new WebhookVerificationError("Missing webhook headers");
  if (!/^\d+$/.test(ts)) throw new WebhookVerificationError("Bad webhook-timestamp");
  const timestamp = Number(ts);
  if (Math.abs(nowSeconds - timestamp) > TOLERANCE_SECONDS) {
    throw new WebhookVerificationError("Webhook timestamp is too old or in the future");
  }
  const expected = (await signWebhook(secret, id, timestamp, payload)).slice(3);
  for (const part of sigHeader.split(" ")) {
    const [version, signature] = part.split(",", 2);
    if (version === "v1" && signature && safeEqual(signature, expected)) return { id, timestamp };
  }
  throw new WebhookVerificationError("Signature does not match");
}
