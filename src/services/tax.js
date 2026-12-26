// What matters for a South African tax year: business costs, VAT, other
// deductions, travel, and which proof is still missing.

import prisma from '../db.js';
import { round2 } from '../utils/money.js';
import { taxYearRange } from '../utils/dates.js';
import { FULL_INVOICE_ABOVE, byTaxUse, needsFullInvoice } from '../config/tax.js';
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
        homeTotal: true, tax: true, fxRate: true, isBusiness: true, taxCategory: true, imageUrl: true, vatNumber: true, invoiceNumber: true, slipTotal: true,
        paidBack: true, paidBackHome: true,
      },
    }),
    logbook(user, range),
  ]);
  const sum = (list, value) => round2(list.reduce((n, e) => n + value(e), 0));
  const paidBack = e => e.paidBack + e.paidBackHome;
  const uses = byTaxUse(entries);
  const business = uses.find(u => u.key === 'business')?.entries || [];
  return {
    year,
    ...range,
    // What a client pays back is often income as well, so a business cost stays whole here.
    business: {
      total: sum(business, e => e.homeTotal), count: business.length, paidBack: sum(business, paidBack),
      vat: sum(business, e => (e.tax || 0) * (e.fxRate || 1)),
    },
    // Of a doctor's bill only what the medical aid does not pay counts.
    others: uses.filter(u => u.key !== 'business').map(({ key, label, entries: list }) => ({
      key, label, total: sum(list, e => e.homeTotal - paidBack(e)), count: list.length, paidBack: sum(list, paidBack),
    })),
    travel: { km: book.businessKm, value: book.claimValue, isRateMissing: book.isRateMissing, hasOpening: Boolean(book.opening), hasClosing: Boolean(book.closing) },
    withoutSlip: entries.filter(e => !e.imageUrl).length,
    withoutInvoice: business.filter(e => needsFullInvoice(e) && !(e.vatNumber && e.invoiceNumber)).length,
    fullInvoiceAbove: FULL_INVOICE_ABOVE,
  };
}
