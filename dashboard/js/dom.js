// Building the page. Everything shown comes from people or from slips, so text
// only ever goes in through textContent, never through an HTML string.

/**
 * h('a', { class: 'btn', href: '/plan', onclick: fn }, 'Plan', icon('right'))
 * Props: class, text, dataset, on<event> handlers, `hidden` and other booleans;
 * everything else becomes an attribute. Children: nodes, strings, numbers, arrays; null is skipped.
 */
export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'text') el.textContent = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else if (key === 'value') el.value = value;
    else if (key === 'checked' || key === 'selected' || key === 'disabled' || key === 'required' || key === 'multiple' || key === 'readOnly' || key === 'hidden') el[key] = Boolean(value);
    else el.setAttribute(key, value === true ? '' : value);
  }
  add(el, children);
  return el;
}

export function add(el, children) {
  for (const child of [children].flat(Infinity)) {
    if (child === null || child === undefined || child === false || child === '') continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
  return el;
}

// ── Keeping the keyboard in place ────────────────────────────────────────────
// Most of the page is drawn again after a change. Without this, the control that had the
// focus is gone and a keyboard or screen reader starts again at the top of the page.

const FOCUSABLE = 'a[href], button, input, select, textarea, summary, [tabindex="0"]';
const sameKind = (root, mark) => [...root.querySelectorAll(FOCUSABLE)].filter(el => el.tagName === mark.tag && el.className === mark.cls && !el.closest('[hidden]'));
const nameOf = el => el.dataset.focus || el.getAttribute('aria-label') || el.name || el.textContent.trim().slice(0, 80);

/** Describe a control so that its successor can be found after `root` was drawn again. */
export function focusMark(el, root) {
  const mark = { root, tag: el.tagName, cls: el.className, name: nameOf(el) };
  mark.nth = sameKind(root, mark).indexOf(el);
  return mark;
}

/** The same control, or the one that took its place: after a row is deleted, that is the next row's. */
function successor(mark) {
  const list = sameKind(mark.root, mark);
  const named = list.filter(el => nameOf(el) === mark.name);
  return named.length === 1 ? named[0] : list[mark.nth] || list[list.length - 1] || null;
}

let waiting = null; // a mark whose control was not there yet when it was looked for
const main = () => document.getElementById('main');
const isAdrift = el => !el || el === document.body || el === main();
document.addEventListener('focusin', event => { if (!isAdrift(event.target)) waiting = null; });

/** Focus what `mark` describes. While it is not there (its list is still loading), the page's main part holds the focus. */
export function focusAgain(mark) {
  const el = mark.root.isConnected && successor(mark);
  if (el) { el.focus({ preventScroll: true }); return; }
  waiting = mark;
  main().focus({ preventScroll: true });
}

/** A new page starts at its top: nothing of the page before is looked for. */
export function focusPage() {
  waiting = null;
  main().focus({ preventScroll: true });
}

export function replace(el, ...children) {
  const active = document.activeElement;
  const mark = el !== active && el.contains(active) ? focusMark(active, el) : null;
  el.replaceChildren();
  add(el, children);
  if (mark) focusAgain(mark);
  else if (waiting && isAdrift(document.activeElement) && (waiting.root === el || waiting.root.contains(el))) focusAgain(waiting);
  return el;
}

const SVG = 'http://www.w3.org/2000/svg';

/** svg('rect', { x: 0, class: 'c-bar' }) */
export function svg(tag, attrs, ...children) {
  const el = document.createElementNS(SVG, tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === null || value === undefined || value === false) continue;
    if (key === 'text') el.textContent = value;
    else if (key.startsWith('on')) el.addEventListener(key.slice(2), value);
    else el.setAttribute(key, value);
  }
  add(el, children);
  return el;
}

// 20×20 stroke icons, drawn for this app. Each entry is one or more path "d" strings.
const ICONS = {
  plus: ['M10 4v12M4 10h12'],
  close: ['M5 5l10 10M15 5L5 15'],
  left: ['M12.5 4.5L7 10l5.5 5.5'],
  right: ['M7.5 4.5L13 10l-5.5 5.5'],
  down: ['M4.5 7.5L10 13l5.5-5.5'],
  up: ['M4.5 12.5L10 7l5.5 5.5'],
  arrowUp: ['M10 16V4M5 9l5-5 5 5'],
  arrowDown: ['M10 4v12M5 11l5 5 5-5'],
  check: ['M4 10.5l4 4 8-9'],
  alert: ['M10 3l8 14H2L10 3z', 'M10 8v4M10 14.5v.5'],
  info: ['M10 18a8 8 0 100-16 8 8 0 000 16z', 'M10 9v5M10 6v.5'],
  search: ['M9 15A6 6 0 109 3a6 6 0 000 12z', 'M13.5 13.5L17 17'],
  filter: ['M3 5h14M6 10h8M8.5 15h3'],
  upload: ['M10 13V3M6 7l4-4 4 4', 'M3 13v3a1 1 0 001 1h12a1 1 0 001-1v-3'],
  download: ['M10 3v10M6 9l4 4 4-4', 'M3 13v3a1 1 0 001 1h12a1 1 0 001-1v-3'],
  camera: ['M3 7a1 1 0 011-1h2.5l1-2h5l1 2H16a1 1 0 011 1v8a1 1 0 01-1 1H4a1 1 0 01-1-1V7z', 'M10 13.5a2.5 2.5 0 100-5 2.5 2.5 0 000 5z'],
  file: ['M5 2h7l4 4v11a1 1 0 01-1 1H5a1 1 0 01-1-1V3a1 1 0 011-1z', 'M12 2v4h4'],
  trash: ['M4 6h12M8 6V4h4v2M6 6l.7 10a1 1 0 001 1h4.6a1 1 0 001-1L14 6'],
  edit: ['M4 16l1-4 8.5-8.5a1.4 1.4 0 012 0l1 1a1.4 1.4 0 010 2L8 15l-4 1z'],
  lock: ['M5 9h10v8H5V9z', 'M7 9V6.5a3 3 0 016 0V9'],
  users: ['M7.5 9a3 3 0 100-6 3 3 0 000 6z', 'M2 17c0-3 2.5-5 5.5-5s5.5 2 5.5 5', 'M13.5 9a2.5 2.5 0 000-5M15 12.3c1.8.6 3 2.3 3 4.7'],
  copy: ['M7 7h9v10H7V7z', 'M4 13V3h9'],
  external: ['M8 4H4v12h12v-4', 'M11 3h6v6M17 3l-8 8'],
  zoomIn: ['M9 15A6 6 0 109 3a6 6 0 000 12z', 'M13.5 13.5L17 17M9 6.5v5M6.5 9h5'],
  zoomOut: ['M9 15A6 6 0 109 3a6 6 0 000 12z', 'M13.5 13.5L17 17M6.5 9h5'],
  pause: ['M7 4v12M13 4v12'],
  play: ['M6 4l10 6-10 6V4z'],
  skip: ['M4 4l8 6-8 6V4zM15 4v12'],
  repeat: ['M4 9V7a2 2 0 012-2h9M12 2l3 3-3 3', 'M16 11v2a2 2 0 01-2 2H5M8 18l-3-3 3-3'],
  slip: ['M5 2v16l2-1.5 1.5 1.5L10 16.5 11.5 18l1.5-1.5L15 18V2H5z', 'M8 6h4M8 9.5h4'],
  briefcase: ['M3 7h14v9H3V7z', 'M7 7V4.5h6V7'],
  more: ['M4.5 10h.01M10 10h.01M15.5 10h.01'],
  undo: ['M4 8h8a4 4 0 010 8H8', 'M7 5L4 8l3 3'],
  sun: ['M10 13.5a3.5 3.5 0 100-7 3.5 3.5 0 000 7z', 'M10 2v1.5M10 16.5V18M2 10h1.5M16.5 10H18M4.3 4.3l1.1 1.1M14.6 14.6l1.1 1.1M4.3 15.7l1.1-1.1M14.6 5.4l1.1-1.1'],
};

export function icon(name, { size = 20, label } = {}) {
  const el = svg('svg', {
    width: size, height: size, viewBox: '0 0 20 20', fill: 'none', stroke: 'currentColor',
    'stroke-width': 1.7, 'stroke-linecap': 'round', 'stroke-linejoin': 'round',
    ...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': 'true' }),
  });
  for (const d of ICONS[name] || []) el.append(svg('path', { d }));
  return el;
}

let ids = 0;
export const uid = (prefix = 'id') => `${prefix}-${++ids}`;
