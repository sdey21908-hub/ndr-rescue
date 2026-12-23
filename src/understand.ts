// Code-first understanding of customer messages. Cheap, deterministic, no PII leaves the process.
// The LLM (when wired in) is only a fallback for messages this cannot read.
import type { Lang, Slot } from "./messages.js";

export interface Addr { line1?: string; landmark?: string; pincode?: string }
export interface Parsed {
  abuse: boolean; offTopic: boolean; discount: boolean; notOrdered: boolean; wantsReturn: boolean; prepaid: boolean;
  yes: boolean; no: boolean; offset?: number; weekday?: number; slot?: Slot; address: Addr; lang: Lang | null;
}

const has = (re: RegExp, t: string) => re.test(t);
// Abuse and plain annoyance ("why do you keep messaging me") both end in a polite close with no write-back.
const ABUSE = new RegExp([
  "\\b(?:idiot|idiots|useless|stupid|fuck\\w*|bastard|rubbish|scammers?|chutiya|madarchod|bakwas|nalayak|pagal|baar\\s+baar|bekaar|bekar|dimaag\\s+mat\\s+khao|dimag\\s+mat\\s+khao)\\b",
  "\\bwast(?:e|ing)\\s+(?:of\\s+)?(?:my\\s+)?time\\b",
  "\\bgo\\s+to\\s+hell\\b|\\bworst\\s+(?:company|service)\\b|\\bshut\\s*up\\b|\\bfraud\\b",
  "बेवकूफ|घटिया|गधे|बेकार|पागल|परेशान|तंग\\s*मत",
  "முட்டாள்|பயனற்ற|தொல்லை",
].join("|"), "i");
const DISCOUNT = /\b(discount|refund|cashback|cash\s*back|free|coupon)\b|छूट|डिस्काउंट|रिफंड|தள்ளுபடி|ரீஃபண்ட்|ரிஃபண்ட்/i;
const NOT_ORDERED = /never\s+ordered|didn'?t\s+order|did\s+not\s+order|not\s+ordered|order\s+nahi\s+kiya|maine\s+order\s+nahi|नहीं\s*मंगाया|ऑर्डर\s*नहीं\s*(?:किया|दिया)|ஆர்டர்\s*செய்யவில்லை/i;
const RETURN = /\b(return|cancel)\b|\bwapas\b|वापस|रद्द|திருப்பி|ரத்து/i;
// Tamil is agglutinative ("ஆன்லைனில்"), so match the stem without the final virama.
const PREPAID = /\b(online|prepaid|upi|pay\s*now)\b|ऑनलाइन|ஆன்லைன|யுபிஐ/i;
const YES_LATIN = /\b(yes|yea|yeah|yep|yup|correct|right|ok|okay|haan|han|haa|ha|sahi|theek|thik|confirm)\b/i;
const YES_INDIC = /हाँ|हां|सही|ठीक|ஆம்|சரி/;
const NO_LATIN = /\b(no|nope|nahi|nahin|wrong|galat)\b/i;
const NO_INDIC = /नहीं|ग़लत|गलत|இல்லை|தவறு/;

const OFF_TOPIC = /\b(match|cricket|ipl|score|weather|movie|film|news|election|jeeta|jeet|won)\b|मैच|क्रिकेट|जीता|जीत|मौसम|फिल्म|खबर|மேட்ச்|கிரிக்கெட்|ஜெயித்த|வானிலை|திரைப்படம்|செய்தி/i;
const HINGLISH = /\b(haan|nahi|nahin|hai|hain|kal|parso|aaj|subah|shaam|dopahar|ghar|mera|meri|aap|kya|theek|sahi|bhejo|karo|tha|thi|main|mujhe|abhi|pe|ka|ki|ke)\b/i;

export function detectLanguage(t: string): Lang | null {
  if (/[\u0B80-\u0BFF]/.test(t)) return "ta";
  if (/[\u0900-\u097F]/.test(t)) return "hi";
  if (HINGLISH.test(t)) return "hinglish";
  if (/[A-Za-z]/.test(t) && t.trim().split(/\s+/).length >= 3) return "en";
  return null;
}

function parseOffset(t: string): number | undefined {
  if (/day after tomorrow|\bparso\b|परसों|நாளை\s*மறுநாள்/i.test(t)) return 2;
  if (/\btomorrow\b|\bkal\b|कल|நாளை/i.test(t)) return 1;
  if (/\btoday\b|\baaj\b|आज|இன்று/i.test(t)) return 0;
  const m = t.match(/(?:in\s+)?(\d)\s*(?:days?|din)\b/i);
  return m ? Number(m[1]) : undefined;
}
// Day names, Sunday first (the index matches Date.getUTCDay).
const WEEKDAYS = [
  /\bsunday\b|\b(?:ravivaa?r|itvaa?r)\b|रविवार|इतवार|ஞாயிறு|ஞாயிற்றுக்கிழமை/i,
  /\bmonday\b|\bsomvaa?r\b|सोमवार|திங்கள்/i,
  /\btuesday\b|\bmangalvaa?r\b|मंगलवार|செவ்வாய்/i,
  /\bwednesday\b|\bbudhvaa?r\b|बुधवार|புதன்/i,
  /\bthursday\b|\b(?:guruvaa?r|veervaa?r)\b|गुरुवार|बृहस्पतिवार|வியாழன்|வியாழக்கிழமை/i,
  /\bfriday\b|\bshukravaa?r\b|शुक्रवार|வெள்ளி/i,
  /\bsaturday\b|\bshanivaa?r\b|शनिवार|சனிக்கிழமை|சனி /i,
];
function parseWeekday(t: string): number | undefined {
  const i = WEEKDAYS.findIndex((re) => re.test(t));
  return i < 0 ? undefined : i;
}
function parseSlot(t: string): Slot | undefined {
  if (/\bmorning\b|\bsubah\b|\bsubha\b|सुबह|காலை/i.test(t)) return "morning";
  if (/\bafternoon\b|\bdopahar\b|\bdopahr\b|दोपहर|மதியம்/i.test(t)) return "afternoon";
  if (/\bevening\b|\bshaam\b|\bsham\b|शाम|மாலை/i.test(t)) return "evening";
  return undefined;
}

// Landmark markers. PREFIX: "near SBI ATM", "landmark Hanuman temple". POSTFIX: "Reliance Fresh ke paas", "SBI ATM के पास", "SBI ATM அருகில்".
const PREFIX = [/\bnear\b/i, /\blandmark\b/i, /\bopposite\b/i, /\bopp\.?\s/i];
const POSTFIX = [/\bke\s+(?:pa+s+|sa+mne|nazdeek|nazdik|bagal(?:\s+mein)?)\b/i, /के\s*(?:पास|नज़?दीक|सामने|बगल\s*में)/, /அருகில்|எதிரில்|பக்கத்தில்/];
const earliest = (res: RegExp[], s: string) => {
  let best: { idx: number; len: number } | null = null;
  for (const m of res) { const r = m.exec(s); if (r && (!best || r.index < best.idx)) best = { idx: r.index, len: r[0].length }; }
  return best;
};
const clean = (s: string) => s.replace(/^[\s,.:;-]+|[\s,.:;-]+$/g, "");

// Deterministic address splitting: the customer's new address never goes to an LLM.
export function parseAddress(text: string): Addr {
  const pincode = text.match(/(?<!\d)\d{6}(?!\d)/)?.[0];
  let rest = text;
  if (pincode) rest = rest.replace(pincode, "");
  rest = rest.replace(/(pin\s*code|pincode|pin|पिनकोड|பின்கோடு)\s*[:\-]?/gi, "");
  // Drop leading chatter sentences with no digits ("Address galat hai.", "Ghar ka number missing tha.").
  const sents = rest.split(/(?<=[.!?।])\s+/);
  const firstWithDigit = sents.findIndex((s) => /\d/.test(s));
  if (firstWithDigit > 0) rest = sents.slice(firstWithDigit).join(" ");
  rest = rest.replace(/^.*\b(?:it\s+is|it's|address\s+is|pata\s+hai|address\s+hai|is\s+now)\b[:\s]+/i, "");
  rest = rest.replace(/^\s*(?:full|new|correct|complete)\s+address\s*[:\-]\s*/i, "");

  const pre = earliest(PREFIX, rest), post = earliest(POSTFIX, rest);
  let line1 = "", landmark = "";
  if (post && (!pre || post.idx < pre.idx)) {
    const segs = rest.slice(0, post.idx).split(",");
    landmark = clean(segs.pop() ?? "");
    line1 = clean(segs.join(","));
  } else if (pre) {
    line1 = clean(rest.slice(0, pre.idx));
    landmark = clean(rest.slice(pre.idx + pre.len).replace(/^\s*[:\-]?\s*/, ""));
  } else {
    line1 = clean(rest);
  }
  // A mistyped pincode ("40002", 5 digits) is not part of the landmark; drop it so we ask for the pincode again.
  landmark = landmark.replace(/[\s,]+\d{4,5}$/, "");
  // A street line needs a house number. This also stops "Sorry, 411021 hai" (a pincode correction) from overwriting line1.
  if (line1.length < 5 || !/\d/.test(line1)) line1 = "";
  return { line1: line1 || undefined, landmark: landmark || undefined, pincode };
}

export function parse(text: string, forAddress: boolean): Parsed {
  const address = forAddress ? parseAddress(text) : {};
  return {
    abuse: has(ABUSE, text), offTopic: has(OFF_TOPIC, text), discount: has(DISCOUNT, text), notOrdered: has(NOT_ORDERED, text),
    wantsReturn: has(RETURN, text), prepaid: has(PREPAID, text),
    yes: has(YES_LATIN, text) || has(YES_INDIC, text), no: has(NO_LATIN, text) || has(NO_INDIC, text),
    offset: parseOffset(text), weekday: parseWeekday(text), slot: parseSlot(text), address, lang: detectLanguage(text),
  };
}
