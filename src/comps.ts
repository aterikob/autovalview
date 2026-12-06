// Comp sources, query building, SportsCardsPro API, and valuation math.

export interface Card {
  year: string; set: string; player: string; number: string; parallel: string; grader: string; grade: string;
}

export function buildQuery(c: Card): string {
  const parts = [c.year, c.set, c.player, c.number ? `#${c.number.replace(/^#/, '')}` : '', c.parallel];
  if (c.grader) parts.push(`${c.grader} ${c.grade}`.trim());
  return parts.map((p) => p.trim()).filter(Boolean).join(' ').replace(/\s+/g, ' ');
}

export interface Source {
  id: string;
  name: string;
  what: string;
  access: 'api' | 'link' | 'link+copy';
  url: (q: string) => string;
}

const enc = encodeURIComponent;

// eBay category 261328 = Sports Trading Cards > Trading Card Singles (US site).
export const SOURCES: Source[] = [
  {
    id: 'ebay', name: 'eBay sold', what: 'Completed sales, last ~90 days. The biggest pool of real prices.', access: 'link',
    url: (q) => `https://www.ebay.com/sch/i.html?_nkw=${enc(q)}&_sacat=261328&LH_Sold=1&LH_Complete=1&_sop=13`,
  },
  {
    id: '130point', name: '130point', what: 'eBay sold data including accepted Best Offer prices. Free.', access: 'link+copy',
    url: () => `https://130point.com/sales/`,
  },
  {
    id: 'scp', name: 'SportsCardsPro', what: 'Price guide by grade (raw, PSA 9, PSA 10, BGS, SGC). Has an API with a paid token.', access: 'api',
    url: (q) => `https://www.sportscardspro.com/search-products?q=${enc(q)}&type=prices`,
  },
  {
    id: 'cardladder', name: 'Card Ladder', what: 'Sales history from many auction houses. Subscription for full data.', access: 'link+copy',
    url: () => `https://app.cardladder.com/sales-history`,
  },
  {
    id: 'psa', name: 'PSA Auction Prices', what: 'Graded (PSA) sales by grade from major marketplaces.', access: 'link+copy',
    url: () => `https://www.psacard.com/auctionprices`,
  },
];

// ---------- SportsCardsPro API ----------
export interface ScpProduct {
  id: string; name: string; set: string;
  prices: { label: string; cents?: number }[];
}

const SCP_FIELDS: [string, string][] = [
  ['loose-price', 'Ungraded'],
  ['cib-price', 'Grade 7'],
  ['new-price', 'Grade 8'],
  ['graded-price', 'Grade 9'],
  ['box-only-price', 'Grade 9.5'],
  ['manual-only-price', 'PSA 10'],
  ['bgs-10-price', 'BGS 10'],
  ['condition-18-price', 'SGC 10'],
  ['condition-17-price', 'CGC 10'],
];

export async function scpSearch(token: string, q: string): Promise<ScpProduct[]> {
  const url = `https://www.sportscardspro.com/api/products?t=${enc(token)}&q=${enc(q)}`;
  const r = await fetch(url);
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j['error-message'] || `SportsCardsPro returned ${r.status}${r.status === 401 || r.status === 403 ? ' (check your token)' : ''}`);
  if (j.status && j.status !== 'success') throw new Error(j['error-message'] || 'SportsCardsPro error');
  return (j.products ?? []).slice(0, 8).map((p: Record<string, unknown>) => ({
    id: String(p.id),
    name: String(p['product-name'] ?? ''),
    set: String(p['console-name'] ?? ''),
    prices: SCP_FIELDS.map(([k, label]) => ({ label, cents: typeof p[k] === 'number' ? (p[k] as number) : undefined })),
  }));
}

/** Which SportsCardsPro price column matches the card's grade. */
export function scpColumnFor(grader: string, grade: string): string {
  const g = parseFloat(grade);
  if (!grader || isNaN(g)) return 'Ungraded';
  if (g === 10) return grader === 'BGS' ? 'BGS 10' : grader === 'SGC' ? 'SGC 10' : grader === 'CGC' ? 'CGC 10' : 'PSA 10';
  if (g >= 9.5) return 'Grade 9.5';
  if (g >= 9) return 'Grade 9';
  if (g >= 8) return 'Grade 8';
  if (g >= 7) return 'Grade 7';
  return 'Ungraded';
}

// ---------- Valuation ----------
export interface Comp { price: number; date: string; source: string; note: string; url?: string; match?: boolean }
export type Method = 'median' | 'trimmed' | 'recent';

export interface Valuation { estimate: number; low: number; high: number; n: number; method: Method }

export function value(comps: Comp[], method: Method): Valuation | null {
  const prices = comps.map((c) => c.price).filter((p) => p > 0);
  if (!prices.length) return null;
  const sorted = [...prices].sort((a, b) => a - b);
  let estimate: number;
  if (method === 'trimmed' && sorted.length >= 4) {
    const cut = Math.max(1, Math.floor(sorted.length * 0.1));
    const kept = sorted.slice(cut, sorted.length - cut);
    estimate = kept.reduce((a, b) => a + b, 0) / kept.length;
  } else if (method === 'recent') {
    const recent = [...comps].filter((c) => c.price > 0).sort((a, b) => (b.date || '').localeCompare(a.date || '')).slice(0, 3);
    estimate = recent.reduce((a, c) => a + c.price, 0) / recent.length;
  } else {
    const m = Math.floor(sorted.length / 2);
    estimate = sorted.length % 2 ? sorted[m] : (sorted[m - 1] + sorted[m]) / 2;
  }
  return { estimate, low: sorted[0], high: sorted[sorted.length - 1], n: sorted.length, method };
}

export const money = (n: number) => n.toLocaleString(undefined, { style: 'currency', currency: 'USD' });
