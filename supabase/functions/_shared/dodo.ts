// Minimal Dodo Payments API client used by the partner functions.
// The API key stays on the server (Edge Function secret); it is never sent to a browser.

export type Mode = "test" | "live";

export class DodoError extends Error {
  constructor(public status: number, message: string, public body?: unknown) {
    super(message);
  }
}

export function dodoBase(mode: Mode): string {
  return mode === "test" ? "https://test.dodopayments.com" : "https://live.dodopayments.com";
}

// deno-lint-ignore no-explicit-any
export type Json = any;

export class Dodo {
  constructor(private base: string, private key: string, private fetchImpl: typeof fetch = fetch) {}

  async request(method: string, path: string, body?: unknown): Promise<Json> {
    const r = await this.fetchImpl(this.base + path, {
      method,
      headers: {
        Authorization: `Bearer ${this.key}`,
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let json: Json = null;
    try {
      json = text ? JSON.parse(text) : null;
    } catch {
      json = text;
    }
    if (!r.ok) throw new DodoError(r.status, `Dodo ${method} ${path.split("?")[0]} -> ${r.status}`, json);
    return json;
  }

  get(path: string) {
    return this.request("GET", path);
  }
  post(path: string, body: unknown) {
    return this.request("POST", path, body);
  }
  patch(path: string, body: unknown) {
    return this.request("PATCH", path, body);
  }

  /** Reads every page of a page_number/page_size list (Dodo caps page_size at 100). */
  async listAll(path: string, maxPages = 20): Promise<{ items: Json[]; complete: boolean }> {
    const items: Json[] = [];
    const sep = path.includes("?") ? "&" : "?";
    for (let page = 0; page < maxPages; page++) {
      const r = await this.get(`${path}${sep}page_size=100&page_number=${page}`);
      const got: Json[] = Array.isArray(r?.items) ? r.items : [];
      items.push(...got);
      if (got.length < 100) return { items, complete: true };
    }
    return { items, complete: false };
  }
}
