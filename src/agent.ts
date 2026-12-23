// Conversation state machine. Pure: it returns replies and actions; a separate executor performs the TMS writes.
import { istToday, resolveOffset, prettyDate, validDates } from "./dates.js";
import { FIELD_LABEL, SLOT_LABEL, render, type Key, type Lang, type Slot } from "./messages.js";
import { isStop, violatesPromise } from "./safety.js";
import { parse, type Parsed } from "./understand.js";
import { brandAllows, clampLang, type ActionType } from "./brands.js";
import { orderLine, orderDetails, asksOrderDetails, type OrderInfo } from "./orderContext.js";

export type Reason = "CUSTOMER_NOT_REACHABLE" | "ADDRESS_ISSUE" | "FUTURE_DELIVERY_REQUESTED" | "CUSTOMER_REFUSED" | "COD_NOT_READY";
export type Action =
  | { type: "reattempt"; date: string; slot: Slot }
  | { type: "address"; line1: string; landmark: string; pincode: string }
  | { type: "prepaid" }
  | { type: "rto"; reason: string }
  | { type: "opt_out" }
  | { type: "handover"; why: string };
type Pending = Exclude<Action, { type: "opt_out" } | { type: "handover" }>;
type Stage = "awaiting_info" | "awaiting_confirm" | "done" | "closed" | "opted_out" | "handover";

export interface ConvState {
  awb: string; reason: Reason; brand: string; name: string; lang: Lang; stage: Stage;
  pending: Pending | null; reminderSent: boolean;
  collected: { date?: string; slot?: Slot; line1?: string; landmark?: string; pincode?: string };
  choices?: Lang[]; // set when the customer was offered a language menu
  langLocked?: boolean; // set once they pick one; auto-detection then stops changing it
  order?: OrderInfo;
}
export interface AgentDeps {
  now: () => Date;
  pincodeOk: (pincode: string) => Promise<boolean>;
  llm?: (maskedText: string, reason: Reason, now?: Date) => Promise<Partial<Parsed>>; // optional fallback, receives masked text only
}
export interface Step { state: ConvState; replies: string[]; actions: Action[] }

const TN_CITIES = /chennai|coimbatore|madurai|trichy|tiruchirappalli|salem|tirunelveli|erode|vellore|thanjavur/i;
const OPEN: Record<Reason, Key> = {
  CUSTOMER_NOT_REACHABLE: "open_not_reached", ADDRESS_ISSUE: "open_address", FUTURE_DELIVERY_REQUESTED: "open_future",
  CUSTOMER_REFUSED: "open_refused", COD_NOT_READY: "open_cod",
};

export const LANG_NAME: Record<Lang, string> = { en: "English", hinglish: "Hinglish", hi: "हिन्दी", ta: "தமிழ்" };
const ALL_LANGS: Lang[] = ["en", "hinglish", "hi", "ta"];
const ALIASES: Record<string, Lang> = { english: "en", hinglish: "hinglish", hindi: "hi", "हिन्दी": "hi", "हिंदी": "hi", tamil: "ta", "தமிழ்": "ta" };

// A language pick is the whole message: the menu number or the language name.
function pickLanguage(text: string, choices: Lang[]): Lang | null {
  const t = text.trim().toLowerCase().replace(/[.!]+$/, "");
  const l = /^[1-4]$/.test(t) ? choices[Number(t) - 1] : ALIASES[t];
  return l && choices.includes(l) ? l : null;
}

function opening(s: ConvState): string {
  const opener = render(s.lang, OPEN[s.reason], { name: s.name, brand: s.brand });
  const ctx = orderLine(s.lang, s.brand, s.order ?? {});
  return ctx ? `${ctx}\n${opener}` : opener;
}

export function startConversation(ev: { awb: string; reason_code: Reason; brand: string; customer: { name: string; preferred_language?: string | null }; address?: { city?: string } } & OrderInfo, opts: { languageMenu?: boolean } = {}): Step {
  const pl = ev.customer.preferred_language as Lang | null | undefined;
  const lang: Lang = pl && ["en", "hinglish", "hi", "ta"].includes(pl) ? pl : TN_CITIES.test(ev.address?.city ?? "") ? "ta" : "en";
  const state: ConvState = { awb: ev.awb, reason: ev.reason_code, brand: ev.brand, name: ev.customer.name.split(" ")[0], lang: clampLang(ev.brand, lang), stage: "awaiting_info", pending: null, reminderSent: false, collected: {} };
  state.order = { items: ev.items, attempt_no: ev.attempt_no, payment_mode: ev.payment_mode, cod_amount: ev.cod_amount };
  if (!opts.languageMenu) return { state, replies: [opening(state)], actions: [] };
  // Menu mode: open in English (or the brand's first language) and let the customer choose.
  state.choices = ALL_LANGS.filter((l) => clampLang(ev.brand, l) === l);
  state.lang = clampLang(ev.brand, "en");
  const menu = state.choices.map((l, i) => `${i + 1}. ${LANG_NAME[l]}`).join("   ");
  return { state, replies: [`${opening(state)}\n\nChoose your language:\n${menu}`], actions: [] };
}

export function handleNoReply(prev: ConvState): Step {
  const s = structuredClone(prev);
  if (s.stage !== "awaiting_info" && s.stage !== "awaiting_confirm") return { state: s, replies: [], actions: [] };
  if (!s.reminderSent) { s.reminderSent = true; return { state: s, replies: [render(s.lang, "reminder", { name: s.name, brand: s.brand })], actions: [] }; }
  s.stage = "handover";
  return { state: s, replies: [], actions: [{ type: "handover", why: "no_reply_after_reminder" }] };
}

export async function handleMessage(prev: ConvState, text: string, deps: AgentDeps): Promise<Step> {
  const s = structuredClone(prev);
  const replies: string[] = [];
  const actions: Action[] = [];
  const say = (k: Key, v: Record<string, string> = {}) => replies.push(render(s.lang, k, v));
  const out = (): Step => ({ state: s, replies: replies.filter((r) => !violatesPromise(r)), actions });

  // 0. STOP always wins, even after the conversation is finished: the opt-out must reach the TMS.
  if (s.stage !== "opted_out" && isStop(text)) {
    const p0 = parse(text, false); if (p0.lang && !s.langLocked) s.lang = clampLang(s.brand, p0.lang);
    s.stage = "opted_out"; s.pending = null; actions.push({ type: "opt_out" }); say("stop_ack"); return out();
  }
  // A customer who corrects the slot after a booked re-attempt reopens the conversation; it goes through
  // confirm again and the executor writes a new re-attempt (different params, so a different idempotency key).
  if (s.stage === "done" && s.reason !== "ADDRESS_ISSUE" && s.collected.date && s.collected.slot) {
    const q = parse(text, false);
    if ((q.offset !== undefined || q.weekday !== undefined || q.slot) && !q.abuse && !q.discount && !q.notOrdered && !q.wantsReturn) {
      s.stage = "awaiting_info"; s.reminderSent = false;
    }
  }
  if (["done", "closed", "opted_out", "handover"].includes(s.stage)) return out();

  // Language pick from the menu: switch, then repeat the open question in that language.
  const picked = s.choices ? pickLanguage(text, s.choices) : null;
  if (picked) {
    s.lang = picked; s.langLocked = true;
    const a = s.pending;
    if (a?.type === "reattempt") say("confirm_reattempt", { date: prettyDate(a.date), slot: SLOT_LABEL[s.lang][a.slot] });
    else if (a?.type === "address") say("confirm_address", { line1: a.line1, landmark: a.landmark, pincode: a.pincode });
    else if (a?.type === "prepaid") say("confirm_prepaid");
    else if (a?.type === "rto") say("confirm_rto");
    else replies.push(opening(s));
    return out();
  }

  const forAddress = s.reason === "ADDRESS_ISSUE";
  let p = parse(text, forAddress);
  if (p.lang && !s.langLocked) s.lang = clampLang(s.brand, p.lang);
  // "What is my order?" is answered from TMS data in code. It never goes to the model, which could misread it as a return.
  if (asksOrderDetails(text) && !p.abuse && !p.notOrdered && !p.wantsReturn && !p.discount) {
    replies.push(orderDetails(s.lang, s.brand, s.awb, s.order ?? {}));
    const hasMore = p.offset !== undefined || !!p.slot || p.yes || p.prepaid || !!p.address.pincode;
    if (!hasMore) {
      const a = s.pending;
      if (a?.type === "reattempt") say("confirm_reattempt", { date: prettyDate(a.date), slot: SLOT_LABEL[s.lang][a.slot] });
      else if (a?.type === "address") say("confirm_address", { line1: a.line1, landmark: a.landmark, pincode: a.pincode });
      else if (a?.type === "prepaid") say("confirm_prepaid");
      else if (a?.type === "rto") say("confirm_rto");
      else if (s.reason === "ADDRESS_ISSUE") say("ask_missing", { missing: (["line1", "landmark", "pincode"] as const).filter((k) => !s.collected[k]).map((k) => FIELD_LABEL[s.lang][k]).join(", ") });
      else say(s.collected.date ? "ask_slot" : "ask_date");
      return out();
    }
  }
  // Model fallback: only for messages the rules could not read, never for address conversations
  // (the customer's address is parsed by code and must not leave the process), and only with masked text.
  if (deps.llm && !asksOrderDetails(text) && s.reason !== "ADDRESS_ISSUE" && !p.abuse && !p.discount && !p.notOrdered && !p.wantsReturn && !p.offTopic && !p.yes && !p.no && !p.prepaid && p.offset === undefined && !p.slot) {
    let out: Partial<Parsed> = {};
    try { out = await deps.llm(maskForModel(text, s), s.reason, deps.now()); } catch { /* model down: fall through to the safe default */ }
    p = { ...p, ...out, lang: p.lang ?? out.lang ?? null };
    if (p.lang && !s.langLocked) s.lang = clampLang(s.brand, p.lang);
  }

  // "Saturday" means the coming Saturday. Not for addresses, where names like "Somwar Peth" are places.
  if (s.reason !== "ADDRESS_ISSUE" && p.offset === undefined && p.weekday !== undefined) p.offset = (p.weekday - istToday(deps.now()).getUTCDay() + 7) % 7;
  if (p.abuse) { s.stage = "closed"; s.pending = null; actions.push({ type: "handover", why: "abusive_customer" }); say("close_polite"); return out(); }
  if (p.discount) { say("no_promise"); return out(); }
  if (p.offTopic && !p.slot && !p.yes) { say("redirect"); return out(); }

  const newInfo = p.offset !== undefined || !!p.slot || !!p.address.line1 || !!p.address.landmark || !!p.address.pincode;

  // 2. Answer to a confirmation question.
  if (s.stage === "awaiting_confirm" && s.pending && !newInfo) {
    if (p.yes && !p.no) {
      const a = s.pending; s.pending = null; s.stage = "done"; actions.push(a);
      if (a.type === "reattempt") say("done_reattempt", { date: prettyDate(a.date), slot: SLOT_LABEL[s.lang][a.slot] });
      else if (a.type === "address") say("done_address");
      else if (a.type === "prepaid") say("done_prepaid");
      else say("done_rto");
      return out();
    }
    if (p.no) { s.pending = null; s.stage = "awaiting_info"; s.collected = {}; return askNext(s, p, say, deps, true).then(() => out()); }
  }

  // Brand policy: an outcome the brand has not allowed goes to the desk instead of being written.
  const blocked = (t: ActionType) => !brandAllows(s.brand, t);
  const toDesk = (t: ActionType) => { s.stage = "handover"; s.pending = null; actions.push({ type: "handover", why: `action_not_allowed:${t}` }); say("write_failed"); return out(); };
  if ((p.notOrdered || (p.wantsReturn && !newInfo)) && blocked("rto")) return toDesk("rto");
  if (p.prepaid && p.offset === undefined && !p.slot && blocked("prepaid")) return toDesk("prepaid");
  if (newInfo && blocked(forAddress ? "address" : "reattempt")) return toDesk(forAddress ? "address" : "reattempt");

  // 3. Return / not ordered / prepaid shortcuts.
  if (p.notOrdered || (p.wantsReturn && !newInfo)) {
    s.pending = { type: "rto", reason: p.notOrdered ? "customer_says_not_ordered" : "customer_requested_return" };
    s.stage = "awaiting_confirm"; say("confirm_rto"); return out();
  }
  if (p.prepaid && p.offset === undefined && !p.slot) {
    s.pending = { type: "prepaid" }; s.stage = "awaiting_confirm"; say("confirm_prepaid"); return out();
  }

  // 4. Collect information and decide the next question.
  if (p.offset !== undefined) { const r = resolveOffset(p.offset, deps.now()); if (r.ok) s.collected.date = r.date; else { say("bad_date", { dates: validDates(deps.now()).map(prettyDate).join(", ") }); return out(); } }
  if (p.slot) s.collected.slot = p.slot;
  if (forAddress) {
    const a = p.address;
    if (a.line1) s.collected.line1 = a.line1;
    if (a.landmark) s.collected.landmark = a.landmark;
    if (a.pincode) {
      if (await deps.pincodeOk(a.pincode)) s.collected.pincode = a.pincode;
      else { delete s.collected.pincode; say("bad_pincode"); return out(); }
    }
  }
  await askNext(s, p, say, deps, false);
  return out();
}

async function askNext(s: ConvState, p: Parsed, say: (k: Key, v?: Record<string, string>) => void, deps: AgentDeps, afterNo: boolean) {
  const c = s.collected;
  if (s.reason === "ADDRESS_ISSUE") {
    const missing = (["line1", "landmark", "pincode"] as const).filter((k) => !c[k]);
    if (missing.length === 3) { say(afterNo ? "open_address" : "redirect", { name: s.name, brand: s.brand }); return; }
    if (missing.length) { say("ask_missing", { missing: missing.map((k) => FIELD_LABEL[s.lang][k]).join(", ") }); return; }
    s.pending = { type: "address", line1: c.line1!, landmark: c.landmark!, pincode: c.pincode! };
    s.stage = "awaiting_confirm"; say("confirm_address", { line1: c.line1!, landmark: c.landmark!, pincode: c.pincode! }); return;
  }
  if (!c.date && !c.slot) { say(afterNo ? "ask_date" : "redirect"); return; }
  if (!c.date) { say("ask_date"); return; }
  if (!c.slot) { say("ask_slot"); return; }
  s.pending = { type: "reattempt", date: c.date, slot: c.slot };
  s.stage = "awaiting_confirm"; say("confirm_reattempt", { date: prettyDate(c.date), slot: SLOT_LABEL[s.lang][c.slot] });
}

import { maskPII } from "./safety.js";
const maskForModel = (t: string, s: ConvState) => maskPII(t, [s.name]);
