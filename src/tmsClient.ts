import { RateLimiter } from "./rateLimiter.js";

export class TmsError extends Error {
  constructor(public status: number, msg: string) { super(msg); }
}

export interface TmsOptions {
  baseUrl: string;
  apiKey: string;
  authHeader?: string;        // adjust once docs are known
  maxAttempts?: number;
  baseDelayMs?: number;
  timeoutMs?: number;
  limiter?: RateLimiter;
  fetchImpl?: typeof fetch;
  onEvent?: (e: { type: string; detail: unknown }) => void; // feeds the shipment timeline
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const retryable = (s: number) => s === 429 || (s >= 500 && s <= 599);

export class TmsClient {
  private o: Required<Omit<TmsOptions, "onEvent">> & Pick<TmsOptions, "onEvent">;

  constructor(opts: TmsOptions) {
    this.o = {
      authHeader: "authorization", maxAttempts: 5, baseDelayMs: 500, timeoutMs: 10000,
      limiter: new RateLimiter(), fetchImpl: fetch, ...opts,
    } as any;
  }

  async request<T = any>(method: string, path: string, body?: unknown, extraHeaders: Record<string, string> = {}): Promise<T> {
    let lastErr: unknown;
    for (let attempt = 1; attempt <= this.o.maxAttempts; attempt++) {
      await this.o.limiter.acquire();
      try {
        const res = await this.o.fetchImpl(this.o.baseUrl + path, {
          method,
          headers: { "content-type": "application/json", [this.o.authHeader]: `Bearer ${this.o.apiKey}`, ...extraHeaders },
          body: body === undefined ? undefined : JSON.stringify(body),
          signal: AbortSignal.timeout(this.o.timeoutMs),
        });
        if (res.ok) return (res.status === 204 ? undefined : await res.json()) as T;
        if (!retryable(res.status)) throw new TmsError(res.status, `${method} ${path} -> ${res.status} ${await res.text()}`);
        const ra = Number(res.headers.get("retry-after"));
        lastErr = new TmsError(res.status, `${method} ${path} -> ${res.status}`);
        this.o.onEvent?.({ type: "tms_retry", detail: { path, attempt, status: res.status } });
        if (attempt < this.o.maxAttempts) await sleep(ra > 0 ? ra * 1000 : this.backoff(attempt));
      } catch (e) {
        if (e instanceof TmsError) throw e;          // non-retryable 4xx
        lastErr = e;                                   // network error / timeout
        this.o.onEvent?.({ type: "tms_retry", detail: { path, attempt, error: String(e) } });
        if (attempt < this.o.maxAttempts) await sleep(this.backoff(attempt));
      }
    }
    throw lastErr;
  }

  private backoff(attempt: number) {
    const exp = this.o.baseDelayMs * 2 ** (attempt - 1);
    return exp / 2 + Math.random() * (exp / 2); // jitter
  }

  // Streams every item across pages. Adapt `next` to the real pagination shape.
  async *paginate<T>(path: string, pick: (page: any) => { items: T[]; next?: string | null }): AsyncGenerator<T> {
    let cursorPath: string | null | undefined = path;
    while (cursorPath) {
      const page = await this.request("GET", cursorPath);
      const { items, next } = pick(page);
      for (const it of items) yield it;
      cursorPath = next ?? null;
    }
  }

  // ---- Dellivery TMS endpoints (from sandbox docs) ----
  async *ndrEvents(status: "open" | "closed" = "open", perPage = 50): AsyncGenerator<any> {
    let page: number | null = 1;
    while (page) {
      const r: any = await this.request("GET", `/v1/ndr?status=${status}&page=${page}&per_page=${perPage}`);
      for (const it of r.items ?? r.data ?? r.events ?? []) yield it;
      page = r.next_page ?? null;
    }
  }
  getShipment(awb: string) { return this.request("GET", `/v1/shipments/${awb}`); }
  getNdr(awb: string) { return this.request("GET", `/v1/ndr?awb=${awb}`); }
  pincode(p: string) { return this.request("GET", `/v1/pincodes/${p}`); }
  reattempt(awb: string, b: { date: string; slot: "morning" | "afternoon" | "evening"; note?: string }, key: string) {
    return this.request("POST", `/v1/shipments/${awb}/reattempt`, b, { "Idempotency-Key": key });
  }
  updateAddress(awb: string, b: { line1: string; landmark?: string; city: string; pincode: string }, key: string) {
    return this.request("POST", `/v1/shipments/${awb}/address`, b, { "Idempotency-Key": key });
  }
  setPrepaid(awb: string, key: string) {
    return this.request("POST", `/v1/shipments/${awb}/payment-mode`, { mode: "prepaid" }, { "Idempotency-Key": key });
  }
  confirmRto(awb: string, reason: string, key: string) {
    return this.request("POST", `/v1/shipments/${awb}/rto`, { reason }, { "Idempotency-Key": key });
  }
  optOut(awb: string, key: string) {
    return this.request("POST", `/v1/shipments/${awb}/opt-out`, {}, { "Idempotency-Key": key });
  }
}
