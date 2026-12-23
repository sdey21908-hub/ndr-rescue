import { test } from "node:test";
import assert from "node:assert/strict";
import { startConversation, handleMessage, type AgentDeps } from "../src/agent.ts";

const ev = { awb: "A1", reason_code: "CUSTOMER_NOT_REACHABLE" as const, brand: "Plum", customer: { name: "Sneha Yadav", preferred_language: "ta" }, address: { city: "Chennai" } };
const deps: AgentDeps = { now: () => new Date("2026-12-21T06:00:00Z"), pincodeOk: async () => true };
const menu = () => startConversation(ev, { languageMenu: true });

test("menu mode opens in English and lists the languages", () => {
  const s = menu();
  assert.match(s.replies[0], /^Hi Sneha/);
  assert.match(s.replies[0], /Choose your language/);
});
test("without the menu the opener keeps the stored language", () => {
  assert.match(startConversation(ev).replies[0], /வணக்கம்/);
});
test("a picked language stays even when the customer types another", async () => {
  const a = await handleMessage(menu().state, "4", deps);
  assert.match(a.replies[0], /வணக்கம்/);
  const b = await handleMessage(a.state, "kal subah", deps);
  assert.match(b.replies[0], /உறுதிப்படுத்தல்/);
});
test("switching at the confirm step repeats the question, then books", async () => {
  const a = await handleMessage(menu().state, "tomorrow morning please", deps);
  const b = await handleMessage(a.state, "Hindi", deps);
  assert.match(b.replies[0], /पुष्टि/);
  const c = await handleMessage(b.state, "हाँ", deps);
  assert.equal(c.actions[0].type, "reattempt");
});
