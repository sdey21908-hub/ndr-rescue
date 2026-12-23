// One line that tells the customer which order the message is about: item name and attempt number.
// It is built from TMS data in code, never by the model, and an item name that trips the promise filter is left out.
import type { Lang } from "./messages.js";
import { violatesPromise } from "./safety.js";

export interface OrderInfo { items?: { name?: string; qty?: number }[]; attempt_no?: number; payment_mode?: string; cod_amount?: number }

const FMT: Record<Lang, { line: (brand: string, item: string, n: number | null) => string; more: (k: number) => string }> = {
  en: { line: (b, i, n) => `${b} order: ${i}${n ? ` (delivery attempt ${n})` : ""}`, more: (k) => ` + ${k} more` },
  hinglish: { line: (b, i, n) => `${b} order: ${i}${n ? ` (delivery attempt ${n})` : ""}`, more: (k) => ` + ${k} aur` },
  hi: { line: (b, i, n) => `${b} ऑर्डर: ${i}${n ? ` (डिलीवरी प्रयास ${n})` : ""}`, more: (k) => ` + ${k} और` },
  ta: { line: (b, i, n) => `${b} ஆர்டர்: ${i}${n ? ` (டெலிவரி முயற்சி ${n})` : ""}`, more: (k) => ` + ${k} மேலும்` },
};

export function orderLine(lang: Lang, brand: string, o: OrderInfo): string | null {
  const names = (o.items ?? []).map((x) => String(x?.name ?? "").trim().slice(0, 60)).filter(Boolean);
  const n = Number.isInteger(o.attempt_no) && (o.attempt_no as number) > 0 ? (o.attempt_no as number) : null;
  if (!names.length && !n) return null;
  const f = FMT[lang];
  const item = names.length ? names[0] + (names.length > 1 ? f.more(names.length - 1) : "") : "";
  const line = names.length ? f.line(brand, item, n) : "";
  if (!line) return null;
  return violatesPromise(line) ? null : line;
}

// A customer asking what the order is. Kept narrow so that returns and "I never ordered" are not caught.
const ASKS = /\bwhat(?:'s| is| was)?\s+(?:in\s+)?(?:my|the|this)\s+(?:order|parcel|package)\b(?!\s+status)|\b(?:order|parcel|package)\s+details?\b|\bdetails?\s+of\s+(?:my|the|this)\s+order\b|\bwhat\s+did\s+i\s+order\b|\border\s+m(?:e|ein)\s+kya\b|\bkya\s+order\s+(?:kiya|tha)\b|\bkaun\s*sa\s+order\b|कौन\s*सा\s*ऑर्डर|ऑर्डर\s*में\s*क्या|என்ன\s*ஆர்டர்|ஆர்டரில்\s*என்ன|ஆர்டர்\s*விவரம்/i;
export const asksOrderDetails = (t: string) => ASKS.test(t);

const DETAIL: Record<Lang, { head: (b: string, awb: string) => string; items: string; cod: (a: number) => string; paid: string }> = {
  en: { head: (b, a) => `Your ${b} order, shipment ${a}.`, items: "Items", cod: (a) => `Payment: cash on delivery, Rs ${a}.`, paid: "Payment: prepaid." },
  hinglish: { head: (b, a) => `Aapka ${b} order, shipment ${a}.`, items: "Items", cod: (a) => `Payment: cash on delivery, Rs ${a}.`, paid: "Payment: prepaid." },
  hi: { head: (b, a) => `आपका ${b} ऑर्डर, शिपमेंट ${a}।`, items: "सामान", cod: (a) => `भुगतान: कैश ऑन डिलीवरी, ₹${a}।`, paid: "भुगतान: प्रीपेड।" },
  ta: { head: (b, a) => `உங்கள் ${b} ஆர்டர், ஷிப்மென்ட் ${a}.`, items: "பொருட்கள்", cod: (a) => `கட்டணம்: கேஷ் ஆன் டெலிவரி, ₹${a}.`, paid: "கட்டணம்: ப்ரீபெய்ட்." },
};

export function orderDetails(lang: Lang, brand: string, awb: string, o: OrderInfo): string {
  const d = DETAIL[lang];
  const names = (o.items ?? []).map((x) => String(x?.name ?? "").trim().slice(0, 60)).filter((n) => n && !violatesPromise(n));
  const pay = o.payment_mode === "COD" && o.cod_amount ? d.cod(o.cod_amount) : o.payment_mode === "PREPAID" ? d.paid : "";
  return [d.head(brand, awb), names.length ? `${d.items}: ${names.join(", ")}` : "", pay].filter(Boolean).join("\n");
}
