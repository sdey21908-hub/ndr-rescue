// Per-brand configuration: which outcomes the agent may write and which languages it may reply in.
// Add a brand here, or set BRAND_CONFIG='{"Bewakoof":{"allowedActions":["reattempt","address"]}}' without a code change.
// A brand that is not listed gets the defaults (everything allowed, all four languages).
import type { Lang } from "./messages.js";

export type ActionType = "reattempt" | "address" | "prepaid" | "rto";
export interface BrandConfig { allowedActions: ActionType[]; languages: Lang[] }

const DEFAULT: BrandConfig = { allowedActions: ["reattempt", "address", "prepaid", "rto"], languages: ["en", "hinglish", "hi", "ta"] };
const BRANDS: Record<string, Partial<BrandConfig>> = {};

function fromEnv(): Record<string, Partial<BrandConfig>> {
  try { return process.env.BRAND_CONFIG ? JSON.parse(process.env.BRAND_CONFIG) : {}; } catch { return {}; }
}

export const brandConfig = (brand: string): BrandConfig => ({ ...DEFAULT, ...BRANDS[brand], ...fromEnv()[brand] });
export const brandAllows = (brand: string, t: ActionType) => brandConfig(brand).allowedActions.includes(t);
/** Keep replies inside the brand's languages: an unlisted language falls back to the brand's first one. */
export const clampLang = (brand: string, l: Lang): Lang => { const c = brandConfig(brand).languages; return c.includes(l) ? l : c[0] ?? "en"; };
