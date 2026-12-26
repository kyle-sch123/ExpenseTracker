// What matters for a South African tax year: business costs, VAT, other
// deductions, travel, and which proof is still missing.

import prisma from '../db.js';
import { round2 } from '../utils/money.js';
import { taxYearRange } from '../utils/dates.js';
import { FULL_INVOICE_ABOVE, taxCategoryLabel } from '../config/tax.js';
import { logbook } from './trips.js';

export async function taxYearOverview(user, year) {
  const range = taxYearRange(year);
  const [entries, book] = await Promise.all([
    prisma.receipt.findMany({
      where: {
        userId: user.id, type: 'expense', date: { gte: range.start, lt: range.end },
        OR: [{ taxCategory: { not: null } }, { isBusiness: true }],
      },
      select: {
        homeTotal: true, tax: true, fxRate: true, isBusiness: true, taxCategory: true, imageUrl: true, vatNumber: true, invoiceNumber: true,
      },
    }),
    logbook(user, range),
  ]);
  const sum = list => round2(list.reduce((n, e) => n + e.homeTotal, 0));
  const business = entries.filter(e => e.isBusiness);
  const others = Map.groupBy(entries.filter(e => !e.isBusiness && e.taxCategory), e => e.taxCategory);
  return {
    year,
    ...range,
    business: {
      total: sum(business), count: business.length,
      vat: round2(business.reduce((n, e) => n + (e.tax || 0) * (e.fxRate || 1), 0)),
    },
    others: [...others].map(([key, list]) => ({ key, label: taxCategoryLabel(key), total: sum(list), count: list.length })),
    travel: { km: book.businessKm, value: book.claimValue, isRateMissing: book.isRateMissing, hasOpening: Boolean(book.opening), hasClosing: Boolean(book.closing) },
    withoutSlip: entries.filter(e => !e.imageUrl).length,
    // Above this amount SARS wants a full tax invoice.
    withoutInvoice: business.filter(e => e.homeTotal > FULL_INVOICE_ABOVE && !(e.vatNumber && e.invoiceNumber)).length,
    fullInvoiceAbove: FULL_INVOICE_ABOVE,
  };
}
