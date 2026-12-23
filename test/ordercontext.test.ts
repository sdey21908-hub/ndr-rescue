import test from "node:test";
import assert from "node:assert/strict";
import { startConversation } from "../src/agent.ts";
import { orderLine } from "../src/orderContext.ts";

const base = (extra: object = {}, lang: string | null = null) => ({ awb: "A1", reason_code: "CUSTOMER_NOT_REACHABLE" as const, brand: "Plum", customer: { name: "Sneha Yadav", preferred_language: lang }, address: { city: "Delhi" }, ...extra });

test("opening message names the item and the attempt number", () => {
  const r = startConversation(base({ items: [{ name: "Kurta", qty: 1 }], attempt_no: 2 }));
  assert.equal(r.replies.length, 1);
  assert.match(r.replies[0], /Plum order: Kurta \(delivery attempt 2\)\n/);
  assert.match(r.replies[0], /Sneha/);
});
test("every language has its own line", () => {
  for (const l of ["en", "hinglish", "hi", "ta"]) {
    const t = startConversation(base({ items: [{ name: "Kurta" }], attempt_no: 1 }, l)).replies[0];
    assert.ok(t.includes("Kurta") && t.includes("1"), l);
  }
  assert.match(startConversation(base({ items: [{ name: "Kurta" }], attempt_no: 1 }, "hi")).replies[0], /डिलीवरी प्रयास 1/);
  assert.match(startConversation(base({ items: [{ name: "Kurta" }], attempt_no: 1 }, "ta")).replies[0], /டெலிவரி முயற்சி 1/);
});
test("several items show the first and a count", () => {
  assert.equal(orderLine("en", "Plum", { items: [{ name: "Kurta" }, { name: "Dupatta" }, { name: "Belt" }], attempt_no: 1 }), "Plum order: Kurta + 2 more (delivery attempt 1)");
});
test("no item data leaves the opening message unchanged", () => {
  const a = startConversation(base()).replies[0];
  assert.ok(!a.includes("order:") && !a.includes("\n"));
  assert.equal(orderLine("en", "Plum", { items: [], attempt_no: 3 }), null);
});
test("an item name that would break the no-promise rule is dropped", () => {
  assert.equal(orderLine("en", "Plum", { items: [{ name: "Free refund combo" }], attempt_no: 1 }), null);
});
test("junk values do not crash it", () => {
  assert.equal(orderLine("en", "Plum", { items: [{ name: undefined as any }, null as any], attempt_no: -1 as any }), null);
});
