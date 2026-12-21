// Re-attempt rules from the brief: today to 3 days ahead (IST), never Sunday.
const MON = ["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];

export function istToday(now: Date = new Date()): Date {
  const ist = new Date(now.getTime() + 5.5 * 3600_000);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()));
}
export const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400_000);
export const isoDate = (d: Date) => d.toISOString().slice(0, 10);
export const prettyDate = (iso: string) => { const d = new Date(iso + "T00:00:00Z"); return `${d.getUTCDate()} ${MON[d.getUTCMonth()]}`; };

export function validDates(now: Date = new Date()): string[] {
  const t = istToday(now);
  return [0, 1, 2, 3].map((n) => addDays(t, n)).filter((d) => d.getUTCDay() !== 0).map(isoDate);
}
export function resolveOffset(offset: number, now: Date = new Date()): { ok: true; date: string } | { ok: false; options: string[] } {
  const date = isoDate(addDays(istToday(now), offset));
  return validDates(now).includes(date) ? { ok: true, date } : { ok: false, options: validDates(now) };
}
