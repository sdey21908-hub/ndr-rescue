// Performs agent actions against the TMS. Every write is idempotent: deterministic key + ledger + read-back.
import type { Action } from "./agent.js";
import { idempotentWrite, type WriteLedger } from "./ledger.js";

export interface Tms {
  getNdr(awb: string): Promise<any>;
  getShipment(awb: string): Promise<any>;
  pincode(p: string): Promise<any>;
  reattempt(awb: string, b: { date: string; slot: "morning" | "afternoon" | "evening"; note?: string }, key: string): Promise<any>;
  updateAddress(awb: string, b: { line1: string; landmark?: string; city: string; pincode: string }, key: string): Promise<any>;
  setPrepaid(awb: string, key: string): Promise<any>;
  confirmRto(awb: string, reason: string, key: string): Promise<any>;
  optOut(awb: string, key: string): Promise<any>;
}

// TODO(verify with the pincode endpoint): the field name for serviceability is assumed here.
export async function pincodeServiceable(tms: Tms, pincode: string): Promise<boolean> {
  try { const r = await tms.pincode(pincode); return !!(r?.serviceable ?? r?.is_serviceable ?? r?.ok ?? false); }
  catch (e: any) { if (e?.status === 404 || e?.status === 400) return false; throw e; }
}

export async function execute(tms: Tms, ledger: WriteLedger, awb: string, city: string, a: Action, log: (t: string, d?: unknown) => void) {
  const read = () => tms.getShipment(awb);
  const w = <T>(action: string, params: unknown, send: (k: string) => Promise<T>, applied: (sh: any) => boolean) =>
    idempotentWrite<any>({ ledger, awb, action, params, log, send, alreadyApplied: async () => { const sh = await read(); return applied(sh) ? sh : null; } });

  switch (a.type) {
    case "reattempt":
      return w("reattempt", { date: a.date, slot: a.slot }, (k) => tms.reattempt(awb, { date: a.date, slot: a.slot, note: "Booked via WhatsApp agent" }, k),
        (sh) => sh.next_attempt?.date === a.date && sh.next_attempt?.slot === a.slot);
    case "address":
      return w("address", { line1: a.line1, landmark: a.landmark, pincode: a.pincode, city }, (k) => tms.updateAddress(awb, { line1: a.line1, landmark: a.landmark, city, pincode: a.pincode }, k),
        (sh) => sh.address?.line1 === a.line1 && sh.address?.pincode === a.pincode);
    case "prepaid":
      return w("prepaid", {}, (k) => tms.setPrepaid(awb, k), (sh) => String(sh.payment_mode).toLowerCase() === "prepaid");
    case "rto":
      return w("rto", { reason: a.reason }, (k) => tms.confirmRto(awb, a.reason, k), (sh) => /RTO/i.test(String(sh.status)));
    case "opt_out":
      return w("opt_out", {}, (k) => tms.optOut(awb, k), (sh) => sh.opted_out === true);
    case "handover":
      log("handover_to_ops", { why: a.why }); return null; // no TMS write
  }
}
