import { randomUUID } from "node:crypto";
import { handleMessage, handleNoReply, startConversation, type Action, type AgentDeps, type ConvState } from "./agent.js";
import { execute, pincodeServiceable, type Tms } from "./executor.js";
import { WriteLedger } from "./ledger.js";
import { render } from "./messages.js";
import { isStop, maskPII } from "./safety.js";
import { parse } from "./understand.js";
import type { Lang } from "./messages.js";

// Asked in the customer chat once something is booked, or by the desk after a takeover.
const RESOLVED_Q: Record<Lang, { ask: string; yes: string; no: string }> = {
  en: { ask: "Is your issue resolved? (yes/no)", yes: "Thank you for confirming!", no: "Sorry about that. Our team will look into it." },
  hinglish: { ask: "Kya aapki problem solve ho gayi? (haan/nahi)", yes: "Confirm karne ke liye dhanyavaad!", no: "Maaf kijiye. Hamari team isse dekhegi." },
  hi: { ask: "क्या आपकी समस्या हल हो गई? (हाँ/नहीं)", yes: "पुष्टि करने के लिए धन्यवाद!", no: "क्षमा करें। हमारी टीम इसे देखेगी।" },
  ta: { ask: "உங்கள் பிரச்சனை தீர்ந்ததா? (ஆம்/இல்லை)", yes: "உறுதிப்படுத்தியதற்கு நன்றி!", no: "மன்னிக்கவும். எங்கள் குழு இதைப் பார்க்கும்." },
};

export interface Msg { from: "customer" | "agent" | "ops"; text: string; at: string }
export interface Conv {
  id: string; awb: string; brand: string; city: string; state: ConvState; tms: Tms;
  messages: Msg[]; timeline: { at: string; event: string; detail?: unknown }[];
  takenOver: boolean; deskResolved?: boolean; confirmation?: "pending" | "yes" | "no"; desk?: "yes" | "no"; startedAt: string; resolvedAt?: string; outcome?: string;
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
    if (c.confirmation === "pending" && !isStop(text)) {
      const p = parse(text, false);
      const no = p.no || /\bnot\b/i.test(text);
      // A new day or slot is a correction, not an answer: it goes on to the agent.
      if ((p.yes || no) && p.offset === undefined && !p.slot) return this.answer(c, !no);
      c.confirmation = undefined;
    }
    if (c.takenOver) {
      // A customer who writes again after the desk closed the case reopens it.
      if (c.deskResolved) { c.deskResolved = false; c.desk = undefined; c.confirmation = undefined; c.outcome = "handover"; c.resolvedAt = undefined; this.log(c, "reopened_by_customer"); }
      return [];
    }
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
    // Only the customer chat (the one with a language menu) asks for this; the test endpoints are unchanged.
    if (c.state.choices && actions.some((a) => a.type !== "handover" && a.type !== "opt_out") && c.outcome !== "handover") {
      c.confirmation = "pending"; replies = [...replies, RESOLVED_Q[c.state.lang].ask]; this.log(c, "asked_if_resolved");
    }
    this.say(c, replies);
    return replies;
  }

  private answer(c: Conv, yes: boolean): string[] {
    c.confirmation = yes ? "yes" : "no";
    this.log(c, yes ? "customer_confirmed_resolved" : "customer_says_not_resolved");
    this.settle(c);
    const replies = [RESOLVED_Q[c.state.lang][yes ? "yes" : "no"]];
    this.say(c, replies);
    return replies;
  }

  // One shipment can have several conversations; the console shows them as one.
  group(awb: string): Conv[] { return [...this.convs.values()].filter((c) => c.awb === awb); }
  needsDesk(c: Conv): boolean { return !c.deskResolved && (c.takenOver || c.outcome === "handover" || c.confirmation === "no"); }
  // The conversation that sets the shipment's status: the newest one still waiting on the desk, else the newest.
  lead(awb: string): Conv { const g = this.group(awb); return [...g].reverse().find((c) => this.needsDesk(c)) ?? g[g.length - 1]; }
  shipments(): Conv[] { return [...new Set([...this.convs.values()].map((c) => c.awb))].map((a) => this.lead(a)); }

  takeover(id: string) {
    // An answer given before the takeover does not count: both sides decide again.
    for (const c of this.group(this.mustGet(id).awb)) { c.takenOver = true; c.deskResolved = false; c.desk = undefined; c.confirmation = undefined; }
    const c = this.lead(this.mustGet(id).awb);
    if (c.outcome === "desk_resolved") { c.outcome = undefined; c.resolvedAt = undefined; }
    this.log(c, "human_takeover");
  }
  // After a takeover one yes closes the case, from the operator or from the customer.
  deskDecide(id: string, resolved: boolean) {
    const c = this.lead(this.mustGet(id).awb);
    if (!c.takenOver || c.deskResolved) throw new Error("take over the conversation first");
    c.desk = resolved ? "yes" : "no";
    this.log(c, resolved ? "operator_marked_resolved" : "operator_marked_not_resolved");
    if (resolved) c.confirmation = undefined; // drops an open question or an earlier "no"
    this.settle(c);
  }
  askResolved(id: string) {
    const c = this.lead(this.mustGet(id).awb);
    if (!c.takenOver || c.deskResolved) throw new Error("take over the conversation first");
    c.desk = undefined; c.confirmation = "pending";
    this.say(c, [RESOLVED_Q[c.state.lang].ask]); this.log(c, "asked_if_resolved");
  }
  private settle(c: Conv) {
    if (c.takenOver && (c.desk === "yes" || c.confirmation === "yes")) { c.deskResolved = true; c.outcome = "desk_resolved"; c.resolvedAt = now(); }
  }
  opsMessage(id: string, text: string) { const c = this.mustGet(id); if (!c.takenOver) this.takeover(id); this.say(c, [text], "ops"); this.log(c, "ops_message"); }
  mustGet(id: string) { const c = this.convs.get(id); if (!c) throw new Error("conversation not found"); return c; }

  metrics() {
    const all = this.shipments();
    const resolved = all.filter((c) => c.resolvedAt && !this.needsDesk(c) && c.confirmation !== "pending" && c.outcome !== "handover" && c.outcome !== "opt_out");
    // Rescued = the last booking written for the shipment saves the delivery, even if the desk closed the case later.
    const saved = resolved.filter((c) => {
      const last = this.group(c.awb).flatMap((x) => x.timeline).filter((t) => t.event === "tms_write_ok").sort((a, b) => a.at.localeCompare(b.at)).at(-1);
      return ["reattempt", "address", "prepaid"].includes((last?.detail as { action?: string } | undefined)?.action ?? "");
    });
    const times = resolved.map((c) => (Date.parse(c.resolvedAt!) - Date.parse(c.startedAt)) / 1000).sort((a, b) => a - b);
    return {
      contacted: all.length, resolved: resolved.length,
      rescued: saved.length,
      rescued_pct: all.length ? Math.round((saved.length / all.length) * 100) : 0,
      median_seconds_to_resolve: times.length ? times[Math.floor(times.length / 2)] : null,
      handovers: all.filter((c) => c.outcome === "handover").length, opt_outs: all.filter((c) => c.outcome === "opt_out").length,
    };
  }
}
