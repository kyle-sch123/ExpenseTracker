// Upload slips: several photos or PDFs, one after the other, each with its own result.

import { h, icon, replace } from '../dom.js';
import { api } from '../api.js';
import { app } from '../store.js';
import { money } from '../format.js';
import { link, navigate } from '../router.js';
import { busy, openDialog } from '../ui.js';
import { showPreview } from './import.js';

// The largest file the server takes; it says so in /api/me.
const fileMb = () => app.limits.fileMb || 14;
const TYPES = ['image/jpeg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'];

/**
 * Phone photos are often 5 MB and more. A slip reads just as well at 2000 pixels,
 * so shrink it first and save the person's data.
 */
async function shrink(file) {
  if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type) || file.size < 900_000) return file;
  try {
    const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
    const scale = Math.min(1, 2000 / Math.max(bitmap.width, bitmap.height));
    const canvas = document.createElement('canvas');
    canvas.width = Math.round(bitmap.width * scale);
    canvas.height = Math.round(bitmap.height * scale);
    canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
    const blob = await new Promise(done => canvas.toBlob(done, 'image/jpeg', 0.85));
    return blob && blob.size < file.size ? blob : file;
  } catch {
    return file; // send it as it is
  }
}

export function openUpload({ onClose, onChange }) {
  const list = h('ul', { class: 'list' });
  const input = h('input', { type: 'file', class: 'sr-only', id: 'slip-files', accept: [...TYPES, '.csv'].join(','), multiple: true });
  const pick = h('label', { class: 'btn btn-primary btn-block', for: 'slip-files', tabindex: '0', role: 'button' }, icon('camera', { size: 18 }), 'Choose photos or PDFs');
  pick.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); input.click(); } });
  const drop = h('div', { class: 'drop stack' },
    h('p', { text: 'Take a photo of a slip or choose files you already have. Each one becomes an entry you can check.' }),
    pick, input,
    h('p', { class: 'small muted', text: `Photos and PDFs up to ${fileMb()} MB each, ${app.limits.slipsPerDay || 30} a day. Large photos are made smaller before they are sent, to save data.` }));

  let queue = Promise.resolve();
  let working = 0;
  const add = files => {
    for (const file of files) {
      const status = h('span', { class: 'list-sub', role: 'status', text: 'Waiting…' });
      const end = h('span', { class: 'list-end' });
      const row = h('li', { class: 'list-row' }, h('span', { class: 'emoji', 'aria-hidden': 'true' }, icon(file.type === 'application/pdf' ? 'file' : 'slip', { size: 18 })),
        h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: file.name }), status), end);
      list.append(row);
      const run = async () => {
        if (file.type === 'text/csv' || /\.csv$/i.test(file.name)) { offerImport(); return; }
        if (!TYPES.includes(file.type)) { fail('This kind of file cannot be read. Choose a photo or a PDF.'); return; }
        if (file.size > fileMb() * 1024 * 1024 && file.type === 'application/pdf') { fail(`This file is over ${fileMb()} MB. Choose a smaller one.`); return; }
        status.textContent = 'Reading the slip…';
        replace(end);
        try {
          const result = await api('/receipts/upload', { method: 'POST', file: await shrink(file) });
          done(result);
        } catch (err) {
          fail(err.message, err.status !== 415 && err.status !== 422 && err.status !== 413);
        }
      };
      const fail = (text, canRetry) => {
        status.className = 'list-sub is-bad';
        replace(status, icon('alert', { size: 14 }), ` ${text}`);
        replace(end, canRetry && h('button', { type: 'button', class: 'btn', text: 'Try again', onclick: () => { status.className = 'list-sub'; enqueue(run); } }));
      };
      // A CSV is a bank statement: it belongs in Import, which is one tap from here.
      const offerImport = () => {
        status.textContent = 'This is a bank statement, not a slip. Statements go through Import, where you choose the rows.';
        const button = h('button', { type: 'button', class: 'btn', text: 'Open in Import' });
        button.addEventListener('click', () => busy(button, async () => {
          try {
            const preview = await api('/import/preview', { method: 'POST', file: new File([file], file.name, { type: 'text/csv' }) });
            dialog.close();
            showPreview(preview, { onChange });
          } catch (err) { fail(err.message, false); }
        }));
        replace(end, button);
      };
      const done = result => {
        onChange();
        if (result.kind === 'statement') {
          status.textContent = 'This is a bank statement, not a slip.';
          replace(end, h('button', { type: 'button', class: 'btn', text: 'Choose rows to import', onclick: () => { dialog.close(); showPreview(result.preview, { onChange }); } }));
          return;
        }
        const open = h('a', { class: 'btn', href: link('/transactions', { entry: result.entry.id }), text: result.kind === 'unread' || result.entry.needsReview ? 'Check it' : 'Open', onclick: event => { event.preventDefault(); navigate(event.currentTarget.href, { replace: true, state: history.state }); } });
        const what = `${result.entry.merchant}, ${money(result.entry.total, result.entry.currency)}`;
        status.textContent = {
          'same-file': `You uploaded this one before: ${what}. Nothing was added.`,
          unread: result.reason === 'busy' ? 'It could not be read right now. It is saved for you to fill in.' : 'The amount could not be read. It is saved for you to fill in.',
        }[result.kind] || (result.duplicate ? `Saved ${what}. It looks like one you already have.` : `Saved ${what}.`);
        replace(end, open);
      };
      enqueue(run);
    }
  };
  // One at a time: kinder to a weak connection, and the daily limit is counted in order.
  function enqueue(run) {
    working++;
    queue = queue.then(run).finally(() => { working--; });
  }
  input.addEventListener('change', () => { add([...input.files]); input.value = ''; });
  drop.addEventListener('dragover', event => { event.preventDefault(); drop.classList.add('is-over'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('is-over'));
  drop.addEventListener('drop', event => { event.preventDefault(); drop.classList.remove('is-over'); add([...event.dataTransfer.files]); });

  const dialog = openDialog({
    title: 'Upload slips', size: 'sheet', body: h('div', { class: 'stack' }, drop, list), onClose,
    foot: [h('button', { type: 'button', class: 'btn', text: 'Done', onclick: () => dialog.close() })],
    isDirty: () => working > 0,
  });
  return dialog;
}
