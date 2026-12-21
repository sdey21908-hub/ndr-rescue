import test from "node:test";
import assert from "node:assert/strict";
import { WriteLedger, idempotentWrite } from "../src/ledger.ts";

// Fake TMS that applies the write but loses the response the first time.
function fakeTms() {
  const state = { slot: null as string | null, applyCount: 0, failNextResponse: true };
  return {
    state,
    reschedule: async (slot: string) => {
      state.slot = slot; state.applyCount++;
      if (state.failNextResponse) { state.failNextResponse = false; throw new Error("500 response lost"); }
      return { slot };
    },
    read: async () => (state.slot ? { slot: state.slot } : null),
  };
}

test("lost response does not double-reschedule", async () => {
  const tms = fakeTms(); const ledger = new WriteLedger();
  const args = { ledger, awb: "AWB1", action: "reschedule", params: { slot: "2026-12-23-AM" },
    send: () => tms.reschedule("2026-12-23-AM"), alreadyApplied: () => tms.read() };
  const r1 = await idempotentWrite(args);
  const r2 = await idempotentWrite(args); // customer repeats "yes confirm"
  assert.deepEqual(r1, { slot: "2026-12-23-AM" });
  assert.deepEqual(r2, r1);
  assert.equal(tms.state.applyCount, 1);
});
