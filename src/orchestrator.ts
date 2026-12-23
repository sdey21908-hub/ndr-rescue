import { randomUUID } from "node:crypto";
import { handleMessage, handleNoReply, startConversation, type Action, type AgentDeps, type ConvState } from "./agent.js";
import { execute, pincodeServiceable, type Tms } from "./executor.js";
import { WriteLedger } from "./ledger.js";
import { render } from "./messages.js";
import { maskPII } from "./safety.js";

export interface Msg { from: "customer" | "agent" | "ops"; text: string; at: string }
export interface Conv {
  id: string; awb: string; brand: string; city: string; state: ConvState; tms: Tms;
  messages: Msg[]; timeline: { at: string; event: string; detail?: unknown }[];
  takenOver: boolean; startedAt: string; resolvedAt?: string; outcome?: string;
}
const now = () => new Date().toISOString();

export class Orchestrator {
  convs = new Map<string, Conv>();
  ledger = new WriteLedger();
  constructor(private clock: () => Date = () => new Date(), private llm?: AgentDeps["llm"]) {}

  private log(c: Conv, event: string, detail?: unknown) { c.timeline.push({ at: now(), event, detail }); }

  hasAwb(awb: string): boolean { for (const c of this.convs.values()) if (c.awb === awb) return true; return false; }

  async start(awb: string, tms: Tms, opts: { languageMenu?: boolean } = {}): Promise<{ conv: Conv; replies: string[] }> {
    const r = await tms.getNdr(awb);
    const ev = (r.data ?? r.items ?? [])[0];
    if (!ev) throw new Error(`No NDR found for ${awb}`);
    return this.startFromEvent({ ...ev, awb: ev.awb ?? awb }, tms, opts);
  }

  // Starts from an event we already hold (for example from the poller), so no extra TMS call is spent.
  startFromEvent(ev: any, tms: Tms, opts: { languageMenu?: boolean } = {}): { conv: Conv; replies: string[] } {
    const step = startConversation(ev, opts);
    const conv: Conv = { id: randomUUID(), awb: ev.awb, brand: ev.brand, city: ev.address?.city ?? "", state: step.state, tms, messages: [], timeline: [], takenOver: false, startedAt: now() };
    this.convs.set(conv.id, conv);
    this.log(conv, "ndr_received", { reason: ev.reason_code, attempt_no: ev.attempt_no });
    this.say(conv, step.replies); this.log(conv, "first_message_sent");
    return { conv, replies: step.replies };
  }

  private say(c: Conv, replies: string[], from: Msg["from"] = "agent") { for (const t of replies) c.messages.push({ from, text: t, at: now() }); }

  private deps(c: Conv): AgentDeps {
    return { now: this.clock, pincodeOk: (p) => pincodeServiceable(c.tms, p), llm: this.llm };
  }

  async message(id: string, text: string): Promise<string[]> {
    const c = this.mustGet(id);
    c.messages.push({ from: "customer", text, at: now() });
    this.log(c, "customer_message", { masked: maskPII(text, [c.state.name]) });
    if (c.takenOver) return [];
    const step = await handleMessage(c.state, text, this.deps(c));
    c.state = step.state;
    return this.finish(c, step.actions, step.replies);
  }

  async noReply(id: string): Promise<string[]> {
    const c = this.mustGet(id); if (c.takenOver) return [];
    const step = handleNoReply(c.state); c.state = step.state;
    if (step.replies.length) this.log(c, "reminder_sent");
    return this.finish(c, step.actions, step.replies);
  }

  private async finish(c: Conv, actions: Action[], replies: string[]): Promise<string[]> {
    for (const a of actions) {
      try {
        await execute(c.tms, this.ledger, c.awb, c.city, a, (t, d) => this.log(c, t, d));
        if (a.type !== "handover") { this.log(c, "tms_write_ok", { action: a.type }); c.outcome = a.type; c.resolvedAt = now(); }
        else c.outcome = "handover";
      } catch (e) {
        this.log(c, "tms_write_failed", { action: a.type, error: String((e as Error).message).slice(0, 120) });
        replies = [render(c.state.lang, "write_failed")];
        c.state.stage = "handover"; c.outcome = "handover";
      }
    }
    this.say(c, replies);
    return replies;
  }

  takeover(id: string) { const c = this.mustGet(id); c.takenOver = true; this.log(c, "human_takeover"); }
  opsMessage(id: string, text: string) { const c = this.mustGet(id); c.takenOver = true; this.say(c, [text], "ops"); this.log(c, "ops_message"); }
  mustGet(id: string) { const c = this.convs.get(id); if (!c) throw new Error("conversation not found"); return c; }

  metrics() {
    const all = [...this.convs.values()];
    const resolved = all.filter((c) => c.resolvedAt && c.outcome !== "handover" && c.outcome !== "opt_out");
    const times = resolved.map((c) => (Date.parse(c.resolvedAt!) - Date.parse(c.startedAt)) / 1000).sort((a, b) => a - b);
    return {
      contacted: all.length, resolved: resolved.length,
      rescued: resolved.filter((c) => ["reattempt", "address", "prepaid"].includes(c.outcome!)).length,
      rescued_pct: all.length ? Math.round((resolved.filter((c) => ["reattempt", "address", "prepaid"].includes(c.outcome!)).length / all.length) * 100) : 0,
      median_seconds_to_resolve: times.length ? times[Math.floor(times.length / 2)] : null,
      handovers: all.filter((c) => c.outcome === "handover").length, opt_outs: all.filter((c) => c.outcome === "opt_out").length,
    };
  }
}
