// Safety layer: code-enforced, never left to the prompt.

// STOP wins over everything and is checked before any model call.
// "stop wasting my time" is an insult, not an opt-out request, so it is excluded.
const STOP_RE = /\bstop\b(?!\s+(?:wasting|being|lying|talking\s+rubbish))|\bunsubscribe\b|बंद\s*करो|मैसेज\s*मत|मत\s*भेजो|mat\s*bhejo|நிறுத்து|நிறுத்துங்கள்/i;
export const isStop = (t: string) => STOP_RE.test(t);

// Anything that sounds like money back, a discount or free delivery, in 4 languages.
const PROMISE_RE = new RegExp([
  "refund", "discount", "cash\\s*back", "cashback", "free\\s+deliver", "money\\s*back", "\\d+\\s*%\\s*off", "voucher", "coupon",
  "रिफंड", "छूट", "डिस्काउंट", "कैशबैक", "मुफ़?्त", "पैसे\\s*वापस",
  "தள்ளுபடி", "ரீஃபண்ட்", "ரிஃபண்ட்", "இலவச", "கேஷ்பேக்",
].join("|"), "i");
export const violatesPromise = (t: string) => PROMISE_RE.test(t);

// Masks personal data before text reaches an LLM or a log line.
export function maskPII(text: string, known: string[] = []): string {
  let out = text;
  for (const k of known.filter((x) => x && x.length > 2)) out = out.split(k).join("<NAME>");
  return out
    .replace(/[\w.+-]+@[\w-]+\.[\w.]+/g, "<EMAIL>")
    .replace(/(?:\+?91[\s-]?)?[6-9]\d{9}\b/g, "<PHONE>")
    .replace(/(?<!\d)\d{6}(?!\d)/g, "<PIN>")
    .replace(/\d{7,}/g, "<NUM>");
}
