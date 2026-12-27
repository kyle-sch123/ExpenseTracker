// Settings: the person, their household, categories, shop rules, the look, and their data.

import { h, icon, replace } from '../dom.js';
import { api, lock } from '../api.js';
import { setToken } from '../session.js';
import { device } from '../storage.js';
import { formatDay, relativeDay } from '../dates.js';
import { bringBack, undoDelete } from '../deleted.js';
import { app, categoriesOf, category, loadProfile, setProfile } from '../store.js';
import { CURRENCIES, listOf, money, parseAmount, plural } from '../format.js';
import { actionButton, checkbox, confirmDialog, copyText, field, formAlert, formDialog, loadInto, notice, segmented, skeletonRows, toast, toastError, wireForm } from '../ui.js';

export function show(root, url, { fresh }) {
  if (!fresh && root.querySelector('.settings')) return;
  // Drawn again after a change of currency, which shows in several sections.
  const draw = () => replace(root,
    h('div', { class: 'page-head' }, h('div', null, h('h1', { class: 'page-title', text: 'Settings' }))),
    h('div', { class: 'settings stack-lg' }, profile(), currency(draw), messages(), household(), categories(), rules(), deleted(draw), appearance(), data()));
  draw();
  if (url.hash) requestAnimationFrame(() => document.getElementById(url.hash.slice(1))?.scrollIntoView());
}

const section = (id, title, lede, ...content) => h('section', { class: 'set', id, 'aria-labelledby': `${id}-title` },
  h('div', { class: 'set-head' }, h('h2', { class: 'section-title', id: `${id}-title`, text: title }), lede && h('p', { class: 'muted', text: lede })),
  h('div', { class: 'card stack' }, content));

/** A small form inside a section, with its own Save button and error line. */
function inlineForm(fields, label, submit) {
  const alertBox = h('div', { role: 'alert' });
  const button = h('button', { type: 'submit', class: 'btn btn-primary', text: label });
  const form = h('form', { class: 'stack' }, h('div', { class: 'form-grid' }, fields), alertBox, h('div', { class: 'row' }, button));
  wireForm(form, { fields: fields.filter(f => f.check), button, alertBox, submit });
  return form;
}

// ── You ──────────────────────────────────────────────────────────────────────

function profile() {
  const zones = typeof Intl.supportedValuesOf === 'function' ? Intl.supportedValuesOf('timeZone') : [];
  const name = field({ label: 'Name', value: app.me.name || '', optional: true, hint: 'What the bot and your household call you.', attrs: { maxlength: 80, autocomplete: 'given-name' } });
  const income = field({
    label: 'Monthly income', type: 'money', value: app.me.monthlyIncome ?? '', optional: true, hint: `After tax, in ${app.currency}. Used to work out what is left to spend.`,
    validate: v => (parseAmount(v) === null || parseAmount(v) < 0 ? 'Use numbers only, for example 25000.' : null),
  });
  income.id = 'income';
  const zone = zones.length
    ? field({ label: 'Time zone', type: 'select', value: app.me.timezone, options: [...new Set([app.me.timezone, ...zones])].map(z => [z, z.replace(/_/g, ' ')]), hint: 'Decides when a day starts and ends for you.' })
    : field({ label: 'Time zone', value: app.me.timezone, hint: 'For example Africa/Johannesburg.' });
  return section('you', 'You', null, inlineForm([name, income, zone], 'Save', async () => {
    setProfile(await api('/me', { method: 'PATCH', body: { name: name.value, monthlyIncome: income.value === '' ? null : parseAmount(income.value), timezone: zone.value } }));
    toast('Saved.');
  }));
}

function currency(redraw) {
  const box = h('div', { class: 'stack' });
  const draw = () => {
    const select = field({ label: 'Your currency', type: 'select', value: app.currency, options: [...new Set([app.currency, ...CURRENCIES])].map(c => [c, `${c} · ${money(1234.5, c)}`]) });
    const alertBox = h('div', { role: 'alert' });
    const button = h('button', { type: 'button', class: 'btn', text: 'Change currency…' });
    button.addEventListener('click', () => {
      replace(alertBox);
      const to = select.value;
      if (to === app.currency) { replace(alertBox, formAlert(`${to} is already your currency. Choose another one to change.`)); return; }
      confirmDialog({
        title: `Change everything to ${to}?`, danger: false, confirm: `Change to ${to}`,
        text: h('div', { class: 'stack-sm' },
          h('p', { text: `Every entry is worked out again in ${to}, at the exchange rate of the day it was made. Entries keep the amount and currency they were paid in.` }),
          h('p', { text: `Your income, budgets, goals and what people owe are converted at today’s rate, so check them afterwards and round them as you like. Bills keep the currency they are in.` })),
        work: async () => { setProfile(await api('/me', { method: 'PATCH', body: { currency: to }, timeout: 120_000 })); },
      }).then(ok => { if (ok) { toast(`Your currency is now ${to}.`); redraw(); document.getElementById('currency')?.scrollIntoView(); } });
    });
    replace(box,
      app.household
        ? notice('info', h('span', { text: `Everyone in ${app.household.name} uses ${app.currency}. To change your currency, leave the household first.` }))
        : [h('div', { class: 'form-grid' }, select), alertBox, h('div', { class: 'row' }, button)],
      h('p', { class: 'small muted', text: 'All totals, charts and downloads are in this currency. Money spent in another currency is converted at the rate of the day it was spent.' }));
  };
  draw();
  return section('currency', 'Currency', null, box);
}

function messages() {
  const toggle = (key, label, hint) => {
    const box = checkbox({ label, hint, checked: app.me[key] });
    box.input.addEventListener('change', async () => {
      try {
        setProfile(await api('/me', { method: 'PATCH', body: { [key]: box.input.checked } }));
        toast(box.input.checked ? 'Switched on.' : 'Switched off.');
      } catch (err) { box.input.checked = !box.input.checked; toastError(err); }
    });
    return box;
  };
  return section('reminders', 'Messages from the bot', 'What the bot may send you on WhatsApp without being asked.',
    toggle('summaries', 'Weekly and monthly summaries', 'A short round-up of where the money went.'),
    toggle('reminders', 'Reminders', 'Bills before they are due, warranties and return dates before they run out.'));
}

// ── Household ────────────────────────────────────────────────────────────────

function household() {
  const box = h('div', { class: 'stack' });
  const update = async work => { await work(); await loadProfile(); draw(); };
  const draw = () => {
    const home = app.household;
    if (!home) {
      const name = field({ label: 'Name of the household', hint: 'For example: Our home.', required: 'Give the household a name.', attrs: { maxlength: 40 } });
      const code = field({ label: 'Invite code', hint: 'Ask the person who started the household for it.', required: 'Type the invite code.', attrs: { maxlength: 12, autocapitalize: 'characters', autocomplete: 'off', spellcheck: 'false' } });
      replace(box,
        h('p', { class: 'muted', text: 'Share a ledger with a partner or housemates. Everyone sees what is shared, each person can only change their own entries, and anything can be kept private. Bills, accounts, goals and who owes you stay yours alone.' }),
        h('div', { class: 'grid grid-2' },
          h('div', { class: 'stack-sm' }, h('h3', { class: 'card-title', text: 'Start one' }), inlineForm([name], 'Start household', () => update(async () => { await api('/household', { method: 'POST', body: { name: name.value } }); toast('Household started. Share the invite code to let others in.'); }))),
          h('div', { class: 'stack-sm' }, h('h3', { class: 'card-title', text: 'Join one' }), inlineForm([code], 'Join household', () => update(async () => { const r = await api('/household/join', { method: 'POST', body: { code: code.value } }); toast(`You joined ${r.household.name}.`); })))));
      return;
    }
    const nameField = field({ label: 'Name', value: home.name, required: 'Give the household a name.', attrs: { maxlength: 40 } });
    replace(box,
      home.isOwner
        ? inlineForm([nameField], 'Rename', () => update(async () => { await api('/household', { method: 'PATCH', body: { name: nameField.value } }); toast('Renamed.'); }))
        : h('p', null, h('strong', { text: home.name })),
      h('div', { class: 'stack-sm' }, h('h3', { class: 'card-title', text: 'People' }),
        h('ul', { class: 'list' }, home.members.map(m => h('li', { class: 'list-row' },
          h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: m.name }), h('span', { class: 'list-sub', text: [m.isYou && 'You', m.isOwner && 'Started the household'].filter(Boolean).join(' · ') })),
          home.isOwner && !m.isYou && h('button', {
            type: 'button', class: 'btn btn-danger-quiet', text: 'Remove…', onclick: () => confirmDialog({
              title: `Remove ${m.name} from ${home.name}?`, text: `${m.name} no longer sees shared entries and budgets, and takes their own entries along. The invite code changes so they cannot rejoin with the old one.`,
              confirm: `Remove ${m.name}`, work: () => api(`/household/members/${m.id}`, { method: 'DELETE' }),
            }).then(ok => { if (ok) { toast(`${m.name} was removed.`); update(async () => {}); } }),
          }))))),
      h('div', { class: 'stack-sm' }, h('h3', { class: 'card-title', text: 'Invite someone' }),
        h('p', { class: 'muted small' }, 'They send ', h('span', { class: 'say', text: `join ${home.inviteCode}` }), ' to the bot, or type the code here in Settings under Household. Everyone has to use the same currency.'),
        h('div', { class: 'row' }, h('output', { class: 'code num', 'aria-label': 'Invite code', text: home.inviteCode }),
          h('button', { type: 'button', class: 'btn', onclick: () => copyText(home.inviteCode, 'Invite code copied.') }, icon('copy', { size: 16 }), 'Copy code'),
          home.isOwner && h('button', {
            type: 'button', class: 'btn btn-quiet', text: 'Make a new code…', onclick: () => confirmDialog({
              title: 'Make a new invite code?', danger: false, confirm: 'Make new code', text: `The code ${home.inviteCode} stops working. People already in the household stay.`,
              work: () => api('/household/code', { method: 'POST' }),
            }).then(ok => { if (ok) { toast('New invite code made.'); update(async () => {}); } }),
          }))),
      h('div', null, h('button', {
        type: 'button', class: 'btn btn-danger-quiet', text: 'Leave household…', onclick: () => confirmDialog({
          title: `Leave ${home.name}?`, confirm: 'Leave household',
          text: `${home.members.length === 1 ? '' : 'You stop seeing what the others share and the shared budgets. '}Your own entries go with you and become private.${home.members.length === 1 ? ' You are the last one in it, so this closes it. Its budgets become yours.' : home.isOwner ? ' Someone else takes over as the one in charge.' : ''}`,
          work: () => api('/household/leave', { method: 'POST' }),
        }).then(ok => { if (ok) { toast(`You left ${home.name}.`); update(async () => {}); } }),
      })));
  };
  draw();
  return section('household', 'Household', null, box);
}

// ── Categories and shop rules ────────────────────────────────────────────────

function categories() {
  const box = h('div', { class: 'stack' });
  const draw = () => {
    const own = app.categories.filter(c => c.custom);
    const name = field({ label: 'Name', required: 'Give the category a name.', attrs: { maxlength: 30 }, hint: 'For example: Kids, Stokvel, Side hustle.' });
    const emoji = field({ label: 'Emoji', optional: true, attrs: { maxlength: 8 }, hint: 'One emoji to recognise it by.' });
    replace(box,
      own.length
        ? h('ul', { class: 'list' }, own.map(c => h('li', { class: 'list-row' },
          h('span', { class: 'emoji', 'aria-hidden': 'true', text: c.emoji }), h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: c.label })),
          h('button', { type: 'button', class: 'btn btn-danger-quiet', text: 'Delete…', onclick: () => removeCategory(c) }))))
        : h('p', { class: 'muted', text: `You use the ${app.categories.length} built-in categories. Add your own for anything they miss.` }),
      h('h3', { class: 'card-title', text: 'Add a category' }),
      inlineForm([name, emoji], 'Add category', async () => {
        const result = await api('/categories', { method: 'POST', body: { name: name.value, emoji: emoji.value || undefined } });
        const known = new Set(app.categories.map(c => c.key));
        app.categories = result.categories;
        // The server tidies the name, so show the one it kept.
        toast(`${result.categories.find(c => !known.has(c.key))?.label || name.value} added.`);
        draw();
      }));
  };
  function removeCategory(c) {
    const moveTo = field({ label: 'Move its entries to', type: 'select', value: 'other', options: categoriesOf('expense').filter(o => o.key !== c.key).map(o => [o.key, `${o.emoji} ${o.label}`]) });
    formDialog({
      title: `Delete the category ${c.label}?`, submitLabel: 'Delete category', size: 'small', guard: false,
      fields: [moveTo], extra: h('p', { class: 'muted', text: `Entries and bills under ${c.label} move to the category you choose. Its budget and shop rules are removed.` }),
      submit: async () => {
        const result = await api(`/categories/${encodeURIComponent(c.key)}`, { method: 'DELETE', query: { moveTo: moveTo.value } });
        app.categories = result.categories;
        toast(`${c.label} deleted. ${plural(result.moved, 'entry', 'entries')} moved to ${category(result.movedTo).label}.`,
          undoDelete(result.kept, () => loadProfile().then(draw)));
        draw();
      },
    });
  }
  draw();
  return section('categories', 'Your own categories', null, box);
}

function rules() {
  const box = h('div');
  const reload = () => loadInto(box, () => api('/rules'), data => {
    const shop = field({ label: 'Shop', required: 'Type the name of a shop.', attrs: { maxlength: 120, autocomplete: 'off' } });
    const cat = field({ label: 'Always file under', type: 'select', options: categoriesOf('expense').map(c => [c.key, `${c.emoji} ${c.label}`]) });
    const business = checkbox({ label: 'Always a business expense' });
    const past = checkbox({ label: 'Also re-file what is already logged from this shop', checked: true });
    return h('div', { class: 'stack' },
      data.rules.length
        ? h('ul', { class: 'list' }, data.rules.map(r => h('li', { class: 'list-row' },
          h('span', { class: 'emoji', 'aria-hidden': 'true', text: category(r.category).emoji }),
          h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: r.merchant }), h('span', { class: 'list-sub', text: `${category(r.category).label}${r.isBusiness ? ' · business' : ''}` })),
          actionButton(null, async () => { await api(`/rules/${r.id}`, { method: 'DELETE' }); toast(`Rule for ${r.merchant} removed. Entries already filed stay where they are.`); reload(); }, { class: 'icon-btn', iconName: 'trash', title: `Remove the rule for ${r.merchant}` }))))
        : h('p', { class: 'muted', text: 'No rules yet. When you change the category of an entry, the shop is remembered here.' }),
      h('h3', { class: 'card-title', text: 'Add a rule' }),
      inlineForm([shop, cat, h('div', { class: 'wide' }, business, past)], 'Add rule', async () => {
        const result = await api('/rules', { method: 'POST', body: { merchant: shop.value, category: cat.value, ...(business.checked && { isBusiness: true }), applyToPast: past.checked } });
        toast(`${result.rule.merchant} now goes under ${category(result.rule.category).label}.${result.changed ? ` ${plural(result.changed, 'entry was', 'entries were')} re-filed.` : ''}`);
        reload();
      }));
  }, { skeleton: () => skeletonRows(2) });
  reload();
  return section('rules', 'Shop rules', 'What the bot has learned: which category a shop belongs to.', box);
}

// ── Recently deleted ─────────────────────────────────────────────────────────

/** @returns {[string, string, string]} an emoji, what it was, and more about it */
function describeDeleted({ entries, count, total, moved, bills, goal, category: label, trip, account }) {
  if (account) return [{ cash: '💵', savings: '🐷', card: '💳', loan: '📄' }[account.kind] || '🏦', account.name, 'Account. What was logged on it belongs to it again.'];
  if (goal) return ['🐖', goal, 'Savings goal'];
  if (label) return ['🏷️', label, 'Category. What was filed under it goes back to it.'];
  if (trip) return ['🚗', trip.destination ? `Trip to ${trip.destination}` : 'Trip', `${trip.km.toLocaleString('en-US')} km on ${formatDay(trip.date, { today: app.today })}`];
  if (count === 1) return [category(entries[0].category).emoji, `${entries[0].merchant}, ${money(entries[0].total, entries[0].currency)}`, `From ${formatDay(entries[0].date, { today: app.today })}`];
  if (count) return ['📦', `${plural(count, 'entry', 'entries')}, ${money(total)}`, listOf([...entries.map(e => e.merchant), ...(count > entries.length ? [`${count - entries.length} more`] : [])])];
  if (bills.length) return ['🔁', listOf(bills), bills.length === 1 ? 'Bill' : 'Bills'];
  return ['🔁', plural(moved, 'move'), 'Between your accounts'];
}

function deleted(redraw) {
  const box = h('div');
  const localDay = iso => new Intl.DateTimeFormat('en-CA', { timeZone: app.me.timezone }).format(new Date(iso)); // 2026-12-27
  const back = async id => { await bringBack(id); await loadProfile(); redraw(); };
  const reload = () => loadInto(box, () => api('/removed'), ({ removed, days }) => (removed.length
    ? h('div', { class: 'stack' },
      h('ul', { class: 'list' }, removed.map(r => {
        const [emoji, title, about] = describeDeleted(r);
        return h('li', { class: 'list-row' },
          h('span', { class: 'emoji', 'aria-hidden': 'true', text: emoji }),
          h('span', { class: 'list-main' }, h('span', { class: 'list-title', text: title }), h('span', { class: 'list-sub', text: `${about} · deleted ${relativeDay(localDay(r.removedAt), app.today).toLowerCase()}` })),
          actionButton('Bring back', () => back(r.id), { title: `Bring back ${title}` }));
      })),
      h('div', { class: 'row' }, h('button', {
        type: 'button', class: 'btn btn-danger-quiet', text: 'Erase these now…', onclick: () => confirmDialog({
          title: `Erase ${removed.length === 1 ? 'it' : `all ${removed.length}`} for good?`, confirm: 'Erase for good',
          text: `Without this it happens by itself, ${days} days after you deleted something. Slips go as well. This cannot be undone.`,
          work: () => api('/removed', { method: 'DELETE' }),
        }).then(ok => { if (ok) { toast('Erased for good.'); reload(); } }),
      })))
    : h('p', { class: 'muted', text: `Nothing was deleted in the last ${days} days.` })), { skeleton: () => skeletonRows(2) });
  reload();
  return section('deleted', 'Recently deleted', 'Kept for 7 days in case you want it back, and then erased together with its slips.', box);
}

// ── Look ─────────────────────────────────────────────────────────────────────

function appearance() {
  const choice = device.get('theme') || 'system';
  const apply = value => {
    device.set('theme', value);
    const light = value === 'light' || (value === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
    document.documentElement.dataset.theme = light ? 'light' : 'dark';
    document.querySelector('meta[name=theme-color]').content = light ? '#efeee6' : '#08090c';
  };
  return section('look', 'Appearance', null,
    segmented({ label: 'Theme', value: choice, options: [['system', 'Same as my device'], ['light', 'Light'], ['dark', 'Dark']], onChange: apply }));
}

// ── Your data ────────────────────────────────────────────────────────────────

function data() {
  const linkBox = h('div', { role: 'status' });
  const copy = actionButton('Download a copy of my data', async () => {
    const blob = new Blob([JSON.stringify(await api('/me/data', { timeout: 120_000 }), null, 2)], { type: 'application/json' });
    const href = URL.createObjectURL(blob);
    const a = h('a', { href, download: 'my-expense-data.json' });
    document.body.append(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(href), 60_000);
    toast('Downloaded my-expense-data.json.');
  }, { iconName: 'download' });

  const renew = h('button', {
    type: 'button', class: 'btn', text: 'Get a new link…', onclick: () => {
      let fresh;
      confirmDialog({
        title: 'Replace your private link?', danger: false, confirm: 'Make a new link',
        text: 'The link you have now stops working at once, in every chat, browser and home-screen shortcut. This browser stays signed in. Do this if the link may have reached someone else.',
        work: async () => { fresh = (await api('/me/reset-token', { method: 'POST' })).token; setToken(fresh); },
      }).then(ok => {
        if (!ok) return;
        const address = `${location.origin}/#token=${fresh}`;
        replace(linkBox, notice('good', h('strong', { text: 'Your new link is ready.' }),
          h('span', { class: 'small', text: 'The old one no longer works. Copy the new one for your other devices, or send “dashboard” to the bot to get it in WhatsApp.' }),
          // Shown as well as copied: where copying is refused, this is the only place the new link exists.
          h('input', { class: 'input', readOnly: true, value: address, 'aria-label': 'Your new link', onfocus: event => event.target.select() }),
          h('div', { class: 'row' }, h('button', { type: 'button', class: 'btn', onclick: () => copyText(address, 'Link copied. Keep it to yourself.') }, icon('copy', { size: 16 }), 'Copy the new link'))));
      });
    },
  });

  const logOut = h('button', {
    type: 'button', class: 'btn', text: 'Log out on this device…', onclick: () => confirmDialog({
      title: 'Log out on this device?', danger: false, confirm: 'Log out',
      text: 'This browser forgets your link. Nothing is deleted. To come back, open the link from WhatsApp again.',
    }).then(ok => { if (ok) lock('signed-out'); }),
  });

  const erase = h('button', {
    type: 'button', class: 'btn btn-danger-quiet', text: 'Erase my account…', onclick: () => confirmDialog({
      title: 'Erase your account for good?', confirm: 'Erase everything', typed: 'ERASE',
      text: h('div', { class: 'stack-sm' },
        h('p', { text: 'This removes every entry and slip, your budgets, bills, goals, categories, shop rules, trips and what people owe. It cannot be undone, and nobody can bring it back.' }),
        app.household && h('p', { text: `You also leave ${app.household.name}.` }),
        h('p', null, 'Want a copy first? Close this and choose ', h('strong', { text: 'Download a copy of my data' }), '.')),
      work: () => api('/me', { method: 'DELETE', body: { confirm: 'delete' }, timeout: 120_000 }),
    }).then(ok => { if (ok) lock('signed-out'); }),
  });

  return section('data', 'Your data and your link', null,
    h('div', { class: 'stack-sm' }, h('p', { class: 'muted', text: 'Everything you logged, as one file (JSON) you can keep or take elsewhere.' }), h('div', { class: 'row' }, copy)),
    h('hr', { class: 'till' }),
    h('div', { class: 'stack-sm' }, h('p', { class: 'muted', text: 'Your link is the key to this dashboard. Anyone who has it can see and change your entries.' }), h('div', { class: 'row' }, renew, logOut), linkBox),
    h('hr', { class: 'till' }),
    h('div', null, erase));
}
