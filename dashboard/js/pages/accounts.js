// Accounts: what the bank, cash, savings, a credit card or a loan hold. The person says a
// balance once; from then on whatever they log moves it. Saying it again puts it right.

import { h, icon, replace } from '../dom.js';
import { api } from '../api.js';
import { app, categoriesOf, loadProfile } from '../store.js';
import { money, parseAmount, plural } from '../format.js';
import { bar } from '../charts.js';
import { diffDays, formatDay, monthName } from '../dates.js';
import { undoDelete } from '../deleted.js';
import { link } from '../router.js';
import { checkbox, confirmDialog, empty, field, formDialog, loadInto, skeletonRows, toast } from '../ui.js';

const ELSEWHERE = ['', 'Somewhere else'];

/** For a card or a loan people think in what is still to pay back, not in a minus. */
const owes = (data, account) => Boolean(data.kinds.find(k => k.key === account.kind)?.owed);

/** "R 3,500.00 to pay back", "R 250.00 in credit" or a plain amount. */
export function holds(data, account) {
  if (!owes(data, account)) return money(account.current);
  return account.current < 0 ? `${money(-account.current)} to pay back` : account.current > 0 ? `${money(account.current)} in credit` : 'Nothing to pay back';
}

export function accounts(region, url, openIfAsked) {
  let data = null;
  const draw = next => { data = next; replace(region, render()); };
  /** Every change answers with all accounts again; other pages offer them too, so those are told. */
  const changed = (next, text, more) => { draw(next); toast(text, more); loadProfile().catch(() => {}); };

  loadInto(region, () => api('/accounts'), next => { data = next; return render(); }, { skeleton: () => skeletonRows(4) })
    .then(() => openIfAsked(url, () => accountForm()));

  function render() {
    const sum = sign => data.accounts.reduce((n, a) => n + Math.max(0, sign * a.current), 0);
    const head = h('div', { class: 'spread' },
      h('div', { class: 'row owed-sum' }, data.accounts.length > 0 && [
        h('div', null, h('p', { class: 'muted small', text: 'You have' }), h('p', { class: 'figure num', text: money(sum(1)) })),
        sum(-1) > 0 && h('div', null, h('p', { class: 'muted small', text: 'You owe' }), h('p', { class: 'figure num', text: money(sum(-1)) }))]),
      h('div', { class: 'row' },
        data.accounts.length > 0 && h('button', { type: 'button', class: 'btn', onclick: () => moveForm() }, icon('repeat', { size: 18 }), 'Move money'),
        h('button', { type: 'button', class: 'btn btn-primary', onclick: () => accountForm() }, icon('plus', { size: 18 }), 'Add an account')));
    if (!data.accounts.length) {
      return [head, h('div', { class: 'card' }, empty({
        title: 'No accounts yet',
        text: 'Say what your bank account, your cash, your savings, a credit card or a loan holds today. From then on whatever you log moves the balance, so you can see what you have. Moving money between your own accounts is not spending.',
        actions: [h('button', { type: 'button', class: 'btn btn-primary', text: 'Add an account', onclick: () => accountForm() })],
      }))];
    }
    return [head, h('div', { class: 'grid grid-2' }, data.accounts.map(card)), moves()];
  }

  function card(a) {
    const kind = data.kinds.find(k => k.key === a.kind) || data.kinds[0];
    const owed = owes(data, a);
    const since = `Set at ${money(owed ? Math.abs(a.balance) : a.balance)} on ${formatDay(a.setOn, { today: app.today })}.`;
    const moved = a.moved === 0 ? 'Nothing was logged on it since.' : `Since then ${money(Math.abs(a.moved))} ${owed ? (a.moved < 0 ? 'was added to it' : 'was paid off') : (a.moved < 0 ? 'went out' : 'came in')}.`;
    return h('article', { class: 'card stack' },
      h('div', { class: 'spread' },
        h('h2', { class: 'card-title row' }, h('span', { 'aria-hidden': 'true', text: kind.emoji }), a.name),
        a.isMain ? h('span', { class: 'badge badge-good', text: 'Main account' }) : a.name !== kind.label && h('span', { class: 'muted small', text: kind.label })),
      h('p', { class: `figure num ${!owed && a.current < 0 ? 'is-bad' : ''}`, text: holds(data, a) }),
      a.creditLimit > 0 && h('div', { class: 'stack-sm' }, bar(-a.current / a.creditLimit, { state: a.free < 0 ? 'over' : a.free < a.creditLimit * 0.1 ? 'near' : null }),
        h('p', { class: 'small' }, a.free >= 0
          ? [h('strong', { class: 'num', text: money(a.free) }), h('span', { class: 'muted', text: ` of ${money(a.creditLimit)} left to use` })]
          : h('span', { class: 'is-bad', text: `${money(-a.free)} over the limit of ${money(a.creditLimit)}` }))),
      a.statement && statement(a.statement),
      h('ul', { class: 'small muted stack-sm' },
        h('li', null, `${since} ${moved} `, h('a', { href: link('/transactions', { account: a.id }), dataset: { focus: `entries ${a.id}` }, text: 'See the entries' })),
        a.isMain
          ? h('li', { text: `What you pay comes out of this one, unless another account is named for that way of paying${a.payments.length ? `. Also named here: ${a.payments.join(', ')}` : ''}.` })
          : a.payments.length > 0 && h('li', { text: `Paid from here: ${a.payments.join(', ')}.` }),
        owed && (a.interest || a.monthly) && h('li', { text: [a.interest && `${a.interest}% interest a year`, a.monthly && `${money(a.monthly)} paid off a month`].filter(Boolean).join(' · ') }),
        owed && a.current < 0 && h('li', { text: payOffText(a) })),
      h('div', { class: 'row' },
        a.statement?.left > 0 && h('button', { type: 'button', class: 'btn', onclick: () => moveForm(a) }, icon('check', { size: 16 }), 'Mark paid…'),
        h('button', { type: 'button', class: 'btn', text: 'Update balance', dataset: { focus: `balance ${a.id}` }, onclick: () => balanceForm(a) }),
        h('span', { class: 'pair push' },
          h('button', { type: 'button', class: 'icon-btn', 'aria-label': `Change ${a.name}`, onclick: () => accountForm(a) }, icon('edit', { size: 18 })),
          h('button', {
            type: 'button', class: 'icon-btn', 'aria-label': `Remove ${a.name}`, onclick: () => confirmDialog({
              title: `Remove ${a.name}?`, confirm: 'Remove account',
              text: 'Its entries stay as they are; they just no longer belong to an account. Money that moved between it and another account stays with the other one.',
              work: async () => { data = await api(`/accounts/${a.id}`, { method: 'DELETE' }); },
            }).then(ok => { if (ok) changed(data, `Removed ${a.name}.`, undoDelete(data.kept, async () => { draw(await api('/accounts')); await loadProfile(); })); }),
          }, icon('trash', { size: 18 })))));
  }

  /** What to pay on a credit card, by when, and what goes on the next statement. */
  function statement({ left, owed, paid, dueOn, closedOn, nextOn, since, isLate }) {
    const day = ymd => formatDay(ymd, { today: app.today });
    const days = dueOn ? diffDays(dueOn, app.today) : null;
    return h('div', { class: 'stack-sm' },
      h('p', null, left > 0
        ? [h('strong', { class: 'num', text: money(left) }), dueOn ? ' to pay by ' : ' to pay on the statement of ', day(dueOn || closedOn), ' ',
          isLate ? h('span', { class: 'badge badge-danger' }, icon('alert', { size: 13 }), 'Overdue')
            : days !== null && days <= 3 && h('span', { class: 'badge badge-warn', text: days === 0 ? 'Today' : days === 1 ? 'Tomorrow' : `In ${days} days` })]
        : owed > 0 ? [h('span', { class: 'badge badge-good' }, icon('check', { size: 13 }), 'Paid'), ` The statement of ${day(closedOn)}.`]
          : 'Nothing to pay on the last statement.'),
      left > 0 && paid > 0 && h('p', { class: 'small muted', text: `${money(paid)} of ${money(owed)} is paid.` }),
      nextOn && h('p', { class: 'small muted', text: since > 0 ? `${money(since)} since then is for the next statement, which closes on ${day(nextOn)}.` : `The next statement closes on ${day(nextOn)}.` }));
  }

  function payOffText(a) {
    const p = a.payOff;
    if (!p) return 'Add what you pay off a month to see when it is paid off.';
    if (p.never) return `${money(a.monthly)} a month does not cover the interest, so it never gets smaller. It takes more than ${money(p.atLeast)} a month.`;
    return `Paid off in ${plural(p.months, 'month')}, in ${monthName(p.on.slice(0, 7))}${p.interest > 0 ? `, with ${money(p.interest)} in interest on the way` : ''}.`;
  }

  function moves() {
    if (!data.transfers.length) return null;
    return h('section', { class: 'card stack' },
      h('h2', { class: 'card-title', text: 'Money you moved' }),
      h('ul', { class: 'list moves' }, data.transfers.map(t => {
        const text = `${t.from || 'Somewhere else'} to ${t.to || 'somewhere else'}`;
        return h('li', { class: 'list-row' },
          h('span', { class: 'list-main' }, h('span', { class: 'list-title', text }),
            h('span', { class: 'list-sub', text: [formatDay(t.date, { today: app.today }), t.note].filter(Boolean).join(' · ') })),
          h('span', { class: 'num', text: money(t.amount) }),
          h('button', {
            type: 'button', class: 'icon-btn', 'aria-label': `Remove the move of ${money(t.amount)} from ${text}`, onclick: () => confirmDialog({
              title: `Remove this move of ${money(t.amount)}?`, confirm: 'Remove move',
              text: `${text}, ${formatDay(t.date, { today: app.today })}. The balances go back to what they were without it.`,
              work: async () => { data = await api(`/transfers/${t.id}`, { method: 'DELETE' }); },
            }).then(ok => { if (ok) changed(data, 'Removed.'); }),
          }, icon('close', { size: 16 })));
      })));
  }

  // ── Forms ──────────────────────────────────────────────────────────────────

  const amountOk = v => (parseAmount(v) === null ? 'Use numbers only, for example 1500.' : null);
  const positive = v => amountOk(v) || (parseAmount(v) < 0 ? 'Leave out the minus.' : null);

  function accountForm(a) {
    const kind = field({ label: 'Kind', type: 'select', value: a?.kind || 'bank', options: data.kinds.map(k => [k.key, `${k.emoji} ${k.label}`]) });
    const isOwed = () => Boolean(data.kinds.find(k => k.key === kind.value)?.owed);
    const name = field({ label: 'Name', value: a?.name || '', optional: !a, required: a && 'Give the account a name.', hint: a ? '' : 'Such as the name of your bank. Left empty, it is called after its kind.', attrs: { maxlength: 40, autocomplete: 'off' } });
    const balance = !a && field({ label: 'What it holds today', type: 'money', value: '', required: 'Enter the amount, for example 1500. Type 0 if it is empty.', validate: v => (isOwed() ? positive(v) : amountOk(v)), class: 'wide' });
    const interest = field({ label: 'Interest a year, in %', type: 'money', optional: true, value: a?.interest ?? '', validate: positive, hint: 'For example 11.75.' });
    const monthly = field({ label: 'What you pay off a month', type: 'money', optional: true, value: a?.monthly ?? '', validate: positive, hint: 'Shows when it is paid off.' });
    const creditLimit = field({ label: 'Credit limit', type: 'money', optional: true, value: a?.creditLimit ?? '', validate: positive, hint: 'Shows how much is left to use.' });
    const dayField = (label, value, hint) => field({ label, type: 'number', optional: true, value: value ?? '', hint, attrs: { min: 1, max: 31, inputmode: 'numeric' }, validate: v => (/^\d+$/.test(v) && v >= 1 && v <= 31 ? null : 'Use a day from 1 to 31.') });
    const statementDay = dayField('Statement closes on day', a?.statementDay, '1 to 31. It is on your statement.');
    const dueDay = dayField('Must be paid by day', a?.dueDay, 'You get a reminder three days before.');
    const isMain = !a?.isMain && checkbox({ label: 'This is my main account', hint: 'What you pay comes out of it, unless another account is named for that way of paying.' });

    // Which ways of paying come out of this account. Until someone ticks a box themselves, the kind decides.
    const taken = new Set(data.accounts.filter(x => x.id !== a?.id).flatMap(x => x.payments));
    const usual = () => (data.kinds.find(k => k.key === kind.value)?.payments || []).filter(p => !taken.has(p));
    let touched = Boolean(a);
    const boxes = [...new Set([...app.paymentMethods, ...(a?.payments || [])])].map(p => {
      const box = checkbox({ label: p, hint: taken.has(p) ? `Now with ${data.accounts.find(x => x.payments.includes(p)).name}` : '', checked: a ? a.payments.includes(p) : usual().includes(p) });
      box.input.value = p;
      box.input.addEventListener('change', () => { touched = true; });
      return box;
    });
    const payments = h('details', { class: 'fold' }, h('summary', null, h('span', { text: 'Ways of paying that come out of it' })),
      h('div', { class: 'fold-body' }, h('p', { class: 'small muted', text: 'An entry paid this way is taken off this account. Each way of paying belongs to one account.' }),
        h('fieldset', { class: 'pick' }, h('legend', { class: 'sr-only', text: 'Ways of paying' }), boxes)));

    const adapt = () => {
      interest.hidden = monthly.hidden = !isOwed();
      creditLimit.hidden = statementDay.hidden = dueDay.hidden = kind.value !== 'card';
      if (balance) balance.querySelector('label').firstChild.textContent = isOwed() ? 'How much is there to pay back today' : 'What it holds today';
      if (!touched) for (const box of boxes) box.input.checked = usual().includes(box.input.value);
    };
    kind.input.addEventListener('change', adapt);
    adapt();

    formDialog({
      title: a ? `Change ${a.name}` : 'Add an account', submitLabel: a ? 'Save changes' : 'Add account',
      fields: [kind, name, balance, statementDay, dueDay, creditLimit, interest, monthly], extra: h('div', { class: 'stack' }, isMain, payments),
      submit: async () => {
        const body = {
          kind: kind.value, ...((a || name.value) && { name: name.value }),
          ...(balance && { balance: isOwed() ? -parseAmount(balance.value) : parseAmount(balance.value) }),
          ...(isOwed() && { interest: parseAmount(interest.value), monthly: parseAmount(monthly.value) }),
          ...(kind.value === 'card' && { creditLimit: parseAmount(creditLimit.value), statementDay: statementDay.value, dueDay: dueDay.value }),
          ...(touched && { payments: boxes.filter(b => b.checked).map(b => b.input.value) }),
          ...(isMain?.checked && { isMain: true }),
        };
        const next = await api(a ? `/accounts/${a.id}` : '/accounts', { method: a ? 'PATCH' : 'POST', body });
        changed(next, a ? 'Account changed.' : `${next.accounts.find(x => x.id === next.id)?.name || 'The account'} is added. Whatever you log from now on moves its balance.`);
      },
    });
  }

  function balanceForm(a) {
    const owed = owes(data, a);
    const amount = field({
      label: owed ? 'How much is there to pay back right now?' : 'What does it hold right now?', type: 'money', value: String(owed ? Math.max(0, -a.current) : a.current),
      required: 'Enter the amount, for example 1500.', validate: owed ? positive : amountOk, hint: `Going by what you logged: ${holds(data, a)}.`,
    });
    formDialog({
      title: `Update ${a.name}`, submitLabel: 'Set balance', size: 'small', fields: [amount], guard: false,
      intro: h('p', { class: 'muted', text: 'Look it up in your banking app, or count it, and type what is there. If it differs, something was not logged.' }),
      submit: async () => {
        const next = await api(`/accounts/${a.id}`, { method: 'PATCH', body: { balance: owed ? -parseAmount(amount.value) : parseAmount(amount.value) } });
        const { difference } = next;
        draw(next);
        loadProfile().catch(() => {});
        if (!difference) toast(`${a.name} was right already.`);
        else setTimeout(() => logDifference(a, difference)); // after this dialog has closed and handed the focus back
      },
    });
  }

  /** The balance is right now. What was missed can still be logged, without moving the balance again. */
  function logDifference(a, difference) {
    const out = difference < 0;
    const sum = money(Math.abs(difference));
    const what = field({ label: 'What was it?', value: '', required: out ? 'Say where the money went, for example Petrol.' : 'Say where it came from, for example Interest.', attrs: { maxlength: 120, autocomplete: 'off' }, class: 'wide' });
    const cat = field({ label: 'Category', type: 'select', options: [['', 'Choose for me'], ...categoriesOf(out ? 'expense' : 'income').map(c => [c.key, `${c.emoji} ${c.label}`])], class: 'wide' });
    formDialog({
      title: `${a.name} is set`, submitLabel: out ? 'Log it as spending' : 'Log it as money in', size: 'small', fields: [what, cat], guard: false,
      intro: h('div', { class: 'stack-sm' },
        h('p', null, h('strong', { text: `${sum} ${out ? 'went out' : 'came in'} that you had not logged.` })),
        h('p', { class: 'muted', text: `The balance is right now. If you know what it was, log it so that it shows in your ${out ? 'spending' : 'money in'} too. The balance stays as you set it.` })),
      submit: async () => {
        // accountId null: the balance already holds this money.
        await api('/receipts', { method: 'POST', body: { type: out ? 'expense' : 'income', amount: Math.abs(difference), merchant: what.value, category: cat.value || undefined, date: app.today, accountId: null } });
        toast(`Logged ${what.value}, ${sum}.`);
      },
    });
  }

  /** @param {Object} [card] - the credit card that was paid off */
  function moveForm(card) {
    const choices = [...data.accounts.map(x => [x.id, x.name]), ELSEWHERE];
    const main = data.accounts.find(x => x.isMain) || (card ? null : data.accounts[0]);
    const from = field({ label: 'From', type: 'select', value: main?.id || '', options: choices });
    const to = field({ label: 'To', type: 'select', value: (card || data.accounts.find(x => x.id !== main.id))?.id || '', options: choices });
    const amount = field({ label: 'Amount', type: 'money', value: card?.statement.left ?? '', required: 'Enter how much moved, for example 500.', validate: v => amountOk(v) || (parseAmount(v) <= 0 ? 'Enter an amount above zero.' : null) });
    const date = field({ label: 'Date', type: 'date', value: app.today, required: 'Choose the day it moved.', attrs: { max: app.today } });
    const note = field({ label: 'Note', optional: true, attrs: { maxlength: 200 }, class: 'wide' });
    formDialog({
      title: card ? `Mark paid: ${card.name}` : 'Move money', submitLabel: card ? 'Log the payment' : 'Move it', fields: [from, to, amount, date, note],
      intro: h('p', { class: 'muted', text: card ? 'What you bought with the card is in your spending already, so paying it off is not counted again.' : 'For money that only changes place: to savings, cash from an ATM, paying off the credit card. It does not count as spending.' }),
      submit: async () => {
        if (from.value === to.value) { to.setError('Choose two different accounts.'); to.input.focus(); throw new Error('Choose two different accounts.'); }
        const next = await api('/transfers', { method: 'POST', body: { from: from.value || null, to: to.value || null, amount: parseAmount(amount.value), date: date.value, note: note.value || undefined } });
        const name = id => data.accounts.find(x => x.id === id)?.name || 'somewhere else';
        changed(next, card ? `Logged ${money(parseAmount(amount.value))} paid on ${name(to.value)}.` : `Moved ${money(parseAmount(amount.value))} from ${name(from.value)} to ${name(to.value)}.`);
      },
    });
  }
}
