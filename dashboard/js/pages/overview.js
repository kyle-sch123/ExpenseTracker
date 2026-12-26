// Overview: how am I doing, and does anything need me?

import { h, icon, replace } from '../dom.js';
import { api } from '../api.js';
import { app, category } from '../store.js';
import { aboutHome, money, moneyShort, plural, rands } from '../format.js';
import { addDays, daysInMonth, diffDays, formatDay, monthName, relativeDay, weekday } from '../dates.js';
import { link, navigate } from '../router.js';
import { periodLabel, periodPicker, periodQuery, readPeriod } from '../period.js';
import { bar, columnChart, heatmap, lineChart } from '../charts.js';
import { empty, loadInto, segmented, skeletonCards } from '../ui.js';
import { holds } from './accounts.js';

let body;

export function show(root, url, { fresh }) {
  const period = readPeriod(url.searchParams);
  const view = app.household && url.searchParams.get('view') === 'me' ? 'me' : 'all';
  const go = (p, v = view) => navigate(link('/', { ...periodQuery(p), view: v === 'me' ? 'me' : '' }));

  if (fresh || !body?.isConnected) {
    body = h('div', { class: 'stack' });
    replace(root, h('div', { class: 'stack' }, h('div', { id: 'overview-head' }), body));
  }
  replace(root.querySelector('#overview-head'), h('div', { class: 'page-head' },
    h('div', null, h('h1', { class: 'page-title', text: greeting() })),
    h('div', { class: 'row' },
      app.household && segmented({ label: 'Whose spending', value: view, options: [['all', 'Everyone'], ['me', 'Just me']], onChange: v => go(period, v) }),
      h('a', { class: 'btn btn-primary', href: '/transactions?new=expense' }, icon('plus', { size: 18 }), 'Add'))),
    periodPicker(period, go));

  loadInto(body, () => api('/overview', { query: { ...periodQuery(period), view } }), data => render(data, period, view),
    { skeleton: () => h('div', { class: 'stack' }, h('div', { class: 'skel-card hero-skel' }), skeletonCards(3)) });
}

const greeting = () => (app.me.name ? `${app.me.name}’s money` : 'Your money');

/** Links from a figure to the entries behind it keep the period and whose spending is shown. */
function entriesLink(period, view, extra = {}) {
  return link('/transactions', { ...periodQuery(period), view: view === 'me' ? 'me' : '', ...extra });
}

function render(data, period, view) {
  const { totals } = data;
  const nothing = !totals.count && !totals.income;
  const never = nothing && data.trend.every(m => !m.spent && !m.income);
  const to = extra => entriesLink(period, view, extra);

  if (never) {
    return [h('div', { class: 'card' }, empty({
      title: 'Nothing logged yet',
      text: 'Send the bot a message on WhatsApp, such as “coffee 35”, or a photo of a slip. You can also add an expense here, or bring in a bank statement.',
      actions: [
        h('a', { class: 'btn btn-primary', href: '/transactions?new=expense', text: 'Add an expense' }),
        h('a', { class: 'btn', href: '/transactions?import=1', text: 'Import a statement' }),
      ],
    })), needsYou(data)];
  }

  return [
    needsYou(data),
    hero(data, period, to),
    app.accounts.length > 0 && have(),
    // What to act on comes straight after the headline figure; on a phone that is one thumb-scroll away.
    h('div', { class: 'grid grid-fit' }, data.left && leftToSpend(data.left), budgets(data.budgets, period), upcoming(data.upcoming)),
    h('div', { class: 'grid grid-main' },
      h('div', { class: 'stack' }, throughThePeriod(data, period), categories(data, to), trend(data.trend, period, view)),
      h('div', { class: 'stack' },
        data.insights.length > 0 && insights(data.insights),
        rankList('Top shops', data.byMerchant, m => to({ merchant: m.label, type: 'expense' })),
        app.household && view === 'all' && data.byMember.length > 0 && rankList('Who spent what', data.byMember, m => to({ member: m.key, type: 'expense' })),
        rankList('How it was paid', data.byPayment.filter(p => p.key !== 'Not set'), p => to({ payment: p.key, type: 'expense' }),
          data.byPayment.find(p => p.key === 'Not set') && `${money(data.byPayment.find(p => p.key === 'Not set').total)} has no payment method.`))),
    calendar(view),
  ];
}

// ── What needs attention ─────────────────────────────────────────────────────

function needsYou(data) {
  const overdue = data.upcoming.filter(b => b.overdue);
  const over = data.budgets.filter(b => b.remaining < 0);
  const items = [
    app.review > 0 && h('a', { class: 'needs-item', href: '/transactions?review=true' }, icon('alert', { size: 18 }),
      h('span', { text: `${plural(app.review, 'entry', 'entries')} to check` }), icon('right', { size: 16 })),
    overdue.length > 0 && h('a', { class: 'needs-item', href: `/plan?tab=${overdue.every(b => b.type === 'card') ? 'accounts' : 'bills'}` }, icon('alert', { size: 18 }),
      h('span', { text: overdue.length === 1 ? `${overdue[0].merchant} is overdue` : `${overdue.length} bills are overdue` }), icon('right', { size: 16 })),
    over.length > 0 && h('a', { class: 'needs-item', href: '/plan?tab=budgets' }, icon('alert', { size: 18 }),
      h('span', { text: over.length === 1 ? `${over[0].label} is over budget` : `${over.length} budgets are over` }), icon('right', { size: 16 })),
  ].filter(Boolean);
  if (!items.length) return null;
  return h('section', { class: 'needs', 'aria-label': 'Needs your attention' }, items);
}

// ── The headline ─────────────────────────────────────────────────────────────

function hero(data, period, to) {
  const { totals, previous, forecast } = data;
  const diff = Math.round((totals.spent - previous.spent) * 100) / 100;
  const against = previous.partial
    ? { month: 'by this day last month', week: 'by this day last week', year: 'by this day last year', taxyear: 'by this day the tax year before' }[period.kind] || 'in the same number of days before'
    : { month: 'the month before', week: 'the week before', year: 'the year before', taxyear: 'the tax year before' }[period.kind] || 'the same number of days before';
  const spentIn = /^(This|Last) /.test(periodLabel(period)) ? `Spent ${periodLabel(period).toLowerCase()}` : `Spent in ${periodLabel(period)}`;
  const compare = previous.spent <= 0
    ? (totals.spent > 0 ? h('p', { class: 'muted hero-delta', text: `Nothing was logged ${against.replace(/^by this day /, 'by this day ').replace(/^the /, 'in the ')} to compare with.` }) : null)
    : h('p', { class: `delta hero-delta ${diff > 0 ? 'is-bad' : diff < 0 ? 'is-good' : ''}` },
      diff !== 0 && icon(diff > 0 ? 'arrowUp' : 'arrowDown', { size: 16 }),
      h('span', { text: diff === 0 ? `The same as ${against}` : `${money(Math.abs(diff))} ${diff > 0 ? 'more' : 'less'} than ${against}` }),
      h('span', { class: 'muted', text: `(${money(previous.spent)})` }));

  const small = (label, value, href, note) => h('div', { class: 'stat' },
    h('span', { class: 'stat-label', text: label }),
    href ? h('a', { class: 'stat-value num', href, text: value }) : h('span', { class: 'stat-value num', text: value }),
    note && h('span', { class: 'stat-note', text: note }));

  return h('section', { class: 'card hero', 'aria-label': `Spending in ${periodLabel(period)}` },
    h('div', { class: 'hero-main' },
      h('p', { class: 'stat-label', text: spentIn }),
      h('a', { class: 'hero-figure num', href: to({ type: 'expense' }), text: money(totals.spent) }),
      compare,
      totals.getBack > 0 && h('p', { class: 'muted' }, `${money(totals.getBack)} more was paid, but others pay that back, so it is not counted. `, h('a', { href: '/plan?tab=owed', text: 'Who owes what' })),
      forecast && h('p', { class: 'muted' }, 'Heading for ', h('strong', { text: rands(forecast.projected) }), ' by month end',
        h('span', { class: 'small', text: ` (${rands(forecast.comingBills)} in bills to come, then about ${rands(forecast.perDay)} a day)` }), '.')),
    h('hr', { class: 'till' }),
    h('div', { class: 'stat-row' },
      small('Money in', money(totals.income), totals.income ? to({ type: 'income' }) : null),
      small(totals.net < 0 ? 'Short by' : 'Money in less spending', money(Math.abs(totals.net)), null, totals.net < 0 ? 'Money in so far, less what was spent so far' : null),
      small('Expenses', totals.count.toLocaleString('en-US'), to({ type: 'expense' }), totals.count ? `${money(totals.average)} on average` : null),
      totals.business > 0 && small('For business', money(totals.business), to({ business: 'true' }), totals.businessVat > 0 ? `VAT on these slips ${money(totals.businessVat)}` : null)));
}

/** What the person's accounts hold right now, whatever period is shown. Filled in when it arrives; the page does not wait for it. */
function have() {
  const box = h('section', { class: 'card have', 'aria-label': 'Your accounts', hidden: true });
  api('/accounts').then(data => {
    if (!data.accounts.length) return;
    const sum = sign => data.accounts.reduce((n, a) => n + Math.max(0, sign * a.current), 0);
    box.hidden = false;
    replace(box,
      h('p', null, h('span', { class: 'muted', text: 'You have ' }), h('strong', { class: 'num', text: money(sum(1)) }),
        sum(-1) > 0 && [h('span', { class: 'muted', text: ' and owe ' }), h('strong', { class: 'num', text: money(sum(-1)) })],
        app.household && h('span', { class: 'muted small', text: ' (yours only)' })),
      h('ul', { class: 'have-list' }, data.accounts.map(a => h('li', null, `${a.name} `, h('span', { class: 'num', text: holds(data, a) })))),
      h('a', { href: '/plan?tab=accounts', text: 'Accounts' }));
  }).catch(() => {}); // the Accounts tab shows the failure; here it is only a summary
  return box;
}

function leftToSpend(left) {
  if (!left.hasIncome) {
    return h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Left to spend' })),
      h('p', { class: 'muted', text: 'Add your monthly income to see what is left after bills and savings.' }),
      h('p', null, h('a', { href: '/settings#income', text: 'Add income in Settings' })));
  }
  const line = (label, value, sign) => h('div', { class: 'spread sum-line' }, h('span', { class: 'muted', text: label }), h('span', { class: 'num', text: `${sign}${money(value)}` }));
  // Short because of goals is a choice (amber); short without them is not (red).
  const { room } = left;
  const state = left.left >= 0
    ? { title: 'Left to spend', figure: left.left, tone: '', text: left.left > 0 ? `${money(left.perDay)} a day for ${plural(left.daysLeft, 'day')}, today included` : 'Income is used up for this month.' }
    : room >= 0
      ? { title: 'Not enough for your goals', figure: -left.left, tone: 'is-warn', text: `${money(room)} is left, and your goals ask for ${money(left.forGoals)} this month.` }
      : { title: 'Over your income', figure: -room, tone: 'is-bad', text: `Your income for the month does not cover what you spent and the bills still to come.${left.forGoals > 0 ? ` Your goals (${money(left.forGoals)}) come on top.` : ''}` };
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: state.title })),
    h('p', { class: `figure num ${state.tone}`, text: money(state.figure) }),
    h('p', { class: 'muted', text: state.text }),
    h('details', { class: 'sum' }, h('summary', { text: 'How this is worked out' }),
      line('Income this month', left.expected, ''),
      line('Spent by you', left.spent, '− '),
      line('Bills still to come', left.comingBills, '− '),
      left.forGoals > 0 && [
        h('hr', { class: 'till' }),
        h('div', { class: 'spread sum-line' }, h('span', { text: 'Left before goals' }), h('span', { class: 'num', text: money(room) })),
        line('Set aside for goals', left.forGoals, '− '),
      ],
      h('hr', { class: 'till' }),
      h('div', { class: 'spread sum-line strong' }, h('span', { text: 'Left' }), h('span', { class: 'num', text: money(left.left) })),
      app.household && h('p', { class: 'small muted', text: 'This is your own money only, not the household’s.' })));
}

// ── Spending through the period ──────────────────────────────────────────────

function throughThePeriod(data, period) {
  const { from, to } = data.period;
  const length = diffDays(to, from) + 1;
  const isMonth = period.kind === 'month';
  const lastDay = app.today < to ? app.today : to;
  let running = 0;
  const current = Array.from({ length }, (_, i) => {
    const day = addDays(from, i);
    running += data.days[day] || 0;
    return day > lastDay ? null : Math.round(running * 100) / 100;
  });
  const labels = Array.from({ length }, (_, i) => formatDay(addDays(from, i), { today: app.today, weekday: length <= 31 }));
  const series = [{ name: periodLabel(period), key: 'key', line: 'c-line', dot: 'c-dot', area: true, values: current }];
  const legend = [h('span', null, h('i', { class: 'key' }), periodLabel(period))];

  const previousKeys = Object.keys(data.previousDays).sort();
  if (isMonth && previousKeys.length) {
    const previousMonth = previousKeys[0].slice(0, 7);
    // The month before is drawn in full, so the line ends on its own last day.
    const lastKnown = daysInMonth(Number(previousMonth.slice(0, 4)), Number(previousMonth.slice(5)));
    let sum = 0;
    series.unshift({
      name: monthName(previousMonth), key: 'key key-context', line: 'c-line-context', dot: 'c-dot-context',
      values: Array.from({ length }, (_, i) => {
        sum += data.previousDays[`${previousMonth}-${String(i + 1).padStart(2, '0')}`] || 0;
        return i + 1 > lastKnown ? null : Math.round(sum * 100) / 100;
      }),
    });
    legend.push(h('span', null, h('i', { class: 'key key-context' }), monthName(previousMonth)));
  }
  if (data.forecast && lastDay < to) {
    const start = diffDays(lastDay, from);
    const steps = length - 1 - start;
    series.push({
      name: 'On this course', key: 'key key-plan', line: 'c-line-plan', dot: 'c-dot',
      values: Array.from({ length }, (_, i) => (i < start ? null : Math.round((data.forecast.spent + (data.forecast.projected - data.forecast.spent) * (i - start) / steps) * 100) / 100)),
      tip: i => (i === start ? null : 'On this course'),
    });
    legend.push(h('span', null, h('i', { class: 'key key-plan' }), 'On this course'));
  }
  const total = isMonth && data.budgets.find(b => b.category === 'total');
  if (total) legend.push(h('span', null, h('i', { class: 'key key-ref' }), `Budget ${rands(total.limit)}`));
  const ticks = length <= 7
    ? labels.map((label, index) => ({ index, label: label.split(/\s/)[0] }))
    : [0, Math.round((length - 1) / 2), length - 1].map(index => ({ index, label: formatDay(addDays(from, index), { today: app.today }) }));

  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: isMonth ? 'Through the month' : 'Through the period' })),
    data.totals.count === 0
      ? h('p', { class: 'muted', text: `No spending in ${periodLabel(period)}.` })
      : [lineChart({
        series, labels, ticks, format: money, formatAxis: moneyShort,
        reference: total ? { value: total.limit, label: `Budget ${rands(total.limit)}` } : null,
        summary: `Running total of spending in ${periodLabel(period)}: ${money(data.totals.spent)} so far${data.previous.spent ? `, against ${money(data.previous.spent)} ${data.previous.partial ? 'by the same day' : ''} in the period before` : ''}.`,
      }), h('div', { class: 'legend' }, legend)]);
}

// ── Categories ───────────────────────────────────────────────────────────────

function categories(data, to) {
  const rows = data.byCategory;
  const largest = rows[0]?.total || 1;
  const list = h('ul', { class: 'list' });
  const row = c => {
    const cat = category(c.key);
    const change = Math.round(c.total - c.previous);
    return h('li', null, h('a', { class: 'list-row cat-row', href: to({ category: c.key, type: 'expense' }) },
      h('span', { class: 'emoji', 'aria-hidden': 'true', text: cat.emoji }),
      h('span', { class: 'list-main' },
        h('span', { class: 'spread' }, h('span', { class: 'list-title', text: cat.label }), h('span', { class: 'num', text: money(c.total) })),
        bar(c.total / largest, { thin: true }),
        h('span', { class: 'spread small' },
          h('span', { class: 'muted', text: `${c.share}% · ${plural(c.count, 'expense')}` }),
          c.previous > 0 && change !== 0
            ? h('span', { class: `delta ${change > 0 ? 'is-bad' : 'is-good'}` }, icon(change > 0 ? 'arrowUp' : 'arrowDown', { size: 14 }), `${rands(Math.abs(change))} ${change > 0 ? 'more' : 'less'}`)
            : c.previous === 0 ? h('span', { class: 'muted', text: 'New' }) : h('span', { class: 'muted', text: 'No change' })))));
  };
  const first = rows.slice(0, 7);
  const rest = rows.slice(7);
  list.append(...first.map(row));
  const more = rest.length > 0 && h('button', {
    type: 'button', class: 'btn btn-quiet', text: `Show ${plural(rest.length, 'more category', 'more categories')}`,
    onclick: () => { list.append(...rest.map(row)); more.remove(); list.children[7].querySelector('a').focus(); },
  });
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Where it went' }), h('span', { class: 'small muted', text: 'Change against the period before' })),
    rows.length ? [list, more] : h('p', { class: 'muted', text: 'No spending in this period.' }));
}

function rankList(title, rows, hrefOf, footnote) {
  if (!rows.length) return null;
  const largest = rows[0].total || 1;
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: title })),
    h('ul', { class: 'rank' }, rows.slice(0, 6).map(r => h('li', null, h('a', { class: 'rank-row', href: hrefOf(r) },
      h('span', { class: 'spread' }, h('span', { class: 'clip', text: r.label }), h('span', { class: 'num', text: money(r.total) })),
      bar(r.total / largest, { thin: true, state: 'quiet' }),
      h('span', { class: 'small muted', text: `${r.share}% · ${plural(r.count, 'expense')}` }))))),
    footnote && h('p', { class: 'small muted', text: footnote }));
}

// ── Side column ──────────────────────────────────────────────────────────────

function insights(notes) {
  const glyph = { up: 'arrowUp', down: 'arrowDown', subscriptions: 'repeat' };
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Worth knowing' })),
    h('ul', { class: 'stack-sm' }, notes.map(n => h('li', { class: 'insight' }, icon(glyph[n.kind] || 'info', { size: 18 }), h('span', { text: n.text })))));
}

function budgets(list, period) {
  if (period.kind !== 'month') return null;
  const href = link('/plan', { tab: 'budgets', month: period.month === app.today.slice(0, 7) ? '' : period.month });
  if (!list.length) {
    return h('section', { class: 'card' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Budgets' })),
      h('p', { class: 'muted', text: 'Set a limit for the month, or per category, and see early when it runs tight.' }),
      h('p', null, h('a', { href: '/plan?tab=budgets&new=1', text: 'Set a budget' })));
  }
  // Those that need a look come first: over, close to the limit, or ahead of an even pace.
  const risky = list.filter(b => b.percent >= 80 || b.spent > b.expected * 1.1);
  const shown = (risky.length ? risky : list).slice(0, 4);
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: risky.length ? 'Budgets to watch' : 'Budgets' }), h('a', { href, text: `All ${list.length}` })),
    h('ul', { class: 'stack' }, shown.map(b => h('li', { class: 'stack-sm' },
      h('div', { class: 'spread' }, h('span', { text: b.label }), budgetBadge(b)),
      bar(b.spent / (b.limit || 1), { state: b.remaining < 0 ? 'over' : b.percent >= 80 ? 'near' : null, mark: b.daysLeft > 0 ? b.expected / (b.limit || 1) : undefined }),
      h('div', { class: 'small muted num', text: `${rands(b.spent)} of ${rands(b.limit)}` })))),
    !risky.length && h('p', { class: 'small muted', text: 'All within their limits.' }));
}

export function budgetBadge(b) {
  if (b.remaining < 0) return h('span', { class: 'badge badge-danger' }, icon('alert', { size: 13 }), `Over by ${rands(-b.remaining)}`);
  if (b.percent >= 80) return h('span', { class: 'badge badge-warn' }, icon('alert', { size: 13 }), `${b.percent}% used`);
  if (b.daysLeft > 0 && b.spent > b.expected * 1.1) return h('span', { class: 'badge badge-warn' }, icon('arrowUp', { size: 13 }), 'Ahead of pace');
  return h('span', { class: 'badge badge-good' }, icon('check', { size: 13 }), `${rands(b.remaining)} left`);
}

function upcoming(list) {
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Coming up' }), h('a', { href: '/plan?tab=bills', text: 'All bills' })),
    list.length
      ? h('ul', { class: 'list' }, list.slice(0, 4).map(b => h('li', { class: 'list-row' },
        h('span', { class: 'emoji', 'aria-hidden': 'true', text: b.type === 'card' ? '💳' : category(b.category).emoji }),
        h('span', { class: 'list-main' }, b.type === 'card' ? h('a', { class: 'list-title', href: '/plan?tab=accounts', text: b.merchant }) : h('span', { class: 'list-title', text: b.merchant }),
          h('span', { class: 'list-sub' }, b.overdue
            ? h('span', { class: 'badge badge-danger' }, icon('alert', { size: 13 }), `Overdue since ${formatDay(b.date, { today: app.today })}`)
            : relativeDay(b.date, app.today))),
        h('span', { class: 'list-end' }, h('span', { class: 'num', text: `${b.type === 'income' ? '+' : ''}${money(b.amount, b.currency)}` }), aboutHome(b)))))
      : h('p', { class: 'muted' }, 'No bills in the next month. ', h('a', { href: '/plan?tab=bills&new=1', text: 'Add a bill' }), ' to be reminded before it is due.'));
}

// ── Trend and calendar ───────────────────────────────────────────────────────

function trend(months, period, view) {
  const shown = period.kind === 'month' ? period.month : null;
  return h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'Month by month' })),
    columnChart({
      formatAxis: moneyShort,
      onOpen: navigate,
      bars: months.map(m => ({
        label: m.label, value: m.spent, mark: m.income, current: m.month === shown,
        href: link('/', { month: m.month, view: view === 'me' ? 'me' : '' }),
        // Starts with the label under the bar, so that saying what is seen ("Jul") reaches it.
        title: `${m.label} ${m.month.slice(0, 4)}: spent ${money(m.spent)}, money in ${money(m.income)}. Open this month.`,
        tip: () => [h('strong', { text: monthName(m.month) }),
          h('div', { class: 'tip-row' }, h('span', { text: 'Spent' }), h('strong', { class: 'num', text: money(m.spent) })),
          h('div', { class: 'tip-row' }, h('span', { text: 'Money in' }), h('strong', { class: 'num', text: money(m.income) }))],
      })),
    }),
    h('div', { class: 'legend' }, h('span', null, h('i', { class: 'key-box' }), 'Spent'), h('span', null, h('i', { class: 'key-income' }), 'Money in')));
}

function calendar(view) {
  const region = h('div');
  const section = h('section', { class: 'card' },
    h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: 'The past year, day by day' })), region);
  loadInto(region, () => api('/calendar', { query: { view } }), data => {
    const amounts = Object.values(data.days).filter(v => v > 0).sort((a, b) => a - b);
    if (!amounts.length) return h('p', { class: 'muted', text: 'Days with spending will show here.' });
    // Four steps with the same number of days in each, so one big day does not wash out the rest.
    const cut = q => amounts[Math.min(amounts.length - 1, Math.floor(amounts.length * q))];
    const cuts = [cut(0.25), cut(0.5), cut(0.75)];
    const days = [];
    const monthLabels = new Map();
    for (let day = data.from; day <= data.to; day = addDays(day, 1)) {
      const amount = data.days[day] || 0;
      days.push({
        ymd: day, weekdayIndex: (weekday(day) + 6) % 7, level: amount <= 0 ? 0 : 1 + cuts.filter(c => amount > c).length,
        title: `${formatDay(day, { weekday: true })}: ${amount > 0 ? money(amount) : 'no spending'}`,
      });
      if (day.endsWith('-01')) monthLabels.set(day.slice(0, 7), monthName(day.slice(0, 7), { short: true }).split(' ')[0]);
    }
    return [
      heatmap({ days, monthLabels, onOpen: day => navigate(link('/transactions', { from: day.ymd, to: day.ymd, type: 'expense', view: view === 'me' ? 'me' : '' })) }),
      h('div', { class: 'spread small muted' },
        h('span', { text: matchMedia('(pointer: coarse)').matches ? 'Tap a day to see what was spent. Swipe sideways for earlier months.' : 'Choose a day to see what was spent.' }),
        h('div', { class: 'heat-legend', 'aria-hidden': 'true' }, 'Less', [0, 1, 2, 3, 4].map(n => h('i', { class: `sw-${n}` })), 'More')),
    ];
  }, { skeleton: () => h('div', { class: 'skel hm-skel' }) });
  return section;
}
