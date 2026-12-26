// A period as the address holds it: month=2026-12, week=this|last, year=2026,
// taxyear=2027, from=…&to=…, or nothing at all ("all time" on lists).

import { h, icon } from './dom.js';
import { app } from './store.js';
import { addDays, formatDay, isYmd, monthName, shiftMonth, taxYearOf } from './dates.js';
import { field } from './ui.js';

const KEYS = ['month', 'week', 'year', 'taxyear', 'from', 'to'];

/** Read a period from the address. `fallback` is used when it names none: 'month' or 'all'. */
export function readPeriod(params, fallback = 'month') {
  if (params.get('from') || params.get('to')) {
    return { kind: 'custom', from: isYmd(params.get('from')) ? params.get('from') : '', to: isYmd(params.get('to')) ? params.get('to') : '' };
  }
  if (params.get('taxyear')) return { kind: 'taxyear', taxyear: Number(params.get('taxyear')) || taxYearOf(app.today) };
  if (params.get('year')) return { kind: 'year', year: Number(params.get('year')) || Number(app.today.slice(0, 4)) };
  if (params.get('week')) return { kind: 'week', week: params.get('week') === 'last' ? 'last' : 'this' };
  if (/^\d{4}-\d{2}$/.test(params.get('month') || '')) return { kind: 'month', month: params.get('month') };
  return fallback === 'all' ? { kind: 'all' } : { kind: 'month', month: app.today.slice(0, 7) };
}

/** The period as query values, for the API and for links. */
export function periodQuery(p) {
  if (p.kind === 'month') return { month: p.month };
  if (p.kind === 'week') return { week: p.week };
  if (p.kind === 'year') return { year: p.year };
  if (p.kind === 'taxyear') return { taxyear: p.taxyear };
  if (p.kind === 'custom') return { from: p.from, to: p.to };
  return {};
}

export function periodLabel(p) {
  if (p.kind === 'month') return monthName(p.month);
  if (p.kind === 'week') return p.week === 'last' ? 'Last week' : 'This week';
  if (p.kind === 'year') return String(p.year);
  if (p.kind === 'taxyear') return `${p.taxyear} tax year`;
  if (p.kind === 'custom') return `${p.from ? formatDay(p.from) : 'Start'} – ${p.to ? formatDay(p.to) : 'today'}`;
  return 'All time';
}

/** Put a period into a URL's query, replacing whichever one was there. */
export function setPeriod(params, p) {
  for (const key of KEYS) params.delete(key);
  for (const [key, value] of Object.entries(periodQuery(p))) if (value) params.set(key, value);
  return params;
}

function step(p, n) {
  if (p.kind === 'month') return { ...p, month: shiftMonth(p.month, n) };
  if (p.kind === 'week') return { ...p, week: n < 0 ? 'last' : 'this' };
  if (p.kind === 'year') return { ...p, year: p.year + n };
  if (p.kind === 'taxyear') return { ...p, taxyear: p.taxyear + n };
  return p;
}

function canStep(p, n) {
  const today = app.today;
  if (p.kind === 'month') return n < 0 ? p.month > '2000-01' : p.month < today.slice(0, 7);
  if (p.kind === 'week') return n < 0 ? p.week === 'this' : p.week === 'last';
  if (p.kind === 'year') return n < 0 ? p.year > 2000 : p.year < Number(today.slice(0, 4));
  if (p.kind === 'taxyear') return n < 0 ? p.taxyear > 2000 : p.taxyear < taxYearOf(today);
  return false;
}

const startOf = kind => ({
  month: { kind, month: app.today.slice(0, 7) }, week: { kind, week: 'this' }, year: { kind, year: Number(app.today.slice(0, 4)) },
  taxyear: { kind, taxyear: taxYearOf(app.today) }, custom: { kind, from: addDays(app.today, -29), to: app.today }, all: { kind },
}[kind]);

const KIND_LABELS = { month: 'Month', week: 'Week', year: 'Year', taxyear: 'Tax year', custom: 'Own dates', all: 'All time' };

/**
 * The period switcher: what kind of period, back and forward, and two dates for an own range.
 * @param {(p) => void} onChange
 */
export function periodPicker(p, onChange, { kinds = ['month', 'week', 'year', 'taxyear', 'custom'] } = {}) {
  const kind = h('select', { class: 'input', 'aria-label': 'Kind of period', onchange: () => onChange(startOf(kind.value)) },
    kinds.map(k => h('option', { value: k, text: KIND_LABELS[k], selected: k === p.kind })));
  const arrow = (n, label, glyph) => h('button', {
    type: 'button', class: 'icon-btn outlined', 'aria-label': label, 'aria-disabled': canStep(p, n) ? null : 'true',
    onclick: () => { if (canStep(p, n)) onChange(step(p, n)); },
  }, icon(glyph));
  const stepper = p.kind !== 'custom' && p.kind !== 'all' && h('div', { class: 'period-step' },
    arrow(-1, `Earlier: ${periodLabel(step(p, -1))}`, 'left'),
    h('span', { class: 'period-label', 'aria-live': 'polite', text: periodLabel(p) }),
    arrow(1, `Later: ${periodLabel(step(p, 1))}`, 'right'));

  let range = null;
  if (p.kind === 'custom') {
    const from = field({ label: 'From', type: 'date', value: p.from, attrs: { max: app.today } });
    const to = field({ label: 'To', type: 'date', value: p.to, validate: v => (from.value && v < from.value ? 'The last day cannot be before the first.' : null) });
    const apply = () => {
      if (!to.check()) return;
      onChange({ kind: 'custom', from: from.value, to: to.value || app.today });
    };
    from.input.addEventListener('change', apply);
    to.input.addEventListener('change', apply);
    range = h('div', { class: 'period-range' }, from, to);
  }
  return h('div', { class: 'period', role: 'group', 'aria-label': 'Period' }, h('div', { class: 'period-kind' }, kind), stepper, range);
}
