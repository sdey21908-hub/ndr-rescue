import test from "node:test";
import assert from "node:assert/strict";
import { Orchestrator } from "../src/orchestrator.ts";
import { Poller } from "../src/poller.ts";

const MON = () => new Date("2026-12-21T06:00:00Z");
const ev = (n: number) => ({ awb: `A${n}`, brand: "Plum", reason_code: "CUSTOMER_NOT_REACHABLE", attempt_no: 2, customer: { name: "Sneha Yadav", preferred_language: null }, address: { city: "Delhi" } });
const source = (events: any[], fail = false) => ({
  async *ndrEvents() { if (fail) throw new Error("500 boom"); for (const e of events) yield e; },
}) as any;
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const byAwb = (o: Orchestrator, awb: string) => [...o.convs.values()].find((c) => c.awb === awb)!;

test("poll starts one conversation per new NDR and never starts the same one twice", async () => {
  const o = new Orchestrator(MON); const events = [ev(1), ev(2), ev(3)];
  const p = new Poller(o, source(events));
  await p.poll(); await p.poll();
  assert.equal(o.convs.size, 3);
  assert.ok([...o.convs.values()].every((c) => c.messages.length === 1 && c.messages[0].from === "agent"));
  events.push(ev(4)); await p.poll();
  assert.equal(o.convs.size, 4);
  assert.equal(p.stats.started, 4);
});

test("maxNewPerPoll caps how many conversations one poll opens", async () => {
  const o = new Orchestrator(MON); const p = new Poller(o, source([1, 2, 3, 4, 5].map(ev)), { maxNewPerPoll: 2 });
  await p.poll(); assert.equal(o.convs.size, 2);
  await p.poll(); assert.equal(o.convs.size, 4);
  await p.poll(); assert.equal(o.convs.size, 5);
});

test("one reminder, then handover: only for silent conversations", async () => {
  const o = new Orchestrator(MON);
  const p = new Poller(o, source([ev(1), ev(2), ev(3), ev(4)]), { remindAfterMs: 30 * 60_000, handoverAfterMs: 60 * 60_000 });
  await p.poll();
  const silent = byAwb(o, "A1"), taken = byAwb(o, "A2"), closed = byAwb(o, "A3"), replied = byAwb(o, "A4");
  o.takeover(taken.id);
  await o.message(closed.id, "You people are useless idiots, stop wasting my time");
  await o.message(replied.id, "parso subah"); // now waiting for a confirmation
  const before = { taken: taken.messages.length, closed: closed.messages.length };
  for (const c of [silent, taken, closed, replied]) c.messages[c.messages.length - 1].at = ago(31);

  await p.tick();
  assert.equal(silent.state.reminderSent, true);
  assert.equal(silent.messages.length, 2);          // first message + exactly one reminder
  assert.equal(replied.state.reminderSent, true);   // waiting on the customer's confirmation counts as silence too
  assert.equal(taken.messages.length, before.taken);  // desk owns it: untouched
  assert.equal(closed.messages.length, before.closed); // already closed: untouched

  await p.tick();                                    // reminder is fresh: nothing more is sent
  assert.equal(silent.messages.length, 2);

  silent.messages[silent.messages.length - 1].at = ago(61);
  await p.tick();
  assert.equal(silent.outcome, "handover");
  assert.equal(silent.messages.length, 2);           // handover sends no further message
  await p.tick();
  assert.equal(silent.messages.length, 2);
  assert.equal(p.stats.reminders, 2); assert.equal(p.stats.handovers, 1);
});

test("a feed failure is recorded, not thrown", async () => {
  const o = new Orchestrator(MON);
  const p = new Poller(o, source([ev(1)], true));
  await p.poll();
  assert.match(p.stats.lastError ?? "", /boom/);
  assert.equal(o.convs.size, 0);
});
