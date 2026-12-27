// Plan: budgets, bills, savings goals, accounts and who owes whom. Each is a tab with its own address.

import { h, icon, replace } from '../dom.js';
import { api } from '../api.js';
import { confirmDelete } from '../deleted.js';
import { app, category, categoriesOf } from '../store.js';
import { aboutHome, billText, currencyOptions, isOnce, money, parseAmount, plural, rands, rhythm } from '../format.js';
import { dueText, formatDay, monthName, shiftMonth } from '../dates.js';
import { suggestNames } from '../people.js';
import { link } from '../router.js';
import { bar } from '../charts.js';
import { actionButton, checkbox, confirmDialog, empty, field, formDialog, loadInto, skeletonRows, toast } from '../ui.js';
import { download } from '../download.js';
import { budgetBadge } from './overview.js';
import { accounts } from './accounts.js';

const TABS = [['budgets', 'Budgets'], ['bills', 'Bills'], ['goals', 'Goals'], ['accounts', 'Accounts'], ['owed', 'Owed']];
const RENDER = { budgets, bills, goals, owed, accounts: url => accounts(region, url, openIfAsked) };
const RHYTHMS = ['weekly 1', 'weekly 2', 'weekly 4', 'monthly 1', 'monthly 2', 'monthly 3', 'monthly 6', 'yearly 1', 'yearly 2'];

let region;
let reload = () => {};

export function show(root, url) {
  const tab = TABS.some(([key]) => key === url.searchParams.get('tab')) ? url.searchParams.get('tab') : 'budgets';
  region = h('div', { class: 'stack' });
  replace(root,
    h('div', { class: 'page-head' }, h('div', null, h('h1', { class: 'page-title', text: 'Plan' }))),
    h('nav', { class: 'tabs', 'aria-label': 'Parts of the plan' }, TABS.map(([key, label]) => h('a', { href: link('/plan', { tab: key }), 'aria-current': key === tab ? 'page' : null, text: label }))),
    region);
  RENDER[tab](url);
}

const amountField = (label, value, extra = {}) => field({
  label, type: 'money', value: value ?? '', required: 'Enter an amount, for example 1500.',
  validate: v => (parseAmount(v) === null ? 'Use numbers only, for example 1500.' : parseAmount(v) <= 0 ? 'Enter an amount above zero.' : null), ...extra,
});

/** Opens the "add" form when the address asks for it (links from other pages do), then tidies the address. */
function openIfAsked(url, open) {
  if (!url.searchParams.get('new')) return;
  const clean = new URL(url);
  clean.searchParams.delete('new');
  history.replaceState(history.state, '', clean);
  open();
}

// ── Budgets ──────────────────────────────────────────────────────────────────

function budgets(url) {
  const thisMonth = app.today.slice(0, 7);
  const month = /^\d{4}-\d{2}$/.test(url.searchParams.get('month') || '') ? url.searchParams.get('month') : thisMonth;
  const to = m => link('/plan', { tab: 'budgets', month: m === thisMonth ? '' : m });
  let list = [];
  reload = () => loadInto(region, () => api('/budgets', { query: { month } }), data => {
    list = data.budgets;
    const head = h('div', { class: 'spread' },
      h('div', { class: 'period-step' },
        h('a', { class: 'icon-btn outlined', href: to(shiftMonth(month, -1)), 'aria-label': `Earlier: ${monthName(shiftMonth(month, -1))}` }, icon('left')),
        h('span', { class: 'period-label', text: monthName(month) }),
        month < thisMonth
          ? h('a', { class: 'icon-btn outlined', href: to(shiftMonth(month, 1)), 'aria-label': `Later: ${monthName(shiftMonth(month, 1))}` }, icon('right'))
          : h('span', { class: 'icon-btn outlined', 'aria-disabled': 'true', role: 'img', 'aria-label': 'This is the current month' }, icon('right'))),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => budgetForm() }, icon('plus', { size: 18 }), 'Set a budget'));
    if (!list.length) {
      return [head, h('div', { class: 'card' }, empty({
        title: 'No budgets yet',
        text: 'Set a limit for the whole month or for one category. You see how fast it is going, and the bot warns you at 80% and 100%.',
        actions: [h('button', { type: 'button', class: 'btn btn-primary', text: 'Set a budget', onclick: () => budgetForm() })],
      }))];
    }
    return [head, h('div', { class: 'grid grid-2' }, list.map(b => budgetCard(b, month)))];
  }, { skeleton: () => skeletonRows(4) });
  reload().then(() => openIfAsked(url, () => budgetForm()));

  function budgetCard(b, shownMonth) {
    const cat = category(b.category);
    const current = shownMonth === thisMonth;
    return h('article', { class: 'card stack' },
      h('div', { class: 'spread' },
        h('h2', { class: 'card-title row' }, h('span', { 'aria-hidden': 'true', text: cat.emoji }), b.label),
        budgetBadge(b)),
      h('div', { class: 'stack-sm' },
        bar(b.spent / (b.limit || 1), { state: b.remaining < 0 ? 'over' : b.percent >= 80 ? 'near' : null, mark: current ? b.expected / (b.limit || 1) : undefined }),
        h('div', { class: 'spread small' },
          h('span', null, h('strong', { class: 'num', text: money(b.spent) }), h('span', { class: 'muted', text: ` of ${money(b.limit)}` })),
          h('span', { class: 'muted num', text: `${b.percent}%` }))),
      h('ul', { class: 'small muted stack-sm' },
        current && b.remaining > 0 && h('li', { text: `${money(b.perDay)} a day for the ${plural(b.daysLeft, 'day')} left, today included.` }),
        current && h('li', null, 'The line on the bar is where even spending would be today: ', h('span', { class: 'num', text: rands(b.expected) }), '.'),
        (b.carried === 0 ? b.carries : b.rollover) && h('li', { text: b.carried === 0 ? 'Carries over: what is left moves to next month.' : b.carried > 0 ? `Includes ${money(b.carried)} carried over from earlier months.` : `${money(-b.carried)} overspent earlier was taken off this month.` }),
        app.household && h('li', { text: b.shared ? `Shared: everything ${app.household.name} logs counts.` : 'Yours only: only what you log counts.' })),
      h('div', { class: 'row' },
        h('a', { class: 'btn btn-quiet', href: link('/transactions', { month: shownMonth, type: 'expense', category: b.category === 'total' ? '' : b.category, view: b.shared ? '' : 'me' }), text: 'See the entries' }),
        h('button', { type: 'button', class: 'btn push', text: 'Change', onclick: () => budgetForm(b) }),
        h('button', {
          type: 'button', class: 'icon-btn', 'aria-label': `Remove the ${b.label} budget`, onclick: () => confirmDialog({
            title: `Remove the ${b.label} budget?`, text: `The limit of ${money(b.amount)} a month is removed${b.shared ? ' for everyone in the household' : ''}. Your entries stay as they are.`,
            confirm: 'Remove budget', work: () => api(`/budgets/${b.id}`, { method: 'DELETE' }),
          }).then(ok => { if (ok) { toast(`Removed the ${b.label} budget.`); reload(); } }),
        }, icon('trash', { size: 18 }))));
  }

  function budgetForm(b) {
    const taken = new Set(list.map(x => x.category));
    const choices = [['total', '💰 Total spending'], ...categoriesOf('expense').map(c => [c.key, `${c.emoji} ${c.label}`])];
    const cat = field({ label: 'For', type: 'select', value: b?.category || choices.find(([key]) => !taken.has(key))?.[0], options: choices, attrs: b ? { disabled: true } : {} });
    const amount = amountField('Limit per month', b?.amount);
    const rollover = checkbox({ label: 'Carry over to next month', hint: 'What is left is added to next month; overspending is taken off.', checked: b?.rollover });
    const shared = app.household && !b && checkbox({ label: `Share with ${app.household.name}`, hint: 'Everyone’s spending counts towards it. Unticked, it only counts yours.', checked: true });
    formDialog({
      title: b ? `Change the ${b.label} budget` : 'Set a budget', submitLabel: b ? 'Save changes' : 'Set budget',
      fields: [cat, amount], extra: h('div', null, rollover, shared),
      submit: async () => {
        await api('/budgets', { method: 'PUT', body: { category: cat.input.value, amount: parseAmount(amount.value), rollover: rollover.checked, shared: b ? b.shared : Boolean(shared?.checked) } });
        toast(b ? 'Budget changed.' : 'Budget set.');
        reload();
      },
    });
  }
}

// ── Bills ────────────────────────────────────────────────────────────────────

const readRhythm = key => { const [frequency, interval] = key.split(' '); return { frequency, interval: Number(interval) }; };
const ONCE = { frequency: 'monthly', interval: 1, remaining: 1 };

function bills(url) {
  reload = () => loadInto(region, () => api('/bills'), data => {
    const active = data.bills.filter(b => b.active);
    const done = data.bills.filter(b => !b.active && b.remaining === 0).sort((a, b) => (b.lastPaidAt || b.nextDue).localeCompare(a.lastPaidAt || a.nextDue));
    const paused = data.bills.filter(b => !b.active && b.remaining !== 0);
    const head = h('div', { class: 'spread' },
      h('div', null, h('p', { class: 'muted small', text: 'Bills and subscriptions per month' }), h('p', { class: 'figure num', text: money(data.perMonth) })),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => billForm() }, icon('plus', { size: 18 }), 'Add a bill'));
    if (!data.bills.length && !data.suggestions.length) {
      return [head, h('div', { class: 'card' }, empty({
        title: 'No bills yet', text: 'Add rent, debit orders and subscriptions. You see what is coming, get reminded before the due date, and each payment is matched when you log it.',
        actions: [h('button', { type: 'button', class: 'btn btn-primary', text: 'Add a bill', onclick: () => billForm() })],
      }))];
    }
    return [head,
      data.suggestions.length > 0 && h('section', { class: 'card stack' },
        h('h2', { class: 'card-title', text: 'These look like regular bills' }),
        h('ul', { class: 'list' }, data.suggestions.map(s => h('li', { class: 'list-row bill-row' },
          h('span', { class: 'emoji', 'aria-hidden': 'true', text: category(s.category).emoji }),
          h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: s.merchant }),
            h('span', { class: 'list-sub', text: `${money(s.amount, s.currency)} ${rhythm(s).toLowerCase()} · seen ${s.times} times` })),
          h('span', { class: 'row' },
            actionButton('Track it', async () => { await api('/bills/suggestions', { method: 'POST', body: { key: s.key, accept: true } }); toast(`${s.merchant} is now tracked.`); reload(); }),
            actionButton('Not a bill', async () => { await api('/bills/suggestions', { method: 'POST', body: { key: s.key, accept: false } }); reload(); }, { class: 'btn btn-quiet' })))))),
      h('div', { class: 'grid grid-main' },
        h('section', { class: 'card stack' }, h('h2', { class: 'card-title', text: 'Your bills' }),
          active.length ? h('ul', { class: 'list' }, active.map(billRow)) : h('p', { class: 'muted', text: 'Nothing is being tracked right now.' }),
          paused.length > 0 && [h('h3', { class: 'card-title muted', text: 'Paused' }), h('ul', { class: 'list' }, paused.map(billRow))],
          done.length > 0 && h('details', { class: 'fold' }, h('summary', null, h('span', { text: `Done (${done.length})` })), h('ul', { class: 'list' }, done.map(billRow)))),
        h('section', { class: 'card stack' }, h('h2', { class: 'card-title', text: 'The next two months' }),
          data.upcoming.length ? h('ol', { class: 'list' }, data.upcoming.map(u => h('li', { class: 'list-row' },
            h('span', { class: 'date-tile', 'aria-hidden': 'true' }, h('span', { class: 'num', text: String(Number(u.date.slice(8))) }), h('span', { text: formatDay(u.date).split(/\s/)[1] })),
            h('span', { class: 'list-main' }, u.type === 'card' ? h('a', { class: 'list-title', href: link('/plan', { tab: 'accounts' }), text: u.merchant }) : h('span', { class: 'list-title', text: u.merchant }),
              h('span', { class: 'list-sub' }, u.overdue ? h('span', { class: 'badge badge-danger' }, icon('alert', { size: 13 }), 'Overdue') : dueText(u.date, app.today))),
            h('span', { class: 'list-end' }, h('span', { class: `num ${u.type === 'income' ? 'is-in' : ''}`, text: `${u.type === 'income' ? '+' : ''}${money(u.amount, u.currency)}` }), aboutHome(u)))))
            : h('p', { class: 'muted', text: 'Nothing is due in the next two months.' })))];
  }, { skeleton: () => skeletonRows(6) });
  reload().then(() => openIfAsked(url, () => billForm()));

  function billRow(b) {
    const run = (work, text) => actionButtonWork(work, text);
    const once = isOnce(b);
    const isDone = !b.active && b.remaining === 0;
    const actions = isDone ? [] : b.active
      ? [
        h('button', { type: 'button', class: 'btn', onclick: () => payForm(b) }, icon('check', { size: 16 }), b.type === 'income' ? 'Mark received…' : 'Mark paid…'),
        !once && actionButton('Skip this one', run(() => api(`/bills/${b.id}/skip`, { method: 'POST' }), r => `Skipped. ${b.merchant} is next due ${formatDay(r.nextDue, { today: app.today })}.`), { iconName: 'skip' }),
        !once && actionButton('Pause', run(() => api(`/bills/${b.id}`, { method: 'PATCH', body: { active: false } }), () => `${b.merchant} is paused. No reminders until you resume it.`), { iconName: 'pause' }),
      ]
      : [actionButton('Resume', run(() => api(`/bills/${b.id}`, { method: 'PATCH', body: { active: true } }), () => `${b.merchant} is tracked again.`), { iconName: 'play' })];
    return h('li', null, h('details', { class: 'bill' },
      h('summary', { class: 'list-row' },
        h('span', { class: 'emoji', 'aria-hidden': 'true', text: category(b.category).emoji }),
        h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: b.merchant }),
          h('span', { class: 'list-sub' }, isDone ? (b.lastPaidAt ? `Paid ${formatDay(b.lastPaidAt, { today: app.today })}` : 'Not needed any more') : !b.active ? 'Paused' : b.overdue
            ? h('span', { class: 'badge badge-danger' }, icon('alert', { size: 13 }), `Overdue since ${formatDay(b.nextDue, { today: app.today })}`)
            : `${rhythm(b)} · ${once ? '' : 'next '}${formatDay(b.nextDue, { today: app.today })}`),
          b.active && b.paidSoFar > 0 && h('span', { class: 'list-sub' }, h('span', { class: 'num', text: `${money(b.paidSoFar, b.currency)} paid` }), ', ', h('span', { class: 'num', text: `${money(b.toPay, b.currency)} to go` }))),
        h('span', { class: 'list-end' }, h('span', { class: `num ${b.type === 'income' ? 'is-in' : ''}`, text: `${b.type === 'income' ? '+' : ''}${money(b.amount, b.currency)}` }),
          aboutHome(b), b.perMonth > 0 && !isDone && (b.frequency !== 'monthly' || b.interval > 1) && h('span', { class: 'small muted num', text: `${money(b.perMonth)} a month` })),
        h('span', { class: 'chev' }, icon('down', { size: 16 }))),
      h('div', { class: 'bill-body stack-sm' },
        h('p', { class: 'small muted', text: [b.type === 'income' ? 'Money you receive' : category(b.category).label, b.isBusiness && 'Business', b.paymentMethod, b.lastPaidAt && `last ${b.type === 'income' ? 'received' : 'paid'} ${formatDay(b.lastPaidAt, { today: app.today })}`,
          b.remaining > 0 && !once && `${plural(b.remaining, 'payment')} left${b.planLeft ? `, ${money(b.planLeft, b.currency)} in all` : ''}`, b.autoLog && 'logged by itself on the due date'].filter(Boolean).join(' · ') }),
        h('div', { class: 'row' }, actions,
          !isDone && h('button', { type: 'button', class: 'btn', onclick: () => billForm(b) }, icon('edit', { size: 16 }), 'Change'),
          h('button', {
            type: 'button', class: 'btn btn-danger-quiet', onclick: () => confirmDelete({
              title: `Delete the bill ${b.merchant}?`, text: `${b.merchant} (${money(b.amount, b.currency)} ${rhythm(b).toLowerCase()}) is no longer tracked and you get no reminders for it. Payments you already logged stay.`,
              confirm: 'Delete bill',
            }, `/bills/${b.id}`, `Deleted ${b.merchant}.`, reload),
          }, icon('trash', { size: 16 }), 'Delete…')))));
  }

  function payForm(b) {
    const open = b.toPay;
    const amount = amountField('Amount', open, { hint: b.paidSoFar > 0 ? `${money(b.paidSoFar, b.currency)} of ${money(b.amount, b.currency)} is paid already.` : 'Change it if this one was different.' });
    const date = field({ label: 'Date', type: 'date', value: app.today, required: 'Choose the day it was paid.', attrs: { max: app.today } });
    // Asked only when it is less than expected. Much less is most likely a part.
    const isPart = checkbox({ label: 'There is more to pay', hint: 'The bill stays open until the rest is logged as well.' });
    isPart.hidden = true;
    amount.input.addEventListener('input', () => {
      const typed = parseAmount(amount.value);
      isPart.hidden = !(typed > 0 && typed < open);
      isPart.input.checked = !isPart.hidden && (b.paidSoFar > 0 || typed < b.amount * 0.65);
    });
    formDialog({
      title: `${b.type === 'income' ? 'Mark received' : 'Mark paid'}: ${b.merchant}`, submitLabel: b.type === 'income' ? 'Log it as received' : 'Log it as paid', size: 'small',
      fields: [amount, date], extra: isPart,
      submit: async () => {
        const { entry, transfer, bill } = await api(`/bills/${b.id}/pay`, { method: 'POST', body: { amount: parseAmount(amount.value), date: date.value, due: b.nextDue, ...(!isPart.hidden && { isPart: isPart.checked }) } });
        // What was bought with a card counted already.
        toast(`${transfer ? `Paid ${money(transfer.amount)} off ${b.merchant}, which is no new spending.` : `Logged ${b.merchant}, ${money(entry.total, entry.currency)}.`} ${billText(bill)}`);
        reload();
      },
    });
  }

  function billForm(b) {
    let type = b?.type || 'expense';
    const cats = () => [...(b ? [] : [['', 'Choose for me']]), ...categoriesOf(type).map(c => [c.key, `${c.emoji} ${c.label}`])];
    const name = field({ label: 'Name', value: b?.merchant || '', required: 'Give it a name, for example Rent.', attrs: { maxlength: 120, autocomplete: 'off' }, hint: 'Use the name it has on slips or your statement, so payments are matched.', class: 'wide' });
    const amount = amountField('Amount', b?.amount);
    const currency = field({ label: 'Currency', type: 'select', value: b?.currency || app.currency, options: currencyOptions(b?.currency), hint: 'Totals are worked out in your own currency.' });
    const kind = field({ label: 'Kind', type: 'select', value: type, options: [['expense', 'A bill I pay'], ['income', 'Money I receive']] });
    const now = !b ? 'monthly 1' : isOnce(b) ? 'once' : `${b.frequency} ${b.interval}`;
    const often = field({ label: 'How often', type: 'select', value: now, options: [['once', 'Just once'], ...[...new Set([...RHYTHMS, ...(now === 'once' ? [] : [now])])].map(key => [key, rhythm(readRhythm(key))])] });
    const nextDue = field({ label: 'Next due', type: 'date', value: b?.nextDue || app.today, required: 'Choose the next due date.' });
    const cat = field({ label: 'Category', type: 'select', value: b?.category || '', options: cats() });
    const payment = field({ label: 'Paid by', type: 'select', value: b?.paymentMethod || '', options: [['', 'Not set'], ...new Set([...app.paymentMethods, 'Debit order', b?.paymentMethod].filter(Boolean))].map(o => (Array.isArray(o) ? o : [o, o])) });
    const remaining = field({ label: 'Payments left', type: 'number', optional: true, value: b && !isOnce(b) ? b.remaining ?? '' : '', hint: 'For instalments. Leave empty if it carries on.', attrs: { min: 1, max: 600, inputmode: 'numeric' } });
    const autoLog = checkbox({ label: 'Log it by itself on the due date', hint: 'For fixed amounts such as rent. Otherwise you are asked first.', checked: b?.autoLog });
    const forWork = checkbox({ label: 'It is for work', hint: 'Every payment then counts as a business expense.', checked: b?.isBusiness });
    const showLeft = () => { remaining.hidden = often.value === 'once'; };
    often.input.addEventListener('change', showLeft);
    showLeft();
    forWork.hidden = type === 'income';
    kind.input.addEventListener('change', () => { type = kind.value; forWork.hidden = type === 'income'; replace(cat.input, cats().map(([value, text]) => h('option', { value, text }))); });
    formDialog({
      title: b ? `Change ${b.merchant}` : 'Add a bill', submitLabel: b ? 'Save changes' : 'Add bill',
      fields: [name, amount, currency, often, nextDue, kind, cat, payment, remaining], extra: [forWork, autoLog],
      submit: async () => {
        const body = {
          merchant: name.value, amount: parseAmount(amount.value), currency: currency.value, type, nextDue: nextDue.value,
          ...(often.value === 'once' ? ONCE : { ...readRhythm(often.value), remaining: remaining.value || null }),
          ...(cat.value && { category: cat.value }), paymentMethod: payment.value || null, autoLog: autoLog.checked, isBusiness: type === 'expense' && forWork.checked,
        };
        try {
          await api(b ? `/bills/${b.id}` : '/bills', { method: b ? 'PATCH' : 'POST', body });
        } catch (err) {
          if (err.status === 409) name.input.focus(); // a bill with this name exists: the name is what to change
          throw err;
        }
        toast(b ? 'Bill changed.' : `${name.value} is now tracked.`);
        reload();
      },
    });
  }
}

/** Run `work`, say what happened, and load the tab again. */
const actionButtonWork = (work, text) => async () => { const result = await work(); toast(text(result)); reload(); };

// ── Goals ────────────────────────────────────────────────────────────────────

function goals(url) {
  reload = () => loadInto(region, () => api('/goals'), data => {
    const head = h('div', { class: 'spread' },
      h('div', null, data.goals.length > 0 && [h('p', { class: 'muted small', text: 'Saved so far' }), h('p', { class: 'figure num', text: money(data.goals.reduce((n, g) => n + g.saved, 0)) })]),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => goalForm() }, icon('plus', { size: 18 }), 'Add a goal'));
    if (!data.goals.length) {
      return [head, h('div', { class: 'card' }, empty({
        title: 'No savings goals yet', text: 'Name something to save for and how much it takes. With a date, you see how much to put away each month.',
        actions: [h('button', { type: 'button', class: 'btn btn-primary', text: 'Add a goal', onclick: () => goalForm() })],
      }))];
    }
    return [head, h('div', { class: 'grid grid-2' }, data.goals.map(g => h('article', { class: 'card stack' },
      h('div', { class: 'spread' }, h('h2', { class: 'card-title', text: g.name }),
        g.completedAt ? h('span', { class: 'badge badge-good' }, icon('check', { size: 13 }), 'Reached')
          : g.overdue ? h('span', { class: 'badge badge-warn' }, icon('alert', { size: 13 }), 'Past its date') : h('span', { class: 'muted num small', text: `${g.percent}%` })),
      h('div', { class: 'stack-sm' }, bar(g.saved / g.target),
        h('div', { class: 'spread small' }, h('span', null, h('strong', { class: 'num', text: money(g.saved) }), h('span', { class: 'muted', text: ` of ${money(g.target)}` })),
          g.remaining > 0 && h('span', { class: 'muted num', text: `${money(g.remaining)} to go` }))),
      h('p', { class: 'small muted', text: g.completedAt ? 'Well done. The money is yours to use.' : g.deadline
        ? `By ${formatDay(g.deadline)}${g.perMonth ? `: ${money(g.perMonth)} a month gets you there.` : '.'}` : 'No date set.' }),
      h('div', { class: 'row' },
        h('button', { type: 'button', class: 'btn', onclick: () => moveMoney(g, 1) }, icon('plus', { size: 16 }), 'Add money'),
        g.saved > 0 && h('button', { type: 'button', class: 'btn', text: 'Take out', onclick: () => moveMoney(g, -1) }),
        h('span', { class: 'pair push' }, h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Change the goal ${g.name}`, onclick: () => goalForm(g) }, icon('edit', { size: 18 })),
        h('button', {
          type: 'button', class: 'icon-btn', 'aria-label': `Delete the goal ${g.name}`, onclick: () => confirmDelete({
            title: `Delete the goal ${g.name}?`, text: `The goal and its record of ${money(g.saved)} saved are removed. This only removes the tracking; no money moves.`,
            confirm: 'Delete goal',
          }, `/goals/${g.id}`, `Deleted ${g.name}.`, reload),
        }, icon('trash', { size: 18 })))))))];
  }, { skeleton: () => skeletonRows(4) });
  reload().then(() => openIfAsked(url, () => goalForm()));

  function moveMoney(g, sign) {
    const amount = amountField(sign > 0 ? 'How much did you put away?' : 'How much did you take out?', '', sign < 0 ? { hint: `Up to ${money(g.saved)}.` } : {});
    formDialog({
      title: `${sign > 0 ? 'Add to' : 'Take out of'} ${g.name}`, submitLabel: sign > 0 ? 'Add money' : 'Take out', size: 'small', fields: [amount],
      submit: async () => {
        const result = await api(`/goals/${g.id}/entries`, { method: 'POST', body: { amount: sign * parseAmount(amount.value) } });
        toast(result.justCompleted ? `You reached ${g.name}!` : sign > 0 ? `Added ${money(parseAmount(amount.value))} to ${g.name}.` : `Took ${money(parseAmount(amount.value))} out of ${g.name}.`);
        reload();
      },
    });
  }

  function goalForm(g) {
    const name = field({ label: 'What are you saving for?', value: g?.name || '', required: 'Give the goal a name, for example Holiday.', attrs: { maxlength: 60 }, class: 'wide' });
    const target = amountField('How much do you need?', g?.target);
    const deadline = field({ label: 'By when', type: 'date', optional: true, value: g?.deadline || '', attrs: { min: app.today } });
    formDialog({
      title: g ? `Change ${g.name}` : 'Add a goal', submitLabel: g ? 'Save changes' : 'Add goal', fields: [name, target, deadline],
      submit: async () => {
        await api(g ? `/goals/${g.id}` : '/goals', { method: g ? 'PATCH' : 'POST', body: { name: name.value, target: parseAmount(target.value), deadline: deadline.value || null } });
        toast(g ? 'Goal changed.' : 'Goal added.');
        reload();
      },
    });
  }
}

// ── Who owes whom ────────────────────────────────────────────────────────────

function owed(url) {
  reload = () => loadInto(region, () => api('/debts'), data => {
    const toYou = data.people.filter(p => p.amount > 0).reduce((n, p) => n + p.amount, 0);
    const fromYou = data.people.filter(p => p.amount < 0).reduce((n, p) => n - p.amount, 0) + data.atHome.reduce((n, p) => n + p.amount, 0);
    const head = h('div', { class: 'spread' },
      h('div', { class: 'row owed-sum' },
        h('div', null, h('p', { class: 'muted small', text: 'You are owed' }), h('p', { class: 'figure num', text: money(toYou) })),
        h('div', null, h('p', { class: 'muted small', text: 'You owe' }), h('p', { class: 'figure num', text: money(fromYou) }))),
      h('button', { type: 'button', class: 'btn btn-primary', onclick: () => debtForm() }, icon('plus', { size: 18 }), 'Add'));
    if (!data.people.length && !data.atHome.length) {
      return [head, h('div', { class: 'card' }, empty({
        title: 'Nobody owes anybody', text: 'Keep track of money you lent or borrowed. You can also split an expense from its own page, and each person’s share lands here.',
        actions: [h('button', { type: 'button', class: 'btn btn-primary', text: 'Add what is owed', onclick: () => debtForm() })],
      }))];
    }
    const title = (person, amount) => h('div', { class: 'spread' }, h('h2', { class: 'card-title', text: person }),
      h('span', { class: 'row' }, h('span', { class: `badge ${amount > 0 ? 'badge-good' : 'badge-warn'}`, text: amount > 0 ? 'Owes you' : 'You owe' }), h('strong', { class: 'num', text: money(Math.abs(amount)) })));
    return [head, h('div', { class: 'grid grid-2' }, data.atHome.map(p => h('article', { class: 'card stack' },
      title(p.person, -p.amount),
      h('ul', { class: 'list' }, p.entries.map(e => h('li', { class: 'list-row' },
        h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: e.note }),
          h('span', { class: 'list-sub' }, formatDay(e.date, { today: app.today }), ' · ', h('a', { href: link('/transactions', { entry: e.receiptId }), text: 'the expense' }))),
        h('span', { class: 'num', text: `−${money(e.amount)}` })))),
      h('p', { class: 'small muted', text: p.waiting > 0
        ? `You paid ${p.waiting < p.amount ? `${money(p.waiting)} of it` : 'it back'}. It goes off the list once ${p.person} confirms that.`
        : `${p.person} noted this, so ${p.person} ticks it off.` }),
      p.waiting < p.amount && h('div', { class: 'row' }, actionButton(p.waiting > 0 ? 'I paid the rest too' : 'I paid it all back', async () => {
        const r = await api('/debts/repaid', { method: 'POST', body: { userId: p.userId } });
        toast({
          asked: `Noted. ${r.person} is asked to tick it off.`, ticked: `Noted. ${r.person} has ticked it off already.`,
        }[r.state] || `You noted that already. ${r.person} still has to tick it off.`);
        reload();
      }, { iconName: 'check' })))), data.people.map(p => {
      const theyOwe = p.amount > 0;
      return h('article', { class: 'card stack' },
        title(p.person, p.amount),
        h('ul', { class: 'list' }, p.entries.map(e => h('li', { class: 'list-row' },
          h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: e.note || (e.amount > 0 ? 'Lent' : 'Borrowed') }),
            h('span', { class: 'list-sub' }, formatDay(e.date, { today: app.today }), e.receiptId && [' · ', h('a', { href: link('/transactions', { entry: e.receiptId }), text: 'the expense' })], e.isClaim && ' · pays it back')),
          h('span', { class: 'num', text: `${e.amount > 0 ? '+' : '−'}${money(Math.abs(e.amount))}` }),
          h('button', {
            type: 'button', class: 'icon-btn', 'aria-label': `Remove ${e.note || 'this line'}, ${money(Math.abs(e.amount))}`, onclick: () => confirmDialog({
              title: `Remove ${money(Math.abs(e.amount))} with ${p.person}?`, text: `The line “${e.note || (e.amount > 0 ? 'Lent' : 'Borrowed')}” is removed as if it never happened. To record that it was paid back, use Settle instead.`,
              confirm: 'Remove line', work: () => api(`/debts/${e.id}`, { method: 'DELETE' }),
            }).then(ok => { if (ok) { toast('Removed.'); reload(); } }),
          }, icon('close', { size: 16 }))))),
        h('div', { class: 'row' },
          actionButton(theyOwe ? 'Paid me back in full' : 'I paid it all back', async () => {
            const r = await api('/debts/settle', { method: 'POST', body: { person: p.person } });
            toast(`Settled ${money(r.settled)} with ${r.person}.`);
            reload();
          }, { iconName: 'check' }),
          h('button', { type: 'button', class: 'btn btn-quiet', text: 'Part of it…', onclick: () => settlePart(p) })),
        p.asked.map(q => h('div', { class: 'stack-sm claim-send' },
          h('p', { text: `${p.person} says they paid you back ${money(q.amount)} (${formatDay(q.date, { today: app.today })}). Did you get it?` }),
          h('div', { class: 'row' },
            actionButton('Yes, tick it off', () => answer(p, q, true), { iconName: 'check' }),
            actionButton('No', () => answer(p, q, false))))),
        p.claims > 0 && h('div', { class: 'stack-sm claim-send' },
          h('p', { class: 'small muted', text: `To send to ${p.person}: ${plural(p.claims, 'expense')} they still have to pay back, with the slips.` }),
          h('div', { class: 'row' },
            h('a', { class: 'btn btn-quiet', href: link('/transactions', { owedBy: p.person }), dataset: { focus: `entries ${p.person}` }, text: 'See the entries' }),
            [['pdf', 'PDF'], ['xlsx', 'Excel'], ['zip', 'Slips (ZIP)']].map(([format, label]) =>
              actionButton(label, () => download({ format, owedBy: p.person }), { iconName: 'download', title: `Download ${label} of what ${p.person} still pays back` })))));
    }))];
  }, { skeleton: () => skeletonRows(4) });
  reload().then(() => openIfAsked(url, () => debtForm()));

  async function answer(p, q, isRight) {
    const r = await api('/debts/answer', { method: 'POST', body: { question: q.id, isRight } });
    toast(isRight ? `Settled ${money(r.settled)} with ${p.person}.` : `It stays on the list, and ${p.person} is told.`);
    reload();
  }

  function settlePart(p) {
    const amount = amountField(p.amount > 0 ? `How much did ${p.person} pay back?` : `How much did you pay ${p.person}?`, '', { hint: `${money(Math.abs(p.amount))} is open.` });
    formDialog({
      title: `Settle part with ${p.person}`, submitLabel: 'Record payment', size: 'small', fields: [amount],
      submit: async () => {
        const r = await api('/debts/settle', { method: 'POST', body: { person: p.person, amount: parseAmount(amount.value) } });
        toast(r.left > 0 ? `Recorded ${money(r.settled)}. ${money(r.left)} is still open with ${r.person}.` : `All settled with ${r.person}.${r.over ? ` ${money(r.over)} more than was open.` : ''}`);
        reload();
      },
    });
  }

  function debtForm() {
    const person = suggestNames(field({ label: 'Who', required: 'Type the person’s name.', attrs: { maxlength: 40, autocomplete: 'off' } }));
    const way = field({ label: 'Which way', type: 'select', options: [['1', 'They owe me'], ['-1', 'I owe them']] });
    const amount = amountField('Amount');
    const note = field({ label: 'What for', optional: true, attrs: { maxlength: 200 } });
    const main = app.accounts.find(a => a.isMain);
    const loan = main && checkbox({ label: ' ', hint: 'Leave this empty if it is for something you logged already.' });
    const adapt = () => { if (loan) loan.querySelector('.check-text').firstChild.textContent = way.value === '1' ? `I gave them this money from ${main.name}` : `They gave me this money, and it went into ${main.name}`; };
    way.input.addEventListener('change', adapt);
    adapt();
    formDialog({
      title: 'Add what is owed', submitLabel: 'Add', fields: [person, way, amount, note], extra: loan,
      submit: async () => {
        await api('/debts', { method: 'POST', body: { person: person.value, amount: Number(way.value) * parseAmount(amount.value), note: note.value || undefined, moved: Boolean(loan?.checked) } });
        toast(loan?.checked ? `Added, and the balance of ${main.name} moved with it.` : 'Added.');
        reload();
      },
    });
  }
}
