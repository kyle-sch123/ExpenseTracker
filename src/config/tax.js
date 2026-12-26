// South African tax facts used for reports. Sources are in docs/competitive-analysis.md.
// This helps to organise records; it is not tax advice.

export const VAT_RATE = 0.15;

/** A slip above this needs a full tax invoice, with the buyer's details on it. */
export const FULL_INVOICE_ABOVE = 5000;

/** Fuel and basic foods are zero-rated, so their slips show little or no VAT. */
export const ZERO_RATED_CATEGORIES = new Set(['gas']);

/** SARS reimbursive rate per business kilometre, by tax year. */
const RATE_PER_KM = { 2026: 4.76, 2027: 4.95 };

export function ratePerKm(taxYear) {
  const known = Object.keys(RATE_PER_KM).map(Number).sort((a, b) => a - b);
  const year = known.filter(y => y <= taxYear).pop() ?? known[0];
  return RATE_PER_KM[year];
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
