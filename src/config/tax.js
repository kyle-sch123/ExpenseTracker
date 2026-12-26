// South African tax facts used for reports. Sources are in docs/competitive-analysis.md.
// This helps to organise records; it is not tax advice.

export const VAT_RATE = 0.15;

/** A slip above this needs a full tax invoice, with the buyer's details on it. */
export const FULL_INVOICE_ABOVE = 5000;

/** The limit is for the whole slip, also when only a part of it was for business. */
export const needsFullInvoice = ({ homeTotal, slipTotal, fxRate }) => homeTotal > FULL_INVOICE_ABOVE || (!fxRate && slipTotal > FULL_INVOICE_ABOVE);

/** SARS reimbursive rate per business kilometre, by tax year. Add the new one each March. */
const RATE_PER_KM = { 2026: 4.76, 2027: 4.95 };

export const isRateKnown = taxYear => taxYear in RATE_PER_KM;

/** The rate for a tax year. One that is not listed gets the nearest that is. */
export function ratePerKm(taxYear) {
  const known = Object.keys(RATE_PER_KM).map(Number);
  return RATE_PER_KM[Math.min(Math.max(taxYear, ...known.slice(0, 1)), known.at(-1))];
}

/** What a slip may be kept for at tax time. */
export const TAX_CATEGORIES = [
  { key: 'business', label: 'Business expense' },
  { key: 'medical', label: 'Medical (out of pocket)' },
  { key: 'donation', label: 'Donation (section 18A)' },
  { key: 'home-office', label: 'Home office' },
  { key: 'travel', label: 'Work travel' },
  { key: 'retirement', label: 'Retirement contribution' },
];

export function taxCategoryLabel(key) {
  return TAX_CATEGORIES.find(c => c.key === key)?.label || null;
}

/** What was kept for tax, per use and in the order above. What is for the business is that first. */
export function byTaxUse(entries) {
  const groups = Map.groupBy(entries, e => (e.isBusiness ? 'business' : e.taxCategory));
  return TAX_CATEGORIES.filter(c => groups.has(c.key)).map(c => ({ ...c, entries: groups.get(c.key) }));
}
