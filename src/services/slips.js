// From a photo or PDF to a saved expense: read it, check it, file it.

import { createHash } from 'node:crypto';
import prisma from '../db.js';
import { addDays, addMonths, diffDays, isYmd, todayIn } from '../utils/dates.js';
import { UserError } from '../utils/errors.js';
import { fileTypeOf } from '../utils/fileType.js';
import { round2 } from '../utils/money.js';
import { VAT_RATE } from '../config/tax.js';
import { parseCorrection } from '../bot/corrections.js';
import { takePrivate } from '../bot/quickAdd.js';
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

/** Things a person should look at. */
function findProblems(data, total) {
  const problems = [];
  const unsure = new Set(data.unsure || []);
  if (!data.readable || unsure.has('total')) problems.push('total');
  for (const field of ['merchant', 'currency', 'items']) if (unsure.has(field)) problems.push(field);

  const lines = round2((data.items || []).reduce((n, i) => n + (Number(i.total) || 0), 0));
  const amount = Math.abs(total);
  if (data.items?.length && lines !== 0) {
    const vat = Number(data.vat) || 0;
    const tip = Number(data.tip) || 0;
    // Slips list prices with VAT, invoices often without.
    const accepted = [amount, amount - tip, amount - vat, amount - vat - tip, Math.abs(Number(data.subtotal) || amount)];
    if (!accepted.some(value => near(Math.abs(lines), value))) problems.push('items-total');
  }
  // VAT is at most 15/115 of the total. Less is normal: many foods are zero-rated.
  const mostVat = amount * VAT_RATE / (1 + VAT_RATE);
  if ((data.currency || 'ZAR') === 'ZAR' && (unsure.has('vat') || Number(data.vat) > mostVat + Math.max(0.5, mostVat * 0.01))) problems.push('vat');
  return problems;
}

/**
 * A caption may say more: "for work", "#durban", "lunch with client". What it asks to
 * be done, such as "split with Sam" or "claim from Acme", is for the chat (`ask`).
 */
function readCaption(caption, context) {
  const { isPrivate, rest: said } = takePrivate(caption || '');
  const hidden = isPrivate && { isPrivate };
  if (!said) return { fields: { ...hidden } };
  const read = parseCorrection(said, { ...context, replying: true });
  if (['split', 'claim', 'divide'].includes(read?.action)) return { ask: read, fields: { ...hidden } };
  if (read?.action === 'patch') {
    const { total, addTags, ...rest } = read.patch;
    return { fields: { ...rest, ...hidden, ...(addTags && { tags: addTags }) } };
  }
  return { fields: { note: said, ...hidden } };
}

/**
 * Read and save a slip. When it cannot be read, the file is kept with an empty
 * amount, so nobody has to photograph it again.
 *
 * @returns {Promise<{ kind: 'entry', entry, duplicate, bill, alerts, split? }
 *   | { kind: 'unread', entry, reason: 'busy'|'no-total' }
 *   | { kind: 'same-file', entry } | { kind: 'statement', preview }>}
 */
export async function processSlip(user, { buffer, caption, source = 'photo', today = todayIn(user.timezone) }) {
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
  const said = readCaption(caption, { today, custom, accounts });

  let data;
  try {
    data = await extractReceipt({ base64, mimeType, today, caption, custom });
    if (data.document_type === 'bank_statement') {
      const { transactions } = await extractStatement({ base64, mimeType, today, custom });
      await discard();
      return { kind: 'statement', preview: await previewTransactions(user, transactions) };
    }
  } catch (err) {
    const filePath = CANNOT_READ_NOW.has(err.code) ? await uploading : null;
    if (!filePath) { await discard(); throw err; }
    const { entry } = await createEntry(user, {
      amount: 0, isUnread: true, merchant: 'Unknown merchant', reviewReasons: ['unread'],
      filePath, fileType: mimeType, fileHash, ...(said.ask && { note: caption }), ...said.fields,
    }, { source, today });
    return { kind: 'unread', entry, reason: 'busy' };
  }
  const hasTotal = Number.isFinite(Number(data.total)) && Number(data.total) !== 0;

  const isPayslip = data.document_type === 'payslip';
  const total = Math.abs(Number(data.total) || 0) * (data.is_refund ? -1 : 1);
  const checked = checkDate(data.date, today);
  const vatNumber = String(data.vat_number || '').replace(/\D/g, '');
  const returnBy = data.return_days > 0 && data.return_days <= 365 ? addDays(checked.date, data.return_days) : null;

  const result = await createEntry(user, {
    type: isPayslip ? 'income' : 'expense',
    amount: total,
    isUnread: !hasTotal,
    currency: data.currency || user.currency,
    merchant: data.merchant || 'Unknown merchant',
    merchantAddress: data.merchant_address,
    date: checked.date,
    time: data.time,
    subtotal: data.subtotal,
    tax: data.vat,
    tip: data.tip,
    paymentMethod: data.payment_method,
    category: isPayslip ? 'salary' : data.category,
    items: data.items,
    vatNumber: vatNumber.length === 10 ? vatNumber : null,
    invoiceNumber: data.invoice_number,
    warrantyUntil: data.warranty_months > 0 && data.warranty_months <= 240 ? addMonths(checked.date, data.warranty_months) : null,
    returnBy: returnBy && returnBy >= today ? returnBy : null,
    reviewReasons: hasTotal ? [...findProblems(data, total), ...(checked.reason ? [checked.reason] : [])] : ['unread'],
    filePath: await uploading,
    fileType: mimeType,
    fileHash,
    rawJson: JSON.stringify(data),
    ...said.fields,
    ...(said.fields?.category && { categoryIsExplicit: true }),
  }, { source, today, findDuplicates: hasTotal });
  if (!hasTotal) return { kind: 'unread', entry: result.entry, reason: 'no-total' };
  return { kind: 'entry', ...result, ask: said.ask };
}
