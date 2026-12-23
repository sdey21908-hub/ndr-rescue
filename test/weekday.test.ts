import { test } from "node:test";
import assert from "node:assert/strict";
import { startConversation, handleMessage, type AgentDeps } from "../src/agent.ts";

const ev = { awb: "A1", reason_code: "CUSTOMER_NOT_REACHABLE" as const, brand: "Plum", customer: { name: "Pooja S" } };
const deps: AgentDeps = { now: () => new Date("2026-12-24T06:00:00Z"), pincodeOk: async () => true }; // a Thursday

for (const [text, yes] of [["Saturday afternoon", "yea"], ["shanivar dopahar", "haan"], ["शनिवार दोपहर", "हाँ"], ["சனிக்கிழமை மதியம்", "ஆம்"]]) {
  test(`weekday is understood: ${text}`, async () => {
    const a = await handleMessage(startConversation(ev).state, text, deps);
    const b = await handleMessage(a.state, yes, deps);
    assert.deepEqual(b.actions[0], { type: "reattempt", date: "2026-12-26", slot: "afternoon" });
  });
}
test("Sunday and days too far ahead are refused", async () => {
  for (const text of ["Sunday morning", "Tuesday morning"]) {
    const r = await handleMessage(startConversation(ev).state, text, deps);
    assert.equal(r.state.pending, null);
    assert.match(r.replies[0], /only deliver/);
  }
});
