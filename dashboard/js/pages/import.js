// Import a bank statement: read the file, let the person choose and correct rows, then save them
// as one batch that can be undone as a whole.

import { h, icon, replace } from '../dom.js';
import { api } from '../api.js';
import { app, categoriesOf } from '../store.js';
import { money, plural } from '../format.js';
import { formatDay } from '../dates.js';
import { actionButton, busy, checkbox, confirmDialog, formAlert, notice, openDialog, toast, toastError } from '../ui.js';

const LAST = 'lastImport';

const readLast = () => { try { return JSON.parse(localStorage.getItem(LAST) || 'null'); } catch { return null; } };

/** Remove everything one import added. */
function undoImport(batch, onChange) {
  return confirmDialog({
    title: `Undo the import of ${plural(batch.count, 'entry', 'entries')}?`,
    text: `All ${batch.count} entries from the import on ${formatDay(batch.date)} will be removed, including any you changed since. Nothing else is touched.`,
    confirm: 'Undo the import',
    work: async () => {
      const { removed } = await api(`/batches/${encodeURIComponent(batch.batchId)}`, { method: 'DELETE' });
      localStorage.removeItem(LAST);
      toast(`Removed ${plural(removed, 'imported entry', 'imported entries')}.`);
      onChange();
    },
  });
}

export function openImport({ onClose, onChange }) {
  const body = h('div', { class: 'stack' });
  const dialog = openDialog({ title: 'Import a bank statement', size: 'wide', body, onClose, isDirty: () => Boolean(body.querySelector('.import-table')) });
  chooseFile(dialog, body, onChange);
  return dialog;
}

/** Used when an uploaded "slip" turns out to be a statement. */
export function showPreview(preview, { onChange }) {
  const body = h('div', { class: 'stack' });
  const dialog = openDialog({ title: 'Import a bank statement', size: 'wide', body, isDirty: () => Boolean(body.querySelector('.import-table')) });
  review(dialog, body, { preview, file: null, onChange });
}

function chooseFile(dialog, body, onChange) {
  const alertBox = h('div', { role: 'alert' });
  const input = h('input', { type: 'file', class: 'sr-only', id: 'statement-file', accept: '.csv,text/csv,application/pdf,.pdf,.txt' });
  const pick = h('label', { class: 'btn btn-primary', for: 'statement-file', tabindex: '0', role: 'button' }, icon('file', { size: 18 }), 'Choose a CSV or PDF');
  pick.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); input.click(); } });
  input.addEventListener('change', () => {
    const file = input.files[0];
    if (!file) return;
    replace(alertBox);
    busy(pick, async () => {
      try {
        const preview = await api('/import/preview', { method: 'POST', file: typed(file) });
        review(dialog, body, { preview, file, onChange });
      } catch (err) {
        replace(alertBox, formAlert(err.message));
        input.value = '';
      }
    });
  });
  const last = readLast();
  replace(body,
    h('div', { class: 'stack import-start' },
      h('p', { text: 'Download a statement from your banking app or website as CSV (or PDF) and choose it here. Nothing is saved until you have looked through the rows.' }),
      h('ol', { class: 'gate-steps' },
        h('li', null, h('span', { text: 'Choose the file. Rows you already logged are spotted and left unticked.' })),
        h('li', null, h('span', { text: 'Untick what you do not want and fix categories.' })),
        h('li', null, h('span', { text: 'Import. You can undo the whole import afterwards.' }))),
      alertBox, h('div', { class: 'row' }, pick, input),
      h('p', { class: 'small muted', text: 'CSV works best. A PDF is read by AI and counts towards your daily uploads. Card numbers are masked.' })),
    last && h('div', { class: 'card stack-sm' },
      h('h3', { class: 'card-title', text: 'Your last import' }),
      h('p', { class: 'muted', text: `${plural(last.count, 'entry', 'entries')} on ${formatDay(last.date, { today: app.today })}.` }),
      h('div', { class: 'row' },
        h('a', { class: 'btn', href: '/transactions?source=import', text: 'See imported entries' }),
        h('button', { type: 'button', class: 'btn btn-danger-quiet', text: 'Undo this import…', onclick: () => undoImport(last, onChange).then(ok => { if (ok) chooseFile(dialog, body, onChange); }) }))));
  dialog.foot.hidden = true;
}

/** Browsers often give a CSV no type, or a spreadsheet's. The server only needs to tell PDF from text. */
function typed(file) {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  return new Blob([file], { type: isPdf ? 'application/pdf' : 'text/csv' });
}

function review(dialog, body, { preview, file, onChange }) {
  let rows = preview.rows.map(r => ({ ...r }));
  const isCsv = file && !(file.type === 'application/pdf' || /\.pdf$/i.test(file.name));
  const alertBox = h('div', { role: 'alert' });
  const summary = h('p', { role: 'status' });
  const isPrivate = app.household && checkbox({ label: 'Keep these private', hint: `${app.household.name} will not see them.` });
  const table = h('div', { class: 'import-table' });
  const go = h('button', { type: 'button', class: 'btn btn-primary' });

  const tally = () => {
    const chosen = rows.filter(r => r.include);
    const sum = type => chosen.filter(r => r.type === type).reduce((n, r) => n + r.amount, 0);
    replace(summary, h('strong', { text: `${chosen.length} of ${plural(rows.length, 'row')} chosen` }), ` · spent ${money(sum('expense'))} · received ${money(sum('income'))}`);
    go.textContent = chosen.length ? `Import ${plural(chosen.length, 'row')}` : 'Import';
  };

  const draw = () => {
    const all = h('input', { type: 'checkbox', class: 'checkbox', 'aria-label': 'Tick or untick all rows', checked: rows.every(r => r.include) });
    all.addEventListener('change', () => { for (const r of rows) r.include = all.checked; draw(); });
    replace(table,
      h('div', { class: 'import-row import-head small muted' }, h('label', { class: 'check-cell' }, all), h('span', { text: 'Tick the rows to import' })),
      h('ul', { class: 'import-list' }, rows.map((r, i) => {
        const box = h('input', { type: 'checkbox', class: 'checkbox', checked: r.include, 'aria-label': `Import ${r.merchant}, ${money(r.amount)}`, onchange: () => { r.include = box.checked; tally(); li.classList.toggle('is-off', !r.include); } });
        const cat = h('select', { class: 'input', 'aria-label': `Category for ${r.merchant}`, onchange: () => { r.category = cat.value; } },
          categoriesOf(r.type).map(c => h('option', { value: c.key, text: `${c.emoji} ${c.label}`, selected: c.key === r.category })));
        const flip = h('button', {
          type: 'button', class: 'btn btn-quiet import-flip', 'aria-label': `${r.merchant} is money ${r.type === 'income' ? 'in' : 'out'}. Change to money ${r.type === 'income' ? 'out' : 'in'}`,
          onclick: () => { r.type = r.type === 'income' ? 'expense' : 'income'; r.category = r.type === 'income' ? 'other-income' : 'other'; draw(); table.querySelectorAll('.import-flip')[i]?.focus(); },
        }, icon(r.type === 'income' ? 'arrowDown' : 'arrowUp', { size: 14 }), r.type === 'income' ? 'In' : 'Out');
        // A refund is money back on an expense: it stays an expense with a minus, and lowers what was spent.
        const amount = r.isRefund
          ? [h('span', { class: 'num is-in', text: `+${money(-r.amount)}` }), h('span', { class: 'small muted', text: 'refund' })]
          : [h('span', { class: `num ${r.type === 'income' ? 'is-in' : ''}`, text: `${r.type === 'income' ? '+' : ''}${money(r.amount)}` }), flip];
        const li = h('li', { class: `import-row${r.include ? '' : ' is-off'}` },
          h('label', { class: 'check-cell' }, box),
          h('div', { class: 'import-main' },
            h('span', { class: 'list-title', text: r.merchant || r.description }),
            h('span', { class: 'list-sub' }, formatDay(r.date, { today: app.today }), r.description && r.description !== r.merchant ? ` · ${r.description}` : ''),
            r.duplicateOf && h('span', { class: 'badge badge-warn' }, icon('alert', { size: 13 }), 'Already logged')),
          h('div', { class: 'import-cat' }, cat),
          h('div', { class: 'import-amount' }, amount));
        return li;
      })));
    tally();
  };

  go.addEventListener('click', () => {
    replace(alertBox);
    const chosen = rows.filter(r => r.include);
    if (!chosen.length) { replace(alertBox, formAlert('Tick at least one row to import.')); return; }
    busy(go, async () => {
      try {
        const result = await api('/import/commit', {
          method: 'POST', timeout: 120_000,
          body: { rows: chosen.map(({ date, description, merchant, type, amount, category: cat, isRefund }) => ({ date, description, merchant, type, amount, category: cat, ...(isRefund && { isRefund }) })), isPrivate: Boolean(isPrivate?.checked) },
        });
        const batch = { batchId: result.batchId, count: result.count, date: app.today };
        localStorage.setItem(LAST, JSON.stringify(batch));
        onChange();
        table.remove(); // nothing left to lose, so closing no longer asks
        dialog.close();
        toast(`Imported ${plural(result.count, 'entry', 'entries')}.${result.bills.length ? ` Marked as paid: ${result.bills.join(', ')}.` : ''}`, { action: 'Undo', seconds: 12, onAction: () => undoImport(batch, onChange) });
      } catch (err) {
        replace(alertBox, formAlert(err.message));
      }
    });
  });

  const flipAll = actionButton('Swap money in and out for all rows', async () => {
    if (isCsv) {
      try {
        const again = await api('/import/preview', { method: 'POST', file: typed(file), query: { flip: String(!preview.flipSigns) } });
        preview = again;
        rows = again.rows.map(r => ({ ...r }));
      } catch (err) { toastError(err); return; }
    } else {
      for (const r of rows) { r.type = r.type === 'income' ? 'expense' : 'income'; r.category = r.type === 'income' ? 'other-income' : 'other'; }
    }
    draw();
  }, { class: 'btn', iconName: 'repeat' });

  replace(body,
    rows.length === 0
      ? notice('warn', h('span', { text: 'No usable rows were found in that file. Rows need a date and an amount.' }))
      : [
        (preview.duplicates > 0 || preview.skipped > 0) && notice('info', h('span', {
          text: [preview.duplicates > 0 && `${plural(preview.duplicates, 'row looks', 'rows look')} like something you already logged, and ${preview.duplicates === 1 ? 'is' : 'are'} unticked.`,
            preview.skipped > 0 && `${plural(preview.skipped, 'line was', 'lines were')} left out: no readable date, a future date or another currency.`].filter(Boolean).join(' '),
        })),
        h('div', { class: 'spread' }, summary, flipAll),
        h('p', { class: 'small muted', text: 'If your spending shows as money in, swap them. Transfers between your own accounts are unticked.' }),
        table, isPrivate, alertBox,
      ]);
  replace(dialog.foot,
    h('button', { type: 'button', class: 'btn', text: 'Choose another file', onclick: () => chooseFile(dialog, body, onChange) }),
    h('span', { class: 'grow' }),
    rows.length > 0 && go);
  dialog.foot.hidden = false;
  if (rows.length) draw();
  body.scrollTop = 0;
}
