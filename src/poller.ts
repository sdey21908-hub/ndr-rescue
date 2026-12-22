// Polls the TMS NDR feed (the webhook drops events, so polling is the primary source),
// starts one conversation per new event, and runs the "one reminder, then hand to ops" rule.
import type { Orchestrator } from "./orchestrator.js";
import type { Tms } from "./executor.js";

export interface NdrSource { ndrEvents(status?: "open" | "closed", perPage?: number): AsyncGenerator<any> }
export type PollerSource = NdrSource & Tms;

export interface PollerOptions {
  intervalMs?: number;       // how often to run a poll + reminder pass
  maxNewPerPoll?: number;    // cap on new conversations per poll, to protect the 30 req/min budget
  remindAfterMs?: number;    // silence before the single reminder
  handoverAfterMs?: number;  // silence after the reminder before handing to the desk
  nowMs?: () => number;
}

export class Poller {
  private timer?: ReturnType<typeof setInterval>;
  private busy = false;
  private o: Required<PollerOptions>;
  stats = { polls: 0, started: 0, reminders: 0, handovers: 0, lastPollAt: null as string | null, lastError: null as string | null };

  constructor(private orch: Orchestrator, private source: PollerSource, opts: PollerOptions = {}) {
    this.o = { intervalMs: 60_000, maxNewPerPoll: 50, remindAfterMs: 30 * 60_000, handoverAfterMs: 60 * 60_000, nowMs: () => Date.now(), ...opts };
  }

  // Start a conversation for every open NDR we have not seen yet.
  async poll(): Promise<void> {
    this.stats.polls++;
    let started = 0;
    try {
      for await (const ev of this.source.ndrEvents("open")) {
        if (!ev?.awb || this.orch.hasAwb(ev.awb)) continue;
        if (started >= this.o.maxNewPerPoll) break;
        this.orch.startFromEvent(ev, this.source);
        started++; this.stats.started++;
      }
      this.stats.lastError = null;
    } catch (e) {
      this.stats.lastError = String((e as Error).message ?? e).slice(0, 160);
    } finally {
      this.stats.lastPollAt = new Date().toISOString();
    }
  }

  // One reminder after remindAfterMs of silence, then a handover to the desk after handoverAfterMs more.
  async tick(): Promise<void> {
    const now = this.o.nowMs();
    for (const c of [...this.orch.convs.values()]) {
      if (c.takenOver) continue;
      if (c.state.stage !== "awaiting_info" && c.state.stage !== "awaiting_confirm") continue;
      const last = c.messages[c.messages.length - 1];
      if (!last || last.from !== "agent") continue; // the customer spoke last: nothing to chase
      const idle = now - Date.parse(last.at);
      try {
        if (!c.state.reminderSent && idle >= this.o.remindAfterMs) { await this.orch.noReply(c.id); this.stats.reminders++; }
        else if (c.state.reminderSent && idle >= this.o.handoverAfterMs) { await this.orch.noReply(c.id); this.stats.handovers++; }
      } catch (e) { this.stats.lastError = String((e as Error).message ?? e).slice(0, 160); }
    }
  }

  async cycle(): Promise<void> {
    if (this.busy) return; // never overlap two passes
    this.busy = true;
    try { await this.poll(); await this.tick(); } finally { this.busy = false; }
  }

  start() { if (this.timer) return; void this.cycle(); this.timer = setInterval(() => void this.cycle(), this.o.intervalMs); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = undefined; }
}
