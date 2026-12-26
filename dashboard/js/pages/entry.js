// One entry: its slip beside the fields, with everything the slip reader may have got wrong open to correction.

import { h, icon, replace, uid } from '../dom.js';
import { api } from '../api.js';
import { app, category, categoriesOf, memberName } from '../store.js';
import { billText, money, parseAmount, plural } from '../format.js';
import { formatDay } from '../dates.js';
import { actionButton, busy, checkbox, confirmDialog, field, formAlert, formSnapshot, notice, openDialog, toast, wireForm } from '../ui.js';
import { currencyOptions } from '../format.js';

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
  const entry = await api(`/receipts/${encodeURIComponent(id)}`);
  const editable = entry.isMine;
  const body = h('div', { class: entry.hasFile ? 'entry has-slip' : 'entry' });
  const foot = [];
  let dirty = () => false;

  const dialog = openDialog({ title: entry.merchant, size: 'wide', body, onClose, isDirty: () => dirty() });
  const changed = () => { onChange(); };

  if (entry.hasFile) body.append(slipViewer(entry));
  const side = h('div', { class: 'stack' });
  body.append(side);

  if (editable && entry.needsReview) side.append(reviewBox(entry, { dialog, changed }));
  if (editable) {
    const form = editForm(entry, { dialog, changed });
    side.append(form.el, splitBox(entry));
    dirty = form.isDirty;
    foot.push(
      h('button', {
        type: 'button', class: 'btn btn-danger-quiet', onclick: () => confirmDialog({
          title: `Delete ${entry.merchant}, ${money(entry.total, entry.currency)}?`,
          text: `The entry from ${formatDay(entry.date)} will be removed for good${entry.hasFile ? ', together with its slip' : ''}. This cannot be undone.`,
          confirm: 'Delete entry',
          work: () => api(`/receipts/${entry.id}`, { method: 'DELETE' }),
        }).then(ok => { if (ok) { dirty = () => false; dialog.close(); toast(`Deleted ${entry.merchant}.`); changed(); } }),
      }, icon('trash', { size: 18 }), 'Delete…'),
      h('span', { class: 'grow' }),
      h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: () => { dirty = () => false; dialog.close(); } }),
      form.button);
  } else {
    side.append(notice('info', h('span', { text: `Logged by ${memberName(entry.userId)}. Only they can change it.` })), readOnly(entry));
    foot.push(h('button', { type: 'button', class: 'btn', text: 'Close', onclick: () => dialog.close() }));
  }
  side.append(h('p', { class: 'small muted', text: `Logged from ${SOURCES[entry.source] || entry.source} on ${formatDay(entry.createdAt.slice(0, 10))}.` }));
  replace(dialog.foot, foot);
  dialog.foot.hidden = false;
  return dialog;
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

function reviewBox(entry, { dialog, changed }) {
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
          line('Amount', cell(entry.total, other.total, v => money(v, entry.currency))),
          line('Date', cell(entry.date, other.date, v => formatDay(v, { today: app.today, weekday: true }))),
          line('Category', cell(entry.category, other.category, v => category(v).label)),
          line('Paid by', cell(entry.paymentMethod || 'Not set', other.paymentMethod || 'Not set')),
          line('Logged from', cell(SOURCES[entry.source] || entry.source, SOURCES[other.source] || other.source)),
          line('Logged by', cell(memberName(entry.userId), memberName(other.userId))),
          line('Slip', cell(entry.hasFile ? 'Yes' : 'No', other.hasFile ? 'Yes' : 'No'))))),
      h('div', { class: 'row' },
        actionButton('Keep both', () => resolve('keep', 'Kept both.')),
        h('button', {
          type: 'button', class: 'btn btn-danger-quiet', text: 'Delete this one…', onclick: () => confirmDialog({
            title: `Delete this ${entry.merchant}, ${money(entry.total, entry.currency)}?`,
            text: `This entry${entry.hasFile ? ' and its slip' : ''} will be removed for good. The one logged earlier stays.`,
            confirm: 'Delete this one',
            work: () => api(`/receipts/${entry.id}/resolve`, { method: 'POST', body: { action: 'delete' } }),
          }).then(ok => { if (ok) { dialog.close(); toast('Deleted the duplicate.'); changed(); } }),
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
  const learn = checkbox({ label: `Use this category for ${entry.merchant} from now on`, checked: true });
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
  f.category.input.addEventListener('change', () => { learn.hidden = type !== 'expense' || f.category.value === entry.category; });
  business.hidden = type === 'income';

  const items = itemsEditor(entry, () => parseAmount(f.total.value));
  const section = (title, open, ...content) => h('details', { class: 'fold', open }, h('summary', null, h('span', { text: title })), h('div', { class: 'fold-body' }, content));
  const alertBox = h('div', { role: 'alert' });
  const formId = uid('entry');
  const button = h('button', { type: 'submit', class: 'btn btn-primary', form: formId, text: 'Save changes' });
  const el = h('form', { id: formId, class: 'stack' },
    h('div', { class: 'form-grid' }, f.merchant, f.total, f.currency, foreign, f.date, f.type, f.category, f.paymentMethod, h('div', { class: 'wide' }, learn), f.tags, f.note),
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
    set('paymentMethod', f.paymentMethod.value || null, entry.paymentMethod);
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
    fields: Object.values(f), button, alertBox,
    submit: async () => {
      const body = patch();
      if (!Object.keys(body).length) { dialog.close(); return; }
      const result = await api(`/receipts/${entry.id}`, { method: 'PATCH', body });
      saved = true;
      dialog.close();
      const { learned, shares } = result;
      toast(['Saved.', learned && `${learned.merchant} goes under ${category(learned.category).label} from now on.`, billText(result.bill), shares && `${owes(shares.names)} you ${money(shares.share)} now.`].filter(Boolean).join(' '));
      for (const text of result.alerts || []) setTimeout(() => toast(text.replace(/^\S+\s/, ''), { kind: 'error', seconds: 9 }), 600);
      changed();
    },
  });
  return { el, button, isDirty: () => !saved && (formSnapshot(el) !== start || items.changed()) };
}

/** Lines of the slip. Each row can be changed or removed; the sum is compared with the total. */
function itemsEditor(entry, totalNow) {
  const original = JSON.stringify(entry.items || []);
  const rows = h('div', { class: 'items' });
  const sumLine = h('p', { class: 'small', role: 'status' });
  const read = () => [...rows.children].map(row => {
    const [name, quantity, unitPrice] = [...row.querySelectorAll('input')].map(i => i.value.trim());
    const q = Number(quantity.replace(',', '.')) || 1; // 1.250 is weight here, not a thousand
    const price = parseAmount(unitPrice) || 0;
    return { name: name || 'Item', quantity: q, unitPrice: price, total: Math.round(q * price * 100) / 100 };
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
    const row = h('div', { class: 'item-row' },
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
  return { el, value: read, changed: () => JSON.stringify(read().map(i => ({ name: i.name, quantity: i.quantity, unitPrice: i.unitPrice, total: i.total }))) !== original };
}

// ── Split with people ────────────────────────────────────────────────────────

const owes = names => `${names.join(' and ')} ${names.length === 1 ? 'owes' : 'each owe'}`;

function splitBox(entry) {
  if (entry.type !== 'expense') return null;
  const listBox = h('div');
  const showDebts = debts => replace(listBox, debts.length > 0 && h('ul', { class: 'list' }, debts.map(d => h('li', { class: 'list-row' },
    h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: d.person }), h('span', { class: 'list-sub', text: d.settled ? 'Paid back' : 'Still owes you' })),
    h('span', { class: 'num', text: money(d.amount) })))));
  showDebts(entry.debts || []);
  const people = field({ label: 'Split with', hint: 'Names, separated by commas. Each owes you an equal share.', attrs: { autocomplete: 'off', placeholder: 'Lerato, James' }, required: 'Type at least one name.' });
  const alertBox = h('div', { role: 'alert' });
  const button = h('button', { type: 'button', class: 'btn', text: 'Split it' });
  button.addEventListener('click', () => {
    replace(alertBox);
    if (!people.check()) { people.input.focus(); return; }
    busy(button, async () => {
      try {
        const names = people.value.split(',').map(s => s.trim()).filter(Boolean);
        const result = await api(`/receipts/${entry.id}/split`, { method: 'POST', body: { people: names } });
        showDebts(result.names.map(person => ({ person, amount: result.share, settled: false })));
        people.input.value = '';
        toast(`${owes(result.names)} you ${money(result.share)}.`);
      } catch (err) {
        replace(alertBox, formAlert(err.message));
      }
    });
  });
  people.input.addEventListener('keydown', event => { if (event.key === 'Enter') { event.preventDefault(); button.click(); } });
  return h('details', { class: 'fold', open: (entry.debts || []).length > 0 },
    h('summary', null, h('span', { text: `Split with people${entry.debts?.length ? ` (${entry.debts.length})` : ''}` })),
    h('div', { class: 'fold-body stack' }, listBox, people, alertBox, h('div', { class: 'row' }, button, h('a', { href: '/plan?tab=owed', text: 'See who owes whom' })),
      (entry.debts || []).length > 0 && h('p', { class: 'small muted', text: 'Splitting again replaces the shares that are not paid back yet.' })));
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
