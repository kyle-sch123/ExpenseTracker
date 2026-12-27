// From a photo or PDF to a saved expense: read it, check it, file it.

import { createHash } from 'node:crypto';
import prisma from '../db.js';
import { addDays, addMonths, diffDays, isYmd, todayIn } from '../utils/dates.js';
import { UserError } from '../utils/errors.js';
import { fileTypeOf } from '../utils/fileType.js';
import { round2 } from '../utils/money.js';
import { VAT_RATE } from '../config/tax.js';
import { captionForGemini, cleanCaption, readCaption } from '../bot/captions.js';
import { ownAccounts } from './accounts.js';
import { customCategories } from './categories.js';
import { createEntry } from './expenses.js';
import { callsToday, extractReceipt, extractStatement } from './gemini.js';
import { previewTransactions } from './importer.js';
import { deleteFiles, saveFile } from './storage.js';

export const SLIP_TYPES = new Set([
  'image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf', // what Gemini can read
]);

// Reasons that say nothing about the slip itself.
const CANNOT_READ_NOW = new Set(['QUOTA_EXCEEDED', 'AI_ERROR', 'NOT_CONFIGURED']);

const near = (a, b) => Math.abs(a - b) <= Math.max(1, Math.abs(b) * 0.01);

/** Fix what can be fixed about the date and say what looks off. */
function checkDate(raw, today) {
  if (!isYmd(raw)) return { date: today, reason: 'date-missing' };
  if (raw <= addDays(today, 1)) {
    return { date: raw > today ? today : raw, reason: diffDays(today, raw) > 730 ? 'date-odd' : null };
  }
  // A date in the future is often day and month read the wrong way round.
  const [y, m, d] = raw.split('-');
  const swapped = `${y}-${d}-${m}`;
  if (isYmd(swapped) && swapped <= today) return { date: swapped, reason: 'date' };
  return { date: today, reason: 'date-odd' };
}

/** Things a person should look at. Not the total, when they said it themselves. */
function findProblems(data, total, { tip, isSaid }) {
  const problems = [];
  const unsure = new Set(data.unsure || []);
  if (!isSaid && (!data.readable || unsure.has('total'))) problems.push('total');
  for (const field of ['merchant', 'currency', 'items']) if (unsure.has(field)) problems.push(field);

  const lines = round2((data.items || []).reduce((n, i) => n + (Number(i.total) || 0), 0));
  const amount = Math.abs(total);
  if (data.items?.length && lines !== 0 && !isSaid) {
    const vat = Number(data.vat) || 0;
    const onTop = Number(tip) || 0;
    // Slips list prices with VAT, invoices often without.
    const accepted = [amount, amount - onTop, amount - vat, amount - vat - onTop, Math.abs(Number(data.subtotal) || amount)];
    if (!accepted.some(value => near(Math.abs(lines), value))) problems.push('items-total');
  }
  // VAT is at most 15/115 of the total. Less is normal: many foods are zero-rated.
  const mostVat = amount * VAT_RATE / (1 + VAT_RATE);
  if ((data.currency || 'ZAR') === 'ZAR' && (unsure.has('vat') || Number(data.vat) > mostVat + Math.max(0.5, mostVat * 0.01))) problems.push('vat');
  return problems;
}

/**
 * What was paid, from the slip and from what they say with it: "it was 800", "with 50 tip".
 * @param {{ total: number, tip?: number, items?: Object[] }} slip
 * @param {{ price?: Object, tip?: Object }} said - from readCaption()
 * @returns {{ total: number, tip: number|null, isSaid: boolean }} isSaid: the total is theirs, and not from the slip
 */
function readPaid({ total, tip = null, items = [] }, said) {
  const isSaid = Boolean(said.price && (said.price.isSure || !total));
  const paid = isSaid ? said.price.amount : total;
  if (!said.tip || !paid) return { total: paid, tip, isSaid };
  const { amount, percent, isWas } = said.tip;
  // "It was 700 with 60 tip", for a slip of 640: it is in there already. "Dinner 640, tip 60" is what it cost without.
  if (isWas || (isSaid && total > 0 && paid > total)) return { total: paid, tip: percent ? round2(paid * percent / (100 + percent)) : amount, isSaid };
  // A slip can have the tip in its total already. When its lines add up to that, it has not.
  const lines = round2((items || []).reduce((n, i) => n + (Number(i.total) || 0), 0));
  const bill = round2(paid - (tip && !(lines && near(lines, paid)) ? Math.abs(tip) : 0));
  const added = percent ? round2(bill * percent / 100) : amount;
  return { total: round2(bill + added), tip: added, isSaid };
}

/** Saves what was read. Its file goes when that fails, unless something was saved with it after all. */
async function createWithFile(uploading, user, input, options) {
  const filePath = await uploading;
  try {
    return await createEntry(user, { ...input, filePath }, options);
  } catch (err) {
    const isInUse = filePath && await prisma.receipt.findFirst({ where: { imageUrl: filePath }, select: { id: true } }).catch(() => true);
    if (filePath && !isInUse) await deleteFiles([filePath]);
    throw err;
  }
}

/**
 * Read and save a slip. When it cannot be read, the file is kept with an empty
 * amount, so nobody has to photograph it again.
 *
 * @returns {Promise<{ kind: 'entry', entry, duplicate, bill, alerts, ask?: Object, isFromCaption?: boolean }
 *   | { kind: 'unread', entry, reason: 'busy'|'no-total' }
 *   | { kind: 'same-file', entry } | { kind: 'statement', preview }>}
 */
export async function processSlip(user, { buffer, caption: typed, source = 'photo', today = todayIn(user.timezone) }) {
  const mimeType = fileTypeOf(buffer);
  if (!mimeType) throw new UserError('That file is not a photo or PDF that I can open.', { status: 415 });
  const fileHash = createHash('sha256').update(buffer).digest('hex');
  const [same, custom, accounts] = await Promise.all([
    prisma.receipt.findFirst({ where: { userId: user.id, fileHash }, orderBy: { createdAt: 'desc' } }),
    customCategories(user.id), ownAccounts(user), callsToday(), // the AI is asked next, unless there is no room for more today
  ]);
  if (same) return { kind: 'same-file', entry: same };

  const base64 = buffer.toString('base64');
  const uploading = saveFile(buffer, mimeType).catch(err => {
    console.warn('[Slips] The file was not stored:', err.message);
    return null;
  });
  const discard = async () => { const path = await uploading; if (path) await deleteFiles([path]); };
  const { caption, leftOut } = cleanCaption(typed);
  const said = readCaption(caption, { today, custom, accounts });
  const thing = said.thing && said.thing.charAt(0).toUpperCase() + said.thing.slice(1);

  let data;
  try {
    data = await extractReceipt({ base64, mimeType, today, caption: captionForGemini(caption), custom });
    if (data.document_type === 'bank_statement') {
      const { transactions } = await extractStatement({ base64, mimeType, today, custom });
      await discard();
      return { kind: 'statement', preview: await previewTransactions(user, transactions) };
    }
  } catch (err) {
    const filePath = CANNOT_READ_NOW.has(err.code) ? await uploading : null;
    if (!filePath) { await discard(); throw err; }
    // "Petrol 650" says enough without the slip.
    const paid = readPaid({ total: 0 }, said);
    const { entry, ...result } = await createWithFile(uploading, user, {
      amount: paid.total * (said.isRefund ? -1 : 1), tip: paid.tip, currency: said.price?.currency, isUnread: !paid.total, merchant: thing || 'Unknown merchant', reviewReasons: paid.total ? [] : ['unread'],
      fileType: mimeType, fileHash, ...(said.ask && !paid.total && { note: caption }), ...said.fields,
      ...(said.fields.category && { categoryIsExplicit: true }),
    }, { source, today, findDuplicates: Boolean(paid.total) });
    return paid.total ? { kind: 'entry', entry, ...result, ask: said.ask, isFromCaption: true, leftOut } : { kind: 'unread', entry, reason: 'busy', leftOut };
  }

  const isPayslip = data.document_type === 'payslip';
  const paid = readPaid({ total: Math.abs(Number(data.total) || 0), tip: data.tip, items: data.items }, said);
  const hasTotal = paid.total !== 0;
  const total = paid.total * (data.is_refund || said.isRefund ? -1 : 1);
  const checked = checkDate(data.date, today);
  const vatNumber = String(data.vat_number || '').replace(/\D/g, '');
  const returnBy = data.return_days > 0 && data.return_days <= 365 ? addDays(checked.date, data.return_days) : null;

  const result = await createWithFile(uploading, user, {
    type: isPayslip ? 'income' : 'expense',
    amount: total,
    isUnread: !hasTotal,
    currency: (paid.isSaid && said.price.currency) || data.currency || user.currency,
    merchant: data.merchant || thing || 'Unknown merchant',
    merchantAddress: data.merchant_address,
    date: checked.date,
    time: data.time,
    subtotal: data.subtotal,
    tax: data.vat,
    tip: paid.tip,
    paymentMethod: data.payment_method,
    category: isPayslip ? 'salary' : data.category,
    items: data.items,
    vatNumber: vatNumber.length === 10 ? vatNumber : null,
    invoiceNumber: data.invoice_number,
    warrantyUntil: data.warranty_months > 0 && data.warranty_months <= 240 ? addMonths(checked.date, data.warranty_months) : null,
    returnBy: returnBy && returnBy >= today ? returnBy : null,
    reviewReasons: hasTotal ? [...findProblems(data, total, paid), ...(checked.reason ? [checked.reason] : [])] : ['unread'],
    fileType: mimeType,
    fileHash,
    rawJson: JSON.stringify(data),
    ...said.fields,
    ...(said.fields?.category && { categoryIsExplicit: true }),
  }, { source, today, findDuplicates: hasTotal });
  if (!hasTotal) return { kind: 'unread', entry: result.entry, reason: 'no-total', leftOut };
  return { kind: 'entry', ...result, ask: said.ask, leftOut };
}
