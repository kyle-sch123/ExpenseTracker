// Shared pieces: messages, dialogs, form fields, loading and empty states.

import { h, add, focusAgain, focusMark, icon, replace, uid } from './dom.js';

// ── Messages ─────────────────────────────────────────────────────────────────

const toasts = h('div', { class: 'toasts', role: 'status', 'aria-live': 'polite' });

/** A short message at the bottom. `action` adds one button, such as Undo. */
export function toast(text, { action, onAction, kind = 'good', seconds = action ? 9 : 5 } = {}) {
  // A modal dialog makes the rest of the page inert, so the message has to live inside it.
  const host = [...document.querySelectorAll('dialog[open]')].pop() || document.body;
  if (toasts.parentNode !== host) host.append(toasts);
  const item = h('div', { class: 'toast' }, icon(kind === 'error' ? 'alert' : 'check', { size: 18 }), h('span', { class: 'toast-text', text }));
  const remove = () => item.remove();
  if (action) item.append(h('button', { type: 'button', text: action, onclick: () => { remove(); onAction(); } }));
  toasts.append(item);
  while (toasts.children.length > 3) toasts.firstChild.remove();
  setTimeout(remove, seconds * 1000);
}

/** Show a failed request. The server's own words come first; they already say what to do. */
export const toastError = err => toast(err.message || 'Something went wrong. Please try again.', { kind: 'error', seconds: 8 });

// ── Buttons that wait ────────────────────────────────────────────────────────

/**
 * Run `work` while the button shows it is busy. A second tap while it runs does nothing,
 * so nothing is saved twice. The spinner only appears when the wait is noticeable.
 */
export async function busy(button, work) {
  if (button.getAttribute('aria-busy') === 'true') return undefined;
  button.setAttribute('aria-busy', 'true');
  const timer = setTimeout(() => button.classList.add('is-loading'), 150);
  try {
    return await work();
  } finally {
    clearTimeout(timer);
    button.removeAttribute('aria-busy');
    button.classList.remove('is-loading');
  }
}

/** A button whose click runs async work, shows failures as a message, and ignores double taps. */
export function actionButton(label, work, { class: cls = 'btn', iconName, title } = {}) {
  const button = h('button', { type: 'button', class: cls, 'aria-label': title, title }, iconName && icon(iconName, { size: 18 }), label);
  button.addEventListener('click', () => busy(button, work).catch(toastError));
  return button;
}

// ── Dialogs ──────────────────────────────────────────────────────────────────

/**
 * Open a dialog. The browser's own <dialog> keeps focus inside, closes on Escape and
 * we hand focus back to whatever opened it, or to what took its place.
 * @param {'sheet'|'small'|'wide'} size - sheet slides in from the right and is full screen on a phone
 * @param {() => boolean} isDirty - when true, closing first asks whether to discard
 * @returns {{ el, body, foot, close }}
 */
export function openDialog({ title, size = 'sheet', body, foot, onClose, isDirty }) {
  const opener = document.activeElement;
  // What opened it is often drawn again by the time it closes (a saved row, a changed card).
  const mark = opener && opener !== document.body ? focusMark(opener, opener.closest('dialog, main') || document.body) : null;
  const titleId = uid('dlg');
  const closeButton = h('button', { type: 'button', class: 'icon-btn', 'aria-label': 'Close', onclick: () => tryClose() }, icon('close'));
  const bodyEl = h('div', { class: 'dlg-body' }, body);
  const footEl = h('div', { class: 'dlg-foot', hidden: !foot }, foot);
  const el = h('dialog', { class: `dlg dlg-${size}`, 'aria-labelledby': titleId },
    h('div', { class: 'dlg-head' }, h('h2', { class: 'dlg-title', id: titleId, tabindex: '-1', text: title }), closeButton),
    bodyEl, footEl);

  let closed = false;
  function close(result) {
    if (closed) return;
    closed = true;
    // Messages shown inside this dialog move on with the person, to the dialog below or the page.
    if (toasts.parentNode === el) ([...document.querySelectorAll('dialog[open]')].filter(d => d !== el).pop() || document.body).append(toasts);
    el.close();
    el.remove();
    if (opener?.isConnected) opener.focus();
    else if (mark) focusAgain(mark);
    onClose?.(result);
  }
  function tryClose() {
    if (!isDirty?.() || el.querySelector('.discard')) return close();
    const keep = h('button', { type: 'button', class: 'btn', text: 'Keep editing', onclick: () => bar.remove() });
    const bar = h('div', { class: 'notice notice-warn discard', role: 'alertdialog', 'aria-label': 'Unsaved changes' },
      icon('alert', { size: 18 }),
      h('div', { class: 'stack-sm grow' }, h('span', { text: 'Your changes are not saved yet.' }),
        h('div', { class: 'row' }, keep, h('button', { type: 'button', class: 'btn btn-danger-quiet', text: 'Discard changes', onclick: () => close() }))));
    bodyEl.prepend(bar);
    bodyEl.scrollTop = 0;
    keep.focus();
    return undefined;
  }
  el.addEventListener('cancel', event => { event.preventDefault(); tryClose(); });
  // A click on the dimmed area closes it, like Escape.
  el.addEventListener('mousedown', event => { if (event.target === el) tryClose(); });

  document.body.append(el);
  el.showModal();
  (bodyEl.querySelector('[autofocus]') || el.querySelector('.dlg-title')).focus();
  return { el, body: bodyEl, foot: footEl, close, tryClose, isDirty: () => Boolean(isDirty?.()), setTitle: text => { el.querySelector('.dlg-title').textContent = text; } };
}

/**
 * Ask before something is lost. The title names the thing, the button says what happens,
 * and Cancel has the focus. `typed` asks the person to type a word first.
 * Resolves true only after `work` succeeded.
 */
export function confirmDialog({ title, text, confirm, danger = true, typed, work }) {
  return new Promise(resolve => {
    const alertBox = h('div', { role: 'alert' });
    const input = typed && h('input', { class: 'input', id: uid('typed'), autocomplete: 'off', autocapitalize: 'off', spellcheck: 'false' });
    const cancel = h('button', { type: 'button', class: 'btn', text: 'Cancel', autofocus: true, onclick: () => dialog.close(false) });
    const go = h('button', { type: 'button', class: danger ? 'btn btn-danger' : 'btn btn-primary', text: confirm });
    go.addEventListener('click', () => {
      if (typed && input.value.trim().toLowerCase() !== typed.toLowerCase()) {
        replace(alertBox, formAlert(`Type the word ${typed} to go on.`));
        input.focus();
        return;
      }
      busy(go, async () => {
        try {
          await work?.();
          dialog.close(true);
        } catch (err) {
          replace(alertBox, formAlert(err.message));
        }
      });
    });
    const dialog = openDialog({
      title, size: 'small',
      body: h('div', { class: 'stack' }, alertBox,
        typeof text === 'string' ? h('p', { text }) : text,
        typed && h('div', { class: 'field' }, h('label', { class: 'field-label', for: input.id, text: `Type ${typed} to confirm` }), input)),
      foot: [cancel, go],
      onClose: result => resolve(result === true),
    });
    cancel.focus();
  });
}

export const formAlert = text => h('div', { class: 'form-alert' }, icon('alert', { size: 18 }), h('span', { text }));
export const notice = (kind, ...content) => h('div', { class: `notice notice-${kind}` }, icon(kind === 'good' ? 'check' : kind === 'info' ? 'info' : 'alert', { size: 18 }), h('div', { class: 'grow stack-sm' }, content));

// ── Form fields ──────────────────────────────────────────────────────────────

/**
 * A labelled input. Errors show after the field is left, and clear as soon as it is typed in again.
 * @param {Object} o
 * @param {'text'|'select'|'textarea'|'date'|'month'|'number'|'search'|'money'} [o.type]
 * @param {Array<{value,label}|[value,label]>} [o.options] - for select
 * @param {(value:string) => string|null} [o.validate] - returns what to do, or null when fine
 * @returns {HTMLElement & { input, value, check():boolean, setError(text) }}
 */
export function field({ label, name, type = 'text', value = '', hint, required, optional, options, validate, attrs = {}, class: cls }) {
  const id = uid('f');
  const hintId = `${id}-hint`;
  let input;
  if (type === 'select') {
    input = h('select', { class: 'input', id, name, ...attrs }, options.map(o => {
      const [v, text] = Array.isArray(o) ? o : [o.value, o.label];
      return h('option', { value: v, text, selected: String(v) === String(value) });
    }));
  } else if (type === 'textarea') {
    input = h('textarea', { class: 'input', id, name, rows: 3, ...attrs });
    input.value = value ?? '';
  } else {
    const money = type === 'money';
    input = h('input', {
      class: money || type === 'number' ? 'input num' : 'input', id, name,
      type: money ? 'text' : type, ...(money && { inputmode: 'decimal', autocomplete: 'off' }), ...attrs,
    });
    input.value = value ?? '';
  }
  if (required) input.setAttribute('aria-required', 'true');
  input.setAttribute('aria-describedby', hintId);
  const hintEl = h('p', { class: 'field-hint', id: hintId, text: hint || '', hidden: !hint });
  const wrap = h('div', { class: `field ${cls || ''}`.trim() },
    h('label', { class: 'field-label', for: id }, label, optional && h('span', { class: 'optional', text: ' (optional)' })),
    input, hintEl);

  function setError(text) {
    if (text) {
      input.setAttribute('aria-invalid', 'true');
      replace(hintEl, icon('alert', { size: 14 }), h('span', { text }));
      hintEl.className = 'field-error';
      hintEl.hidden = false;
    } else {
      input.removeAttribute('aria-invalid');
      hintEl.className = 'field-hint';
      hintEl.textContent = hint || '';
      hintEl.hidden = !hint;
    }
  }
  function check() {
    const text = input.value.trim();
    const problem = required && !text ? (typeof required === 'string' ? required : `Please fill in: ${String(label).toLowerCase()}.`) : (text && validate ? validate(text) : null);
    setError(problem);
    return !problem;
  }
  input.addEventListener('blur', check);
  input.addEventListener('input', () => { if (input.hasAttribute('aria-invalid')) setError(null); });

  // defineProperty, not Object.assign: assign would copy the getter's value once.
  Object.defineProperty(wrap, 'value', { get: () => input.value.trim() });
  return Object.assign(wrap, { input, check, setError });
}

export function checkbox({ label, hint, checked, name }) {
  const input = h('input', { type: 'checkbox', name, checked });
  const wrap = h('label', { class: 'check' }, input, h('span', { class: 'check-text' }, h('span', { text: label }), hint && h('span', { class: 'field-hint', text: hint })));
  Object.defineProperty(wrap, 'checked', { get: () => input.checked });
  return Object.assign(wrap, { input });
}

/** A row of choices where one is always picked. */
export function segmented({ label, name = uid('seg'), options, value, onChange }) {
  const group = h('div', { class: 'seg', role: 'radiogroup', 'aria-label': label }, options.map(([v, text]) =>
    h('label', null, h('input', { type: 'radio', name, value: v, checked: v === value, onchange: () => onChange?.(v) }), h('span', { text }))));
  Object.defineProperty(group, 'value', { get: () => group.querySelector('input:checked')?.value });
  return group;
}

/**
 * Wire a form: Enter submits, every field is checked, the first problem gets the focus,
 * and a failure from the server is shown above the buttons with what was typed left alone.
 */
export function wireForm(form, { fields, button, alertBox, submit }) {
  form.noValidate = true;
  form.addEventListener('submit', event => {
    event.preventDefault();
    replace(alertBox);
    const bad = fields.filter(f => f && !f.hidden && !f.check());
    if (bad.length) { bad[0].input.focus(); return; }
    busy(button, async () => {
      try {
        await submit();
      } catch (err) {
        replace(alertBox, formAlert(err.message));
        alertBox.scrollIntoView({ block: 'nearest' });
      }
    });
  });
}

/** A dialog with a form in it: the usual "add" or "edit" sheet. */
export function formDialog({ title, intro, fields, extra, submitLabel, submit, size = 'sheet', onClose, danger, guard = true }) {
  const list = fields.filter(Boolean);
  const alertBox = h('div', { role: 'alert' });
  const formId = uid('form');
  const button = h('button', { type: 'submit', class: 'btn btn-primary', form: formId, text: submitLabel });
  const form = h('form', { id: formId, class: 'stack' }, intro, h('div', { class: 'form-grid' }, list), extra, alertBox);
  const start = snapshot(form);
  const dialog = openDialog({
    title, size, body: form, onClose,
    foot: [danger, h('span', { class: 'grow' }), h('button', { type: 'button', class: 'btn', text: 'Cancel', onclick: () => dialog.close() }), button],
    isDirty: () => guard && snapshot(form) !== start,
  });
  wireForm(form, { fields: list.filter(f => f.check), button, alertBox, submit: async () => { await submit(); dialog.close(true); } });
  const first = form.querySelector('input:not([type=hidden]), select, textarea');
  if (first && matchMedia('(min-width: 768px)').matches) first.focus(); // on a phone this would pop the keyboard over the form
  return dialog;
}

// Buttons are left out: the Save button in the footer only joins the form once it is on the page.
const snapshot = form => [...form.elements].filter(e => e.tagName !== 'BUTTON').map(e => (e.type === 'checkbox' || e.type === 'radio' ? e.checked : e.value)).join('\u0001');
export { snapshot as formSnapshot };

// ── Loading, empty, failed ───────────────────────────────────────────────────

export const skeletonCards = (n = 3) => h('div', { class: 'grid grid-3', 'aria-hidden': 'true' }, Array.from({ length: n }, () => h('div', { class: 'skel-card' })));
export const skeletonRows = (n = 6) => h('div', { 'aria-hidden': 'true' }, Array.from({ length: n }, () => h('div', { class: 'skel-row' })));

/**
 * Load something into a region. Nothing shows for the first moment (fast answers never flash),
 * then a skeleton of the layout; a failure offers to try again without leaving the page.
 */
export async function loadInto(region, load, render, { skeleton = skeletonCards } = {}) {
  const ticket = region.loadTicket = (region.loadTicket || 0) + 1;
  const timer = setTimeout(() => { if (region.loadTicket === ticket) replace(region, skeleton(), h('p', { class: 'sr-only', role: 'status', text: 'Loading…' })); }, 200);
  try {
    const data = await load();
    clearTimeout(timer);
    if (region.loadTicket !== ticket) return;
    replace(region, render(data));
  } catch (err) {
    clearTimeout(timer);
    if (region.loadTicket !== ticket) return;
    replace(region, failed(err, () => loadInto(region, load, render, { skeleton })));
  }
}

export function failed(err, retry) {
  return h('div', { class: 'card' }, h('div', { class: 'empty', role: 'alert' },
    h('h2', { class: 'empty-title', text: err.status === 0 ? 'No connection' : 'This did not load' }),
    h('p', { class: 'muted', text: err.message }),
    h('div', { class: 'row' }, actionButton('Try again', retry, { class: 'btn btn-primary' }))));
}

export function empty({ title, text, actions }) {
  return h('div', { class: 'empty' }, h('h3', { class: 'empty-title', text: title }), h('p', { class: 'muted', text }), actions && h('div', { class: 'row' }, actions));
}

/** Copy text, with a message either way. */
export async function copyText(text, done = 'Copied.') {
  try {
    await navigator.clipboard.writeText(text);
    toast(done);
  } catch {
    toast('Copying is blocked here. Select the text and copy it by hand.', { kind: 'error' });
  }
}

export { add };
