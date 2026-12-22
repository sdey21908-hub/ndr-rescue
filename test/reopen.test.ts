import test from "node:test";
import assert from "node:assert/strict";
import { startConversation, handleMessage, type AgentDeps, type ConvState } from "../src/agent.ts";

const MON = new Date("2026-12-21T06:00:00Z");
const deps: AgentDeps = { now: () => MON, pincodeOk: async () => true };
const ev = (reason: any) => ({ awb: "A1", reason_code: reason, brand: "Plum", customer: { name: "Sneha Yadav", preferred_language: null }, address: { city: "Delhi" } });
async function run(reason: any, turns: string[]) {
  let st: ConvState = startConversation(ev(reason)).state; const actions: any[] = []; const replies: string[][] = [];
  for (const t of turns) { const r = await handleMessage(st, t, deps); st = r.state; actions.push(...r.actions); replies.push(r.replies); }
  return { st, actions, replies };
}

test("date correction after booking reopens, confirms, and books a second re-attempt", async () => {
  const r = await run("CUSTOMER_NOT_REACHABLE", ["kal subah", "haan sahi hai", "sorry parso subah karo", "haan sahi hai"]);
  assert.deepEqual(r.actions.map((a) => [a.type, a.date, a.slot]), [["reattempt", "2026-12-22", "morning"], ["reattempt", "2026-12-23", "morning"]]);
  assert.ok(r.replies[2].length === 1, "customer gets a confirm question, not silence");
});
test("slot-only correction keeps the booked date", async () => {
  const r = await run("CUSTOMER_NOT_REACHABLE", ["kal subah", "haan", "evening me aana", "haan"]);
  assert.equal(r.actions.length, 2);
  assert.equal(r.actions[1].date, "2026-12-22");
  assert.equal(r.actions[1].slot, "evening");
});
test("a plain thank-you after booking stays quiet and books nothing", async () => {
  const r = await run("CUSTOMER_NOT_REACHABLE", ["kal subah", "haan", "thank you"]);
  assert.equal(r.actions.length, 1);
  assert.equal(r.replies[2].length, 0);
});
test("STOP after booking still opts out", async () => {
  const r = await run("CUSTOMER_NOT_REACHABLE", ["kal subah", "haan", "STOP"]);
  assert.deepEqual(r.actions.map((a) => a.type), ["reattempt", "opt_out"]);
  assert.equal(r.st.stage, "opted_out");
});
test("address conversations do not reopen", async () => {
  const r = await run("ADDRESS_ISSUE", ["Flat 12, Rose Villa, near Temple, 560038", "Yes", "kal subah"]);
  assert.equal(r.actions.length, 1);
});
