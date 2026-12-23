import { test } from "node:test";
import assert from "node:assert/strict";
import { Orchestrator } from "../src/orchestrator.ts";

const tms: any = { reattempt: async () => ({}), getShipment: async () => ({}) };
const ev = { awb: "A1", brand: "Plum", reason_code: "CUSTOMER_NOT_REACHABLE", customer: { name: "Sneha Yadav" }, address: { city: "Delhi" } };
const web = () => { const o = new Orchestrator(() => new Date("2026-12-21T06:00:00Z")); return { o, c: o.startFromEvent(ev, tms, { languageMenu: true }).conv }; };

test("two conversations for one shipment show as one", () => {
  const { o } = web(); o.startFromEvent(ev, tms);
  assert.equal(o.shipments().length, 1);
});
test("an unresolved takeover is not hidden by a newer chat", () => {
  const { o, c } = web(); o.takeover(c.id); o.startFromEvent(ev, tms);
  assert.equal(o.lead("A1").id, c.id);
});
test("after a takeover only the customer's yes resolves it", async () => {
  const { o, c } = web(); o.askResolved(c.id);
  assert.equal(o.metrics().resolved, 0);
  await o.message(c.id, "not yet");
  assert.equal(o.needsDesk(c), true);
  o.askResolved(c.id); await o.message(c.id, "haan");
  assert.equal(c.outcome, "desk_resolved");
  assert.equal(o.metrics().resolved, 1);
});
test("after a booking the chat asks, and counts it only on yes", async () => {
  const { o, c } = web();
  await o.message(c.id, "tomorrow morning");
  const r = await o.message(c.id, "yes");
  if (c.outcome === "reattempt") {
    assert.match(r.at(-1)!, /resolved/i);
    assert.equal(o.metrics().resolved, 0);
    await o.message(c.id, "yes");
    assert.equal(o.metrics().resolved, 1);
  } else assert.fail("booking did not happen: " + JSON.stringify(c.timeline));
});
