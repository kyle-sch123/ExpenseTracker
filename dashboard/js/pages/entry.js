// One entry: its slip beside the fields, with everything the slip reader may have got wrong open to correction.

import { h, icon, replace, uid } from '../dom.js';
import { api } from '../api.js';
import { undoDelete } from '../deleted.js';
import { app, category, categoriesOf, memberName } from '../store.js';
import { billText, currencyOptions, money, owedText, parseAmount, plural } from '../format.js';
import { formatDay } from '../dates.js';
import { suggestNames } from '../people.js';
import { navigate } from '../router.js';
import { actionButton, busy, checkbox, confirmDialog, field, formAlert, formSnapshot, notice, openDialog, segmented, toast, toastError, wireForm } from '../ui.js';

const REASONS = {
  duplicate: 'It may be a duplicate.',
  'items-total': 'The items do not add up to the total.',
  date: 'The date was hard to read.',
  'date-missing': 'There was no date on the slip, so the day it was sent is used.',
  'date-odd': 'The date looks unusual.',
  total: 'The total was hard to read.',
  merchant: 'The shop name was hard to read.',
  vat: 'The VAT does not match the total.',
  currency: 'The currency was hard to read.',
  items: 'Some items were hard to read.',
  unread: 'The slip could not be read. Fill in the amount and the shop.',
  'no-rate': 'There is no exchange rate for it yet, so it is not converted.',
};
const SOURCES = { photo: 'a photo', pdf: 'a PDF', text: 'a chat message', voice: 'a voice note', web: 'the dashboard', import: 'a bank import', recurring: 'a bill', manual: 'hand' };

export async function openEntry(id, { onClose, onChange }) {
  const load = () => api(`/receipts/${encodeURIComponent(id)}`);
  const first = await load();
  const side = h('div', { class: 'stack' });
  const body = h('div', { class: first.hasFile ? 'entry has-slip' : 'entry' }, first.hasFile && slipViewer(first), side);
  let dirty = () => false;
  const dialog = openDialog({ title: first.merchant, size: 'wide', body, onClose, isDirty: () => dirty() });
  const changed = () => { onChange(); };
  /** Ask, delete, and offer to bring it back. */
  const remove = async (options, path, request, text) => {
    let kept;
    if (!await confirmDialog({ ...options, work: async () => { ({ kept } = await api(path, request)); } })) return;
    dirty = () => false;
    dialog.close();
    toast(text, undoDelete(kept, changed));
    changed();
  };

  const show = (entry, { justDivided = false } = {}) => {
    const about = h('p', { class: 'small muted', text: `Logged from ${SOURCES[entry.source] || entry.source} on ${formatDay(entry.createdAt.slice(0, 10))}.` });
    dialog.foot.hidden = false;
    if (!entry.isMine) {
      replace(side, notice('info', h('span', { text: `Logged by ${memberName(entry.userId)}. Only they can change it.` })), readOnly(entry), about);
      replace(dialog.foot, h('button', { type: 'button', class: 'btn', text: 'Close', onclick: () => dialog.close() }));
      return;
    }
    const form = editForm(entry, { dialog, changed });
    const parts = partsBox(entry, {
      open: justDivided,
      isBlocked: () => form.isDirty() && 'Save or cancel your other changes first.',
      onDivided: async () => { changed(); show(await load(), { justDivided: true }); },
      onJoined: async joined => {
        changed();
        if (joined.id === id) show(await load()); else navigate(entryLink(joined.id), { replace: true, state: history.state });
      },
    });
    dirty = form.isDirty;
    replace(side,
      entry.needsReview && reviewBox(entry, { dialog, changed, remove }),
      entry.parts && notice('info', h('span', { text: `This is one part of a slip of ${money(entry.slipTotal, entry.currency)}. The shop, date and payment method change for all its parts.` })),
      form.el, parts, splitBox(entry, changed), about);
    replace(dialog.foot,
      h('button', {
        type: 'button', class: 'btn btn-danger-quiet', onclick: () => remove({
          title: `Delete ${entry.merchant}, ${money(entry.total, entry.currency)}?`,
          text: `The entry from ${formatDay(entry.date)} will be deleted${entry.hasFile && !entry.parts ? ', together with its slip' : ''}. ${entry.parts ? 'The other parts of this slip stay. ' : ''}You can bring it back for 7 days, in Settings.`,
          confirm: 'Delete entry',
        }, `/receipts/${entry.id}`, { method: 'DELETE' }, `Deleted ${entry.merchant}.`),
      }, icon('trash', { size: 18 }), 'Delete…'),
      h('span', { class: 'grow' }),
      h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: () => { dirty = () => false; dialog.close(); } }),
      form.button);
    if (justDivided) {
      parts.scrollIntoView({ block: 'start' });
      parts.querySelector('summary').focus({ preventScroll: true });
    }
  };
  show(first);
  return dialog;
}

/** The address of another entry, with the list behind it as it is. */
function entryLink(id) {
  const url = new URL(location.href);
  url.searchParams.set('entry', id);
  return url;
}

// ── The slip ─────────────────────────────────────────────────────────────────

function slipViewer(entry) {
  const box = h('div', { class: 'slip' });
  const load = async () => {
    replace(box, h('div', { class: 'skel slip-skel' }));
    try {
      const file = await api(`/receipts/${entry.id}/file`);
      if (file.type === 'application/pdf') {
        replace(box, h('div', { class: 'slip-pdf stack' }, icon('file', { size: 32 }),
          h('p', { text: 'The slip is a PDF.' }),
          h('a', { class: 'btn', href: file.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open the PDF in a new tab', icon('external', { size: 16 }))));
        return;
      }
      const steps = [100, 160, 240, 340];
      let step = 0;
      const img = h('img', { src: file.url, alt: `Slip from ${entry.merchant}`, class: 'slip-img', referrerpolicy: 'no-referrer' });
      const frame = h('div', { class: 'slip-frame', tabindex: '0', role: 'group', 'aria-label': 'Slip picture. Scroll to move around when zoomed in.' }, img);
      const label = h('span', { class: 'small muted num', 'aria-live': 'polite', text: '100%' });
      const zoom = to => {
        step = Math.max(0, Math.min(steps.length - 1, to));
        img.style.width = `${steps[step]}%`;
        label.textContent = `${steps[step]}%`;
      };
      img.addEventListener('click', () => zoom(step === 0 ? 2 : 0));
      // A link that has run out (they last ten minutes) or a weak connection: offer to fetch it again.
      img.addEventListener('error', () => replace(box, h('div', { class: 'slip-pdf stack' }, h('p', { text: 'The slip picture did not load.' }), actionButton('Try again', load))));
      replace(box, frame, h('div', { class: 'slip-tools' },
        h('button', { type: 'button', class: 'icon-btn outlined', 'aria-label': 'Zoom out', onclick: () => zoom(step - 1) }, icon('zoomOut')),
        label,
        h('button', { type: 'button', class: 'icon-btn outlined', 'aria-label': 'Zoom in', onclick: () => zoom(step + 1) }, icon('zoomIn')),
        h('a', { class: 'btn btn-quiet', href: file.url, target: '_blank', rel: 'noopener noreferrer' }, 'Open full size', icon('external', { size: 16 }))));
    } catch (err) {
      replace(box, h('div', { class: 'slip-pdf stack' }, h('p', { text: err.message }), actionButton('Try again', load)));
    }
  };
  load();
  return box;
}

// ── Things to check ──────────────────────────────────────────────────────────

function reviewBox(entry, { dialog, changed, remove }) {
  const resolve = async (action, text) => {
    await api(`/receipts/${entry.id}/resolve`, { method: 'POST', body: { action } });
    dialog.close();
    toast(text);
    changed();
  };
  const other = entry.duplicateOf;
  const reasons = entry.reviewReasons.filter(r => r !== 'duplicate' || !other);
  const parts = [];
  if (reasons.length) {
    parts.push(notice('warn',
      h('strong', { text: 'Please check this one' }),
      h('ul', { class: 'bullets' }, reasons.map(r => h('li', { text: REASONS[r] || 'Something on the slip was unclear.' }))),
      h('p', { class: 'small', text: 'Correct what is wrong and save, or confirm it as it is.' }),
      !entry.reviewReasons.includes('unread') && h('div', { class: 'row' }, actionButton('It is right as it is', () => resolve('ok', 'Marked as checked.')))));
  }
  if (other) {
    const cell = (a, b, format = v => v) => [h('td', { class: a === b ? '' : 'differs', text: format(a) ?? '–' }), h('td', { class: a === b ? '' : 'differs', text: format(b) ?? '–' })];
    const line = (label, cells) => h('tr', null, h('th', { scope: 'row', text: label }), cells);
    parts.push(h('div', { class: 'notice notice-warn dup' }, icon('alert', { size: 18 }), h('div', { class: 'grow stack-sm' },
      h('strong', { text: 'Is this the same purchase twice?' }),
      h('div', { class: 'table-wrap' }, h('table', { class: 'table dup-table' },
        h('thead', null, h('tr', null, h('td'), h('th', { scope: 'col', text: 'This one' }), h('th', { scope: 'col', text: 'Logged earlier' }))),
        h('tbody', null,
          line('Shop', cell(entry.merchant, other.merchant)),
          line('Amount', cell(entry.slipTotal ?? entry.total, other.slipTotal ?? other.total, v => money(v, entry.currency))),
          line('Date', cell(entry.date, other.date, v => formatDay(v, { today: app.today, weekday: true }))),
          line('Category', cell(entry.category, other.category, v => category(v).label)),
          line('Paid by', cell(entry.paymentMethod || 'Not set', other.paymentMethod || 'Not set')),
          line('Logged from', cell(SOURCES[entry.source] || entry.source, SOURCES[other.source] || other.source)),
          line('Logged by', cell(memberName(entry.userId), memberName(other.userId))),
          line('Slip', cell(entry.hasFile ? 'Yes' : 'No', other.hasFile ? 'Yes' : 'No'))))),
      h('div', { class: 'row' },
        actionButton('Keep both', () => resolve('keep', 'Kept both.')),
        h('a', { class: 'btn', href: entryLink(other.id), dataset: { entry: other.id }, text: 'Open the earlier one' }),
        h('button', {
          type: 'button', class: 'btn btn-danger-quiet', text: 'Delete this one…', onclick: () => remove({
            title: `Delete this ${entry.merchant}, ${money(entry.total, entry.currency)}?`,
            text: `This entry${entry.hasFile ? ' and its slip' : ''} will be deleted. The one logged earlier stays.`,
            confirm: 'Delete this one',
          }, `/receipts/${entry.id}/resolve`, { method: 'POST', body: { action: 'delete' } }, 'Deleted the duplicate.'),
        })))));
  }
  return h('div', { class: 'stack' }, parts);
}

// ── Edit ─────────────────────────────────────────────────────────────────────

function editForm(entry, { dialog, changed }) {
  let type = entry.type;
  const catOptions = () => { const list = categoriesOf(type).map(c => [c.key, `${c.emoji} ${c.label}`]); return list.some(([k]) => k === entry.category) || type !== entry.type ? list : [[entry.category, category(entry.category).label], ...list]; };
  const amountOk = v => (parseAmount(v) === null ? 'Use numbers only, for example 1299.50.' : null);
  const f = {
    type: field({ label: 'Kind', type: 'select', value: entry.type, options: [['expense', 'Money out (expense)'], ['income', 'Money in (income)']] }),
    date: field({ label: 'Date', type: 'date', value: entry.date, required: 'Choose the day it happened.' }),
    total: field({ label: 'Amount', type: 'money', value: entry.total ? String(entry.total) : '', required: 'Enter the amount, for example 45.50.', validate: v => amountOk(v) || (parseAmount(v) === 0 ? 'The amount cannot be zero.' : null), hint: 'A refund has a minus in front.' }),
    currency: field({ label: 'Currency', type: 'select', value: entry.currency, options: currencyOptions(entry.currency) }),
    merchant: field({ label: 'Shop or description', value: entry.merchant, required: 'Say where the money went.', attrs: { maxlength: 120, autocomplete: 'off' }, class: 'wide' }),
    category: field({ label: 'Category', type: 'select', value: entry.category, options: catOptions() }),
    paymentMethod: field({ label: 'Paid by', type: 'select', value: entry.paymentMethod || '', options: [['', 'Not set'], ...new Set([...app.paymentMethods, entry.paymentMethod].filter(Boolean))].map(o => (Array.isArray(o) ? o : [o, o])) }),
    account: app.accounts.length > 0 && field({ label: 'Account', type: 'select', value: entry.accountId || '', options: [...app.accounts.map(a => [a.id, a.name]), ['', 'No account']], hint: 'It follows how you paid, unless you choose one here.' }),
    tags: field({ label: 'Tags', optional: true, value: entry.tags.join(' '), hint: 'Separate with spaces. Up to 10.', attrs: { autocapitalize: 'off' }, class: 'wide' }),
    note: field({ label: 'Note', type: 'textarea', optional: true, value: entry.note || '', attrs: { maxlength: 500, rows: 2 }, class: 'wide' }),
    subtotal: field({ label: 'Subtotal', type: 'money', optional: true, value: entry.subtotal ?? '', validate: amountOk }),
    tax: field({ label: 'VAT', type: 'money', optional: true, value: entry.tax ?? '', validate: amountOk }),
    tip: field({ label: 'Tip', type: 'money', optional: true, value: entry.tip ?? '', validate: amountOk }),
    vatNumber: field({ label: 'Shop’s VAT number', optional: true, value: entry.vatNumber || '', attrs: { maxlength: 20, inputmode: 'numeric' } }),
    invoiceNumber: field({ label: 'Invoice number', optional: true, value: entry.invoiceNumber || '', attrs: { maxlength: 60 } }),
    taxCategory: field({ label: 'Keep for tax as', type: 'select', value: entry.taxCategory || '', options: [['', 'Not for tax'], ...app.taxCategories.map(t => [t.key, t.label])] }),
    warrantyUntil: field({ label: 'Warranty until', type: 'date', optional: true, value: entry.warrantyUntil || '' }),
    returnBy: field({ label: 'Return by', type: 'date', optional: true, value: entry.returnBy || '', hint: 'You get a reminder before these dates if reminders are on.' }),
  };
  const business = checkbox({ label: 'Business expense', checked: entry.isBusiness });
  const isPrivate = app.household && checkbox({ label: 'Keep it private', hint: `${app.household.name} cannot see it.`, checked: !entry.isShared });
  const learn = checkbox({ label: `Use this category for ${entry.merchant} from now on`, hint: 'New entries from this shop are filed the same way. Earlier ones stay as they are.', checked: true });
  learn.hidden = true;
  const foreign = h('p', { class: 'small muted wide' });
  const showForeign = () => {
    const code = f.currency.value;
    foreign.hidden = code === app.currency;
    foreign.textContent = code === entry.currency && entry.fxRate
      ? `About ${money(entry.homeTotal)} at the rate of the day (1 ${code} = ${money(entry.fxRate)}).`
      : `It is converted to ${app.currency} at the rate of the day when you save.`;
  };
  showForeign();
  f.currency.input.addEventListener('change', showForeign);
  f.type.input.addEventListener('change', () => {
    type = f.type.value;
    replace(f.category.input, catOptions().map(([value, text]) => h('option', { value, text })));
    business.hidden = type === 'income';
  });
  f.category.input.addEventListener('change', () => {
    learn.hidden = type !== 'expense' || f.category.value === entry.category;
    if (!learn.hidden) learn.scrollIntoView({ block: 'nearest' }); // on a phone it would sit behind the buttons
  });
  business.hidden = type === 'income';

  const items = itemsEditor(entry, () => parseAmount(f.total.value));
  const section = (title, open, ...content) => h('details', { class: 'fold', open }, h('summary', null, h('span', { text: title })), h('div', { class: 'fold-body' }, content));
  const alertBox = h('div', { role: 'alert' });
  const formId = uid('entry');
  const button = h('button', { type: 'submit', class: 'btn btn-primary', form: formId, text: 'Save changes' });
  const el = h('form', { id: formId, class: 'stack' },
    h('div', { class: 'form-grid' }, f.merchant, f.total, f.currency, foreign, f.date, f.paymentMethod, f.type, f.category, h('div', { class: 'wide' }, learn), f.account, f.tags, f.note),
    section(`Items${entry.items?.length ? ` (${entry.items.length})` : ''}`, entry.reviewReasons.some(r => r === 'items-total' || r === 'items'), items.el),
    section('Tax and business', entry.isBusiness || Boolean(entry.taxCategory), h('div', { class: 'form-grid' }, h('div', { class: 'wide' }, business), f.taxCategory, f.vatNumber, f.invoiceNumber, f.subtotal, f.tax, f.tip),
      entry.isBusiness && Math.abs(entry.homeTotal) > 5000 && !entry.vatNumber && h('p', { class: 'small muted', text: 'SARS asks for a full tax invoice above R 5,000: it shows the shop’s VAT number and your details.' })),
    section('Warranty and returns', Boolean(entry.warrantyUntil || entry.returnBy), h('div', { class: 'form-grid' }, f.warrantyUntil, f.returnBy)),
    isPrivate && section('Who can see it', !entry.isShared, isPrivate),
    alertBox);

  const start = formSnapshot(el);
  let saved = false;
  const num = v => (v === '' ? null : parseAmount(v));
  const patch = () => {
    const out = {};
    const set = (key, now, was) => { if (now !== was) out[key] = now; };
    set('merchant', f.merchant.value, entry.merchant);
    set('type', f.type.value, entry.type);
    set('total', parseAmount(f.total.value), entry.total);
    set('currency', f.currency.value, entry.currency);
    set('date', f.date.value, entry.date);
    set('category', f.category.value, entry.category);
    if (out.merchant && entry.category !== 'other') out.category = f.category.value; // the one they see stays, also with another shop
    set('paymentMethod', f.paymentMethod.value || null, entry.paymentMethod);
    if (f.account) set('accountId', f.account.value || null, entry.accountId || null);
    set('note', f.note.value || null, entry.note);
    if (f.tags.value.split(/[\s,]+/).filter(Boolean).join(' ') !== entry.tags.join(' ')) out.tags = f.tags.value.split(/[\s,]+/).filter(Boolean);
    for (const key of ['subtotal', 'tax', 'tip']) set(key, num(f[key].value), entry[key]);
    for (const key of ['vatNumber', 'invoiceNumber', 'warrantyUntil', 'returnBy']) set(key, f[key].value || null, entry[key]);
    if (type === 'expense') set('isBusiness', business.checked, entry.isBusiness);
    set('taxCategory', f.taxCategory.value || null, entry.taxCategory);
    if (isPrivate) set('isPrivate', isPrivate.checked, !entry.isShared);
    if (items.changed()) out.items = items.value();
    if (out.category) out.learn = learn.checked;
    return out;
  };
  wireForm(el, {
    fields: Object.values(f).filter(Boolean), button, alertBox,
    submit: async () => {
      const body = patch();
      if (!Object.keys(body).length) { dialog.close(); return; }
      const result = await api(`/receipts/${entry.id}`, { method: 'PATCH', body });
      saved = true;
      dialog.close();
      const { learned, shares } = result;
      toast(['Saved.', learned && `${learned.merchant} goes under ${category(learned.category).label} from now on.`, billText(result.bill), shares && owedText(shares, ' now')].filter(Boolean).join(' '),
        learned ? { action: 'Undo the rule', onAction: () => forget(learned) } : {});
      for (const text of result.alerts || []) setTimeout(() => toast(text.replace(/^\S+\s/, ''), { kind: 'error', seconds: 9 }), 600);
      changed();
    },
  });
  return { el, button, isDirty: () => !saved && (formSnapshot(el) !== start || items.changed()) };
}

/** Take back the rule a save just made: the shop goes back to the category it had, or to none. */
async function forget(rule) {
  try {
    if (rule.previous) await api('/rules', { method: 'POST', body: { merchant: rule.merchant, category: rule.previous } });
    else await api(`/rules/${rule.id}`, { method: 'DELETE' });
    toast(rule.previous ? `${rule.merchant} goes under ${category(rule.previous).label} again. This entry keeps its new category.` : `No rule for ${rule.merchant}. This entry keeps its new category.`);
  } catch (err) { toastError(err); }
}

/** Lines of the slip. Each row can be changed or removed; the sum is compared with the total. */
function itemsEditor(entry, totalNow) {
  const numbers = list => JSON.stringify(list.map(i => [i.name, i.quantity, i.unitPrice, i.total]));
  const original = numbers(entry.items || []);
  const rows = h('div', { class: 'items' });
  const sumLine = h('p', { class: 'small', role: 'status' });
  const read = () => [...rows.children].map(row => {
    const [name, quantity, unitPrice] = [...row.querySelectorAll('input')].map(i => i.value.trim());
    const q = Number(quantity.replace(',', '.')) || 1; // 1.250 is weight here, not a thousand
    const price = parseAmount(unitPrice) || 0;
    return { name: name || 'Item', quantity: q, unitPrice: price, total: Math.round(q * price * 100) / 100, category: row.dataset.category || null };
  });
  const update = () => {
    const list = read();
    [...rows.children].forEach((row, i) => { row.querySelector('.item-total').textContent = money(list[i].total, entry.currency); });
    const sum = Math.round(list.reduce((n, i) => n + i.total, 0) * 100) / 100;
    const total = totalNow();
    const off = list.length && total !== null && Math.abs(sum - total) > 0.05;
    sumLine.className = off ? 'small is-warn' : 'small muted';
    replace(sumLine, off && icon('alert', { size: 14 }), list.length ? `Items add up to ${money(sum, entry.currency)}${off ? `, the total is ${money(total, entry.currency)}. VAT, a tip or a discount can explain the gap.` : '.'}` : 'No items on this entry.');
  };
  const addRow = (item, focus) => {
    const n = rows.children.length + 1;
    const input = (label, value, cls, extra = {}) => h('input', { class: `input ${cls}`, value, 'aria-label': `Item ${n}: ${label}`, oninput: update, ...extra });
    const row = h('div', { class: 'item-row', dataset: { category: item.category || '' } },
      input('name', item.name, 'item-name', { maxlength: 200 }),
      input('quantity', String(item.quantity), 'num item-qty', { inputmode: 'decimal' }),
      input('price each', item.unitPrice ? String(item.unitPrice) : '', 'num item-price', { inputmode: 'decimal', placeholder: '0.00' }),
      h('span', { class: 'num item-total' }),
      h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Remove item ${n}: ${item.name}`, onclick: () => { row.remove(); update(); } }, icon('close', { size: 16 })));
    rows.append(row);
    if (focus) row.querySelector('input').focus();
  };
  for (const item of entry.items || []) addRow(item);
  update();
  const el = h('div', { class: 'stack-sm' },
    (entry.items?.length || 0) > 0 && h('div', { class: 'item-row item-head small muted', 'aria-hidden': 'true' }, h('span', { text: 'Item' }), h('span', { text: 'Qty' }), h('span', { text: 'Each' }), h('span', { text: 'Total' }), h('span')),
    rows, sumLine,
    h('div', null, h('button', { type: 'button', class: 'btn btn-quiet', onclick: () => { addRow({ name: '', quantity: 1, unitPrice: 0 }, true); update(); } }, icon('plus', { size: 16 }), 'Add an item')));
  return { el, value: read, changed: () => numbers(read()) !== original };
}

// ── Divide over categories ───────────────────────────────────────────────────

/** Move a part of the slip to another category, by ticking its lines or typing an amount. */
function partsBox(entry, { open, isBlocked, onDivided, onJoined }) {
  if (!entry.total) return null;
  const whole = Math.abs(entry.total);
  const cash = n => money(n, entry.currency);
  const label = key => category(key).label;
  const alertBox = h('div', { role: 'alert' });
  const send = async parts => {
    const blocked = isBlocked();
    if (blocked) throw new Error(blocked);
    const result = await api(`/receipts/${entry.id}/parts`, { method: 'POST', body: { parts } });
    await onDivided();
    toast(`${result.parts.map(p => `${cash(Math.abs(p.total))} moved to ${label(p.category)}`).join(', ')}. ${cash(Math.abs(result.entry.total))} stays under ${label(entry.category)}.`);
    for (const text of result.alerts || []) setTimeout(() => toast(text.replace(/^\S+\s/, ''), { kind: 'error', seconds: 9 }), 600);
  };
  const attempt = (button, work) => busy(button, async () => {
    replace(alertBox);
    try { await work(); } catch (err) { replace(alertBox, formAlert(err.message)); }
  });
  const button = (text, work, cls = 'btn') => { const b = h('button', { type: 'button', class: cls, text }); b.addEventListener('click', () => attempt(b, work)); return b; };

  const now = entry.parts && [
    h('ul', { class: 'list' }, entry.parts.map(part => {
      const isThis = part.id === entry.id;
      const cat = category(part.category);
      const content = [h('span', { class: 'emoji', 'aria-hidden': 'true', text: cat.emoji }),
        h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: cat.label }), (isThis || part.isBusiness) && h('span', { class: 'list-sub', text: [isThis && 'This one', part.isBusiness && 'For work'].filter(Boolean).join(' · ') })),
        h('span', { class: 'num', text: cash(part.total) }), !isThis && icon('right', { size: 18 })];
      return h('li', null, isThis ? h('div', { class: 'list-row' }, content) : h('button', {
        type: 'button', class: 'list-row',
        onclick: () => { const blocked = isBlocked(); if (blocked) replace(alertBox, formAlert(blocked)); else navigate(entryLink(part.id), { replace: true, state: history.state }); },
      }, content));
    })),
    h('div', { class: 'row' }, button('Make it one entry again', async () => {
      const blocked = isBlocked();
      if (blocked) throw new Error(blocked);
      const { entry: joined } = await api(`/receipts/${entry.id}/parts`, { method: 'DELETE' });
      await onJoined(joined);
      toast(`${joined.merchant} is one entry of ${cash(joined.total)} again.`);
    })),
  ];

  const hint = (entry.suggestedParts || []).length > 0 && notice('info',
    h('span', { text: `${entry.suggestedParts.map(p => `${p.names.slice(0, 3).join(', ')}${p.names.length > 3 ? ` and ${p.names.length - 3} more` : ''} (${cash(p.amount)}) looks like ${label(p.category)}`).join('. ')}.` }),
    h('div', { class: 'row' }, button(entry.suggestedParts.length > 1 ? 'Move these' : `Move ${cash(entry.suggestedParts[0].amount)}`, () => send(entry.suggestedParts.map(({ category: key, amount, items }) => ({ category: key, amount, items }))))));

  const items = (entry.items || []).filter(i => i.total);
  const boxes = items.map(item => {
    const box = checkbox({ label: item.name });
    box.append(h('span', { class: 'num check-end', text: cash(item.total) }));
    box.input.addEventListener('change', () => {
      const sum = Math.round(items.reduce((n, i, at) => n + (boxes[at].checked ? i.total : 0), 0) * 100) / 100;
      amount.input.value = sum ? String(Math.abs(sum)) : '';
      amount.setError(null);
      showRest();
    });
    return box;
  });
  const isExpense = entry.type === 'expense';
  const amount = field({
    label: 'Amount', type: 'money', required: items.length ? 'Tick what belongs somewhere else, or type an amount.' : 'Enter how much belongs somewhere else.', class: 'half',
    validate: v => (!(parseAmount(v) > 0) ? 'Use numbers only, for example 199.50.' : parseAmount(v) >= whole ? `Enter less than ${cash(whole)}. To move everything, change the category above.` : null),
  });
  const cat = field({
    label: 'Belongs to', type: 'select', class: 'half', options: [['', 'Choose a category'], ...categoriesOf(entry.type).filter(c => c.key !== entry.category).map(c => [c.key, `${c.emoji} ${c.label}`])],
  });
  const business = isExpense && checkbox({ label: entry.isBusiness ? 'This part is for work' : 'This part was for work', checked: entry.isBusiness });
  const rest = h('p', { class: 'small muted', role: 'status' });
  const showRest = () => {
    const value = parseAmount(amount.value);
    rest.textContent = `${cash(value > 0 && value < whole ? Math.round((whole - value) * 100) / 100 : whole)} stays under ${label(entry.category)}.`;
  };
  showRest();
  amount.input.addEventListener('input', showRest);
  const move = button('Move this part', () => {
    const changesWork = business && business.checked !== entry.isBusiness;
    const isComplete = [amount.check(), Boolean(cat.value) || changesWork];
    if (!isComplete[1]) cat.setError(isExpense ? 'Choose a category, or say whether it was for work.' : 'Choose a category.');
    if (isComplete.includes(false)) { (isComplete[0] ? cat : amount).input.focus(); return undefined; }
    return send([{
      amount: parseAmount(amount.value), items: items.filter((_, i) => boxes[i].checked).map(i => i.id),
      ...(cat.value && { category: cat.value }), ...(business && { isBusiness: business.checked }),
    }]);
  });

  return h('details', { class: 'fold', open: open || Boolean(entry.parts) || Boolean(hint) },
    h('summary', null, h('span', { text: entry.parts ? `Divided over categories (${entry.parts.length})` : 'Divide over categories' })),
    h('div', { class: 'fold-body stack' }, now, hint,
      h('p', { class: 'small muted', text: entry.parts ? 'Move another part of this one:' : 'Is there something on this slip that belongs elsewhere, such as a gift between the groceries? Move that part. The slip stays with both.' }),
      items.length > 0 && h('fieldset', { class: 'pick' }, h('legend', { class: 'field-label', text: 'What belongs somewhere else?' }), boxes),
      h('div', { class: 'form-grid' }, amount, cat), business, rest, alertBox, h('div', { class: 'row' }, move)));
}

// ── Split with people ────────────────────────────────────────────────────────

/**
 * Money that comes back: friends who owe a share, or someone who pays it back (an employer,
 * a client, the medical aid). What comes back is not counted as the person's own spending.
 */
function splitBox(first, changed) {
  if (first.type !== 'expense') return null;
  let entry = first;
  const cash = n => money(n);
  const count = h('span');
  const state = h('div', { class: 'stack-sm' });
  const alertBox = h('div', { role: 'alert' });
  const replaces = h('p', { class: 'small muted' });

  const attempt = (button, work) => busy(button, async () => {
    replace(alertBox);
    try { await work(); } catch (err) { replace(alertBox, formAlert(err.message)); }
  });
  const fresh = async next => {
    entry = next || await api(`/receipts/${encodeURIComponent(entry.id)}`);
    draw();
    changed();
  };

  const own = () => {
    const rest = Math.round((entry.homeTotal - entry.getBack) * 100) / 100;
    return rest > 0 ? `${cash(entry.getBack)} comes back, so ${cash(rest)} of this counts as your own spending.` : 'All of it comes back, so none of this counts as your own spending.';
  };
  const draw = () => {
    const debts = entry.debts || [];
    count.textContent = `Shared or paid back${debts.length ? ` (${debts.length})` : ''}`;
    replace(state,
      debts.length > 0 && h('ul', { class: 'list' }, debts.map(d => {
        const undo = d.isClaim && !d.settled && h('button', { type: 'button', class: 'btn btn-quiet', text: 'Take back', 'aria-label': `Take back: ${d.person} no longer pays ${cash(d.amount)} back` });
        if (undo) undo.addEventListener('click', () => attempt(undo, async () => { await fresh((await api(`/receipts/${entry.id}/claim`, { method: 'DELETE' })).entry); toast(`${d.person} no longer pays this back. It counts as yours again.`); }));
        return h('li', { class: 'list-row' },
          h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: d.person }),
            h('span', { class: 'list-sub', text: d.isClaim ? (d.settled ? 'Paid it back' : 'Pays it back') : (d.settled ? 'Paid their share' : 'Owes you a share') })),
          h('span', { class: 'num', text: cash(d.amount) }), undo);
      })),
      entry.getBack > 0 && h('p', { class: 'small muted', text: own() }));
    const open = debts.find(d => d.isClaim && !d.settled);
    replaces.hidden = !open;
    replaces.textContent = open ? `This replaces ${open.person}, who pays back ${cash(open.amount)} now.` : '';
  };
  draw();

  const who = suggestNames(field({ label: 'Who pays it back', required: 'Type who pays it back, for example your employer.', hint: 'An employer, a client, the medical aid.', attrs: { maxlength: 40, autocomplete: 'off' } }));
  const howMuch = field({
    label: entry.currency === app.currency ? 'How much' : `How much, in ${app.currency}`, type: 'money', optional: true, hint: 'Leave empty if they pay all of it.',
    validate: v => (!(parseAmount(v) > 0) ? 'Use numbers only, for example 480.' : null),
  });
  const claim = h('button', { type: 'button', class: 'btn', text: 'They pay it back' });
  claim.addEventListener('click', () => {
    if (![who.check(), howMuch.check()].every(Boolean)) { (who.input.getAttribute('aria-invalid') ? who : howMuch).input.focus(); return; }
    attempt(claim, async () => {
      const body = { person: who.value, ...(howMuch.value && { amount: parseAmount(howMuch.value) }) };
      await fresh((await api(`/receipts/${entry.id}/claim`, { method: 'POST', body })).entry);
      toast(`${body.person} pays back ${cash(entry.debts.find(d => d.isClaim && !d.settled)?.amount ?? entry.getBack)}. That part no longer counts as your spending.`);
      who.input.value = howMuch.input.value = '';
    });
  });

  const people = field({ label: 'Split with', hint: 'Names, separated by commas. Each owes you an equal share.', attrs: { autocomplete: 'off', placeholder: 'Lerato, James' }, required: 'Type at least one name.' });
  const split = h('button', { type: 'button', class: 'btn', text: 'Split it' });
  split.addEventListener('click', () => {
    if (!people.check()) { people.input.focus(); return; }
    attempt(split, async () => {
      const result = await api(`/receipts/${entry.id}/split`, { method: 'POST', body: { people: people.value.split(',').map(t => t.trim()).filter(Boolean) } });
      await fresh();
      people.input.value = '';
      toast(owedText(result.shares));
    });
  });
  for (const [input, button] of [[who.input, claim], [howMuch.input, claim], [people.input, split]]) {
    input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); button.click(); } });
  }

  const forms = {
    claim: h('div', { class: 'stack' }, h('div', { class: 'form-grid' }, who, howMuch), replaces, h('div', { class: 'row' }, claim)),
    split: h('div', { class: 'stack' }, people, h('div', { class: 'row' }, split),
      h('p', { class: 'small muted', text: 'Splitting again replaces the shares that are not paid back yet.' })),
  };
  const pick = value => { forms.claim.hidden = value !== 'claim'; forms.split.hidden = value !== 'split'; replace(alertBox); };
  const kind = segmented({ label: 'What happens with this expense', value: 'claim', options: [['claim', 'Someone pays it back'], ['split', 'Split it']], onChange: pick });
  pick('claim');

  return h('details', { class: 'fold', open: (entry.debts || []).length > 0 },
    h('summary', null, count),
    h('div', { class: 'fold-body stack' }, state, kind, forms.claim, forms.split, alertBox,
      h('p', null, h('a', { href: '/plan?tab=owed', text: 'See who owes whom' }))));
}

// ── Someone else’s entry ─────────────────────────────────────────────────────

function readOnly(entry) {
  const row = (label, value) => value !== null && value !== undefined && value !== '' && [h('dt', { class: 'muted', text: label }), h('dd', { text: value })];
  const cat = category(entry.category);
  return h('div', { class: 'stack' },
    h('dl', { class: 'facts' },
      row('Amount', `${money(entry.total, entry.currency)}${entry.currency !== app.currency && entry.fxRate ? ` (about ${money(entry.homeTotal)})` : ''}`),
      row('Date', formatDay(entry.date, { weekday: true })),
      row('Category', `${cat.emoji} ${cat.label}`),
      row('Paid by', entry.paymentMethod),
      row('Tags', entry.tags.map(t => `#${t}`).join(' ')),
      row('Note', entry.note),
      row('VAT', entry.tax !== null ? money(entry.tax, entry.currency) : null),
      row('Business', entry.isBusiness ? 'Yes' : null),
      row('Warranty until', entry.warrantyUntil && formatDay(entry.warrantyUntil)),
      row('Return by', entry.returnBy && formatDay(entry.returnBy))),
    entry.items?.length > 0 && h('div', { class: 'stack-sm' }, h('h3', { class: 'card-title', text: plural(entry.items.length, 'item') }),
      h('ul', { class: 'list' }, entry.items.map(i => h('li', { class: 'list-row' },
        h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: i.name }), i.quantity !== 1 && h('span', { class: 'list-sub num', text: `${i.quantity} × ${money(i.unitPrice, entry.currency)}` })),
        h('span', { class: 'num', text: money(i.total, entry.currency) }))))));
}
