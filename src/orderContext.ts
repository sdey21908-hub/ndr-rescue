// One line that tells the customer which order the message is about: item name and attempt number.
// It is built from TMS data in code, never by the model, and an item name that trips the promise filter is left out.
import type { Lang } from "./messages.js";
import { violatesPromise } from "./safety.js";

export interface OrderInfo { items?: { name?: string; qty?: number }[]; attempt_no?: number }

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
