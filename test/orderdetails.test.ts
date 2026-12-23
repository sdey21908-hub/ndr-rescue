import { test } from "node:test";
import assert from "node:assert/strict";
import { startConversation, handleMessage, type AgentDeps } from "../src/agent.ts";

const ev = { awb: "A1", reason_code: "CUSTOMER_NOT_REACHABLE" as const, brand: "Plum", customer: { name: "Sneha Yadav" }, items: [{ name: "Kurta" }], payment_mode: "COD", cod_amount: 699 };
// A model that wrongly reads every message as "not ordered": order questions must never reach it.
const deps: AgentDeps = { now: () => new Date("2026-12-21T06:00:00Z"), pincodeOk: async () => true, llm: async () => ({ notOrdered: true }) };

for (const q of ["what was my order?", "can I get my order details", "order mein kya hai", "என்ன ஆர்டர்?"]) {
  test(`order question is answered: ${q}`, async () => {
    const r = await handleMessage(startConversation(ev).state, q, deps);
    assert.match(r.replies[0], /Kurta/);
    assert.equal(r.state.pending, null);
    assert.equal(r.actions.length, 0);
  });
}
test("never ordered and return still ask to cancel", async () => {
  for (const q of ["I didn't order this", "cancel my order"]) {
    const r = await handleMessage(startConversation(ev).state, q, deps);
    assert.equal(r.state.pending?.type, "rto");
  }
});
