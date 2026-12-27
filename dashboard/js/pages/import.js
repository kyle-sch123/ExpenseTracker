// Import a bank statement: read the file, let the person choose and correct rows, then save them
// as one batch that can be undone as a whole.

import { h, icon, replace } from '../dom.js';
import { api } from '../api.js';
import { undoDelete } from '../deleted.js';
import { app, categoriesOf } from '../store.js';
import { money, plural } from '../format.js';
import { formatDay } from '../dates.js';
import { device } from '../storage.js';
import { actionButton, busy, checkbox, confirmDialog, field, formAlert, notice, openDialog, toast, toastError } from '../ui.js';

const LAST = 'lastImport';

// Rows that were prepared but not imported yet. Closing the dialog (or Back) keeps them for this visit,
// so nothing has to be asked and nothing ticked or corrected is lost.
let kept = null; // { preview, file, rows }

const entriesAndMoves = ({ count, moved }) => [count > 0 && plural(count, 'entry', 'entries'), moved > 0 && `${plural(moved, 'move')} between your accounts`].filter(Boolean).join(' and ');

/** Remove everything one import added. */
function undoImport(batch, onChange) {
  return confirmDialog({
    title: `Undo the import of ${entriesAndMoves(batch)}?`,
    text: `Everything from the import on ${formatDay(batch.date)} will be removed, including entries you changed since. Nothing else is touched.`,
    confirm: 'Undo the import',
    work: async () => {
      const { kept: copy } = await api(`/batches/${encodeURIComponent(batch.batchId)}`, { method: 'DELETE' });
      device.remove(LAST);
      toast(`Removed the ${entriesAndMoves(batch)} of that import.`, undoDelete(copy, onChange));
      onChange();
    },
  });
}

export function openImport({ onClose, onChange }) {
  const body = h('div', { class: 'stack' });
  const dialog = openDialog({ title: 'Import a bank statement', size: 'wide', body, onClose });
  if (kept) review(dialog, body, kept, onChange, { resumed: true }); else chooseFile(dialog, body, onChange);
  return dialog;
}

/** Used when an uploaded "slip" turns out to be a statement. */
export function showPreview(preview, { onChange }) {
  const body = h('div', { class: 'stack' });
  const dialog = openDialog({ title: 'Import a bank statement', size: 'wide', body });
  review(dialog, body, { preview, file: null, rows: preview.rows }, onChange);
}

function chooseFile(dialog, body, onChange) {
  const alertBox = h('div', { role: 'alert' });
  const input = h('input', { type: 'file', class: 'sr-only', id: 'statement-file', tabindex: '-1', 'aria-hidden': 'true', accept: '.csv,text/csv,application/pdf,.pdf,.txt' });
  const pick = h('button', { type: 'button', class: 'btn btn-primary', onclick: () => input.click() }, icon('file', { size: 18 }), 'Choose a CSV or PDF');
  input.addEventListener('change', () => {
    const file = input.files[0];
    if (!file) return;
    replace(alertBox);
    busy(pick, async () => {
      try {
        const preview = await api('/import/preview', { method: 'POST', file: typed(file), query: { account: account?.value } });
        review(dialog, body, { preview, file, rows: preview.rows }, onChange);
      } catch (err) {
        replace(alertBox, formAlert(err.message));
        input.value = '';
      }
    });
  });
  const main = app.accounts.find(a => a.isMain) || app.accounts[0];
  const account = main && field({ label: 'Which account is this statement from?', type: 'select', value: main.id, options: app.accounts.map(a => [a.id, a.name]), hint: 'The rows move its balance. Money to or from your other accounts is recognised as a move, not as spending.' });
  const last = device.getJson(LAST);
  kept = null;
  replace(body,
    h('div', { class: 'stack import-start' },
      h('p', { text: 'Download a statement from your banking app or website as CSV (or PDF) and choose it here. Nothing is saved until you have looked through the rows.' }),
      h('ol', { class: 'gate-steps' },
        h('li', null, h('span', { text: 'Choose the file. Rows you already logged are spotted and left unticked.' })),
        h('li', null, h('span', { text: 'Untick what you do not want and fix categories.' })),
        h('li', null, h('span', { text: 'Import. You can undo the whole import afterwards.' }))),
      account, alertBox, h('div', { class: 'row' }, pick, input),
      h('p', { class: 'small muted', text: 'CSV works best. A PDF is read by AI and counts towards your daily uploads. Card numbers are masked.' })),
    last && h('div', { class: 'card stack-sm' },
      h('h3', { class: 'card-title', text: 'Your last import' }),
      h('p', { class: 'muted', text: `${entriesAndMoves(last)} on ${formatDay(last.date, { today: app.today })}.` }),
      h('div', { class: 'row' },
        h('a', { class: 'btn', href: '/transactions?source=import', text: 'See imported entries' }),
        h('button', { type: 'button', class: 'btn btn-danger-quiet', text: 'Undo this import…', onclick: () => undoImport(last, onChange).then(ok => { if (ok) chooseFile(dialog, body, onChange); }) }))));
  dialog.foot.hidden = true;
}

/** Browsers often give a CSV no type, or a spreadsheet's. The server only needs to tell PDF from text. */
/** Which entry a row was matched with, and how sure that is: the amount alone is only a question. */
function duplicateText({ merchant, date, sure }) {
  const day = formatDay(date, { today: app.today });
  return sure === false ? `Same amount as ${merchant}, ${day}. Is it the same?` : `Already logged: ${merchant}, ${day}`;
}

function typed(file) {
  const isPdf = file.type === 'application/pdf' || /\.pdf$/i.test(file.name);
  return new Blob([file], { type: isPdf ? 'application/pdf' : 'text/csv' });
}

function review(dialog, body, state, onChange, { resumed = false } = {}) {
  kept = state;
  const { file } = state;
  let { preview, rows } = state;
  const isCsv = file && !(file.type === 'application/pdf' || /\.pdf$/i.test(file.name));
  const alertBox = h('div', { role: 'alert' });
  const summary = h('p', { role: 'status' });
  const isPrivate = app.household && checkbox({ label: 'Keep these private', hint: `${app.household.name} will not see them.` });
  const table = h('div', { class: 'import-table' });
  const go = h('button', { type: 'button', class: 'btn btn-primary' });

  const from = app.accounts.find(a => a.id === preview.accountId);

  const tally = () => {
    const chosen = rows.filter(r => r.include);
    const sum = type => chosen.filter(r => r.type === type && !r.moveWith).reduce((n, r) => n + r.amount, 0);
    const moves = chosen.filter(r => r.moveWith).length;
    replace(summary, h('strong', { text: `${chosen.length} of ${plural(rows.length, 'row')} chosen` }), ` · spent ${money(sum('expense'))} · received ${money(sum('income'))}${moves ? ` · ${plural(moves, 'move')} between your accounts, not counted` : ''}`);
    go.textContent = chosen.length ? `Import ${plural(chosen.length, 'row')}` : 'Import';
  };

  // Money to or from another account of theirs. It can be turned into an ordinary row, and back.
  const moveCell = r => {
    const other = r.moveName || r.moveWas.name;
    const text = `${r.type === 'income' ? 'from' : 'to'} ${other}`;
    const label = r.moveWith ? (r.type === 'income' ? 'Count as money in' : 'Count as spending') : `It is a move ${text}`;
    return h('div', { class: 'import-move' },
      r.moveWith && h('span', null, icon('repeat', { size: 14 }), `Moves ${text}`),
      h('button', {
        type: 'button', class: 'btn btn-quiet', text: label, 'aria-label': `${label}: ${r.merchant}, ${money(r.amount)}`,
        onclick: () => {
          if (r.moveWith) { r.moveWas = { id: r.moveWith, name: r.moveName }; delete r.moveWith; delete r.moveName; } else { Object.assign(r, { moveWith: r.moveWas.id, moveName: r.moveWas.name }); delete r.moveWas; }
          draw();
        },
      }));
  };

  const draw = () => {
    const all = h('input', { type: 'checkbox', class: 'checkbox', 'aria-label': 'Tick or untick all rows', checked: rows.every(r => r.include) });
    all.addEventListener('change', () => { for (const r of rows) r.include = all.checked; draw(); });
    replace(table,
      h('div', { class: 'import-row import-head small muted' }, h('label', { class: 'check-cell' }, all), h('span', { text: 'Tick the rows to import' })),
      h('ul', { class: 'import-list' }, rows.map(r => {
        const box = h('input', { type: 'checkbox', class: 'checkbox', checked: r.include, 'aria-label': `Import ${r.merchant}, ${money(r.amount)}`, onchange: () => { r.include = box.checked; tally(); li.classList.toggle('is-off', !r.include); } });
        const cat = h('select', { class: 'input', 'aria-label': `Category for ${r.merchant}`, onchange: () => { r.category = cat.value; } },
          categoriesOf(r.type).map(c => h('option', { value: c.key, text: `${c.emoji} ${c.label}`, selected: c.key === r.category })));
        const flip = h('button', {
          type: 'button', class: 'btn btn-quiet import-flip', 'aria-label': `${r.merchant} is money ${r.type === 'income' ? 'in' : 'out'}. Change to money ${r.type === 'income' ? 'out' : 'in'}`,
          onclick: () => { r.type = r.type === 'income' ? 'expense' : 'income'; r.category = r.type === 'income' ? 'other-income' : 'other'; draw(); },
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
            r.duplicateOf && h('span', { class: 'small is-warn import-match' }, icon('alert', { size: 13 }), duplicateText(r.duplicateOf))),
          h('div', { class: 'import-cat' }, r.moveWith ? moveCell(r) : [cat, r.moveWas && moveCell(r)]),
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
          body: {
            rows: chosen.map(({ date, description, merchant, type, amount, category: cat, isRefund, moveWith }) => ({ date, description, merchant, type, amount, category: cat, ...(isRefund && { isRefund }), ...(moveWith && { moveWith }) })),
            isPrivate: Boolean(isPrivate?.checked), ...(preview.accountId && { accountId: preview.accountId }),
          },
        });
        const batch = { batchId: result.batchId, count: result.count, moved: result.moved || 0, date: app.today };
        device.setJson(LAST, batch);
        kept = null;
        onChange();
        dialog.close();
        toast(`Imported ${entriesAndMoves(batch)}.${result.bills.length ? ` Marked as paid: ${result.bills.join(', ')}.` : ''}`, { action: 'Undo', seconds: 12, onAction: () => undoImport(batch, onChange) });
      } catch (err) {
        replace(alertBox, formAlert(err.message));
      }
    });
  });

  const flipAll = actionButton('Swap money in and out for all rows', async () => {
    if (isCsv) {
      try {
        const again = await api('/import/preview', { method: 'POST', file: typed(file), query: { flip: String(!preview.flipSigns), account: preview.accountId } });
        Object.assign(state, { preview: again, rows: again.rows });
        ({ preview, rows } = state);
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
        from && h('p', { class: 'muted', text: `Statement of ${from.name}. To change that, choose the file again.` }),
        resumed && notice('info', h('span', { text: 'These are the rows you prepared earlier, as you left them.' })),
        (preview.duplicates > 0 || preview.skipped > 0) && notice('info', h('span', {
          text: [preview.duplicates > 0 && `${plural(preview.duplicates, 'row looks', 'rows look')} like something you already logged, and ${preview.duplicates === 1 ? 'is' : 'are'} unticked. Each says what it was matched with.`,
            preview.skipped > 0 && `${plural(preview.skipped, 'line was', 'lines were')} left out: no readable date, a future date or another currency.`].filter(Boolean).join(' '),
        })),
        h('div', { class: 'spread' }, summary, flipAll),
        h('p', { class: 'small muted', text: `If your spending shows as money in, swap them. ${app.accounts.length > 1 ? 'Money to or from your other accounts is a move: it changes both balances and is not counted as spending.' : 'Transfers between your own accounts are unticked.'}` }),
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
