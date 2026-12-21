import { createHash } from "node:crypto";

type Status = "pending" | "done";
interface Row { status: Status; result?: unknown }

// In-memory for now; swap for SQLite/Postgres table `writes(key primary key, status, result)`.
export class WriteLedger {
  private rows = new Map<string, Row>();
  get(k: string) { return this.rows.get(k); }
  set(k: string, r: Row) { this.rows.set(k, r); }
}

export const writeKey = (awb: string, action: string, params: unknown) =>
  `${awb}:${action}:${createHash("sha256").update(JSON.stringify(params)).digest("hex").slice(0, 16)}`;

export interface IdempotentWriteArgs<T> {
  ledger: WriteLedger;
  awb: string;
  action: string;
  params: unknown;
  send: (key: string) => Promise<T>;            // performs the TMS write (pass key as Idempotency-Key if supported)
  alreadyApplied: () => Promise<T | null>;      // reads shipment back; returns result if desired state already exists
  log?: (type: string, detail?: unknown) => void;
}

export async function idempotentWrite<T>(a: IdempotentWriteArgs<T>): Promise<T> {
  const key = writeKey(a.awb, a.action, a.params);
  const row = a.ledger.get(key);
  if (row?.status === "done") { a.log?.("write_skipped_duplicate", { key }); return row.result as T; }

  // A previous attempt may have succeeded with a lost response: verify before sending again.
  if (row?.status === "pending") {
    const applied = await a.alreadyApplied();
    if (applied) { a.ledger.set(key, { status: "done", result: applied }); a.log?.("write_confirmed_by_readback", { key }); return applied; }
  }
  a.ledger.set(key, { status: "pending" });
  try {
    const result = await a.send(key);
    a.ledger.set(key, { status: "done", result });
    a.log?.("write_done", { key });
    return result;
  } catch (e) {
    // Response may have been lost after a successful write: read back before giving up.
    const applied = await a.alreadyApplied().catch(() => null);
    if (applied) { a.ledger.set(key, { status: "done", result: applied }); a.log?.("write_confirmed_by_readback", { key }); return applied; }
    a.log?.("write_failed", { key, error: String(e) });
    throw e;
  }
}
