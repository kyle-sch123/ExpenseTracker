// Transactions: find, check and correct entries. Every filter lives in the address,
// so Back, reload and a bookmarked view all work.

import { h, icon, replace } from '../dom.js';
import { api } from '../api.js';
import { undoDelete } from '../deleted.js';
import { app, category, categoriesOf, loadProfile, memberName } from '../store.js';
import { billText, currencyOptions, money, parseAmount as parseMoney, plural } from '../format.js';
import { formatDay, relativeDay } from '../dates.js';
import { suggestNames } from '../people.js';
import { goBack, link, navigate } from '../router.js';
import { periodLabel, periodPicker, periodQuery, readPeriod, setPeriod } from '../period.js';
import { visit } from '../storage.js';
import { actionButton, checkbox, confirmDialog, empty, field, formDialog, loadInto, skeletonRows, toast, toastError } from '../ui.js';

const SORTS = [['newest', 'Newest first'], ['oldest', 'Oldest first'], ['highest', 'Largest amount'], ['lowest', 'Smallest amount'], ['merchant', 'Shop, A to Z'], ['added', 'Last added']];
const SOURCES = { photo: 'Photo of a slip', pdf: 'PDF', text: 'Typed in chat', voice: 'Voice note', web: 'Added here', import: 'Bank import', recurring: 'Bill, logged by itself', manual: 'Added by hand' };
const OVERLAYS = ['entry', 'new', 'import', 'upload'];
const FILTERS = ['search', 'type', 'category', 'payment', 'tag', 'member', 'source', 'business', 'review', 'view', 'merchant', 'item', 'taxCategory', 'slip', 'invoice', 'account', 'owedBy'];

let listRegion;
let shownList = null;   // the query the list on screen was loaded for
let overlay = null;     // { key, dialog }
let selected = new Set();
let options = null;     // tags and payment methods in use, for the filter sheet

/** Other parts of the app call this after they change entries. */
function refreshList() {
  shownList = null;
  if (listRegion?.isConnected) loadList(new URL(location.href));
}

export function show(root, url, { fresh }) {
  if (fresh || !listRegion?.isConnected) {
    shownList = null;
    selected = new Set();
    listRegion = h('div', { class: 'card card-flush list-card' });
    replace(root, h('div', { class: 'page-head' },
      h('div', null, h('h1', { class: 'page-title', text: 'Transactions' })),
      h('div', { class: 'row' },
        h('a', { class: 'btn', href: withParam(url, 'import', '1'), dataset: { overlay: 'import' } }, icon('file', { size: 18 }), 'Import'),
        h('a', { class: 'btn', href: withParam(url, 'upload', '1'), dataset: { overlay: 'upload' } }, icon('camera', { size: 18 }), 'Upload slips'),
        h('a', { class: 'btn btn-primary', href: withParam(url, 'new', 'expense'), dataset: { overlay: 'new' } }, icon('plus', { size: 18 }), 'Add'))),
    h('div', { id: 'tx-tools', class: 'stack' }), listRegion, h('div', { id: 'tx-bulk' }));
  }
  // The head buttons open on top of whichever filters are set now.
  for (const a of root.querySelectorAll('[data-overlay]')) a.href = withParam(url, a.dataset.overlay, a.dataset.overlay === 'new' ? 'expense' : '1');
  renderTools(root.querySelector('#tx-tools'), url);
  if (listQuery(url) !== shownList) loadList(url);
  showOverlay(url);
}

// Opening something on top of the list is a step in the history, so Back closes it.
document.addEventListener('click', event => {
  const a = event.target.closest?.('a[data-overlay], a[data-entry]');
  if (!a || event.metaKey || event.ctrlKey || event.shiftKey || event.button) return;
  event.preventDefault();
  event.stopPropagation();
  navigate(a.href, { state: { inApp: true } });
}, true);

function withParam(url, key, value) {
  const next = new URL(url);
  for (const k of OVERLAYS) next.searchParams.delete(k);
  if (value) next.searchParams.set(key, value);
  return next.pathname + next.search;
}

const listUrl = url => withParam(url, '', '');
const listQuery = url => new URL(listUrl(url), location.origin).search;

/** Change filters: back to page one, and one history step per change. */
function setFilters(url, changes) {
  const next = new URL(listUrl(url), location.origin);
  for (const [key, value] of Object.entries(changes)) {
    if (value === '' || value === null || value === undefined || value === false) next.searchParams.delete(key);
    else next.searchParams.set(key, value);
  }
  if (!('page' in changes)) next.searchParams.delete('page');
  navigate(next.pathname + next.search);
}

// ── Search, period, filters ──────────────────────────────────────────────────

let searchTimer;

function renderTools(box, url) {
  const q = url.searchParams;
  const period = readPeriod(q, 'all');
  const active = document.activeElement;
  const keepSearchFocus = active?.id === 'tx-search';

  const search = h('input', {
    class: 'input', id: 'tx-search', type: 'search', value: q.get('search') || '', autocomplete: 'off', enterkeyhint: 'search',
    placeholder: 'Shop, item, amount or #tag', 'aria-label': 'Search transactions',
    oninput: () => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => setFilters(new URL(location.href), { search: search.value.trim() }), 400);
    },
  });
  if (keepSearchFocus) {
    // Typing changes the address, which redraws this bar: keep the same box so the cursor stays put.
    const old = box.querySelector('#tx-search');
    if (old) { search.value = old.value; }
  }
  const count = FILTERS.filter(k => k !== 'search' && q.get(k)).length;
  const sort = h('select', { class: 'input', 'aria-label': 'Sort by', onchange: () => setFilters(url, { sort: sort.value === 'newest' ? '' : sort.value }) },
    SORTS.map(([value, text]) => h('option', { value, text, selected: (q.get('sort') || 'newest') === value })));
  const filterButton = h('button', { type: 'button', class: 'btn', onclick: () => openFilters(url) }, icon('filter', { size: 18 }), 'Filters', count > 0 && h('span', { class: 'badge badge-good', text: String(count) }));

  replace(box,
    h('div', { class: 'tx-bar' }, h('div', { class: 'tx-search' }, icon('search', { size: 18 }), search), filterButton, h('div', { class: 'tx-sort' }, sort)),
    periodPicker(period, p => {
      const next = setPeriod(new URL(listUrl(url), location.origin).searchParams, p);
      next.delete('page');
      navigate(`/transactions?${next}`);
    }, { kinds: ['all', 'month', 'week', 'year', 'taxyear', 'custom'] }),
    chips(url, period));
  if (keepSearchFocus) { search.focus(); search.setSelectionRange(search.value.length, search.value.length); }
}

function chips(url, period) {
  const q = url.searchParams;
  const chip = (text, clear) => h('span', { class: 'chip' }, h('span', { class: 'chip-text', text }),
    h('button', { type: 'button', 'aria-label': `Remove filter: ${text}`, onclick: () => setFilters(url, clear) }, icon('close', { size: 14 })));
  const list = [
    q.get('review') && chip('To check', { review: '' }),
    q.get('type') && chip(q.get('type') === 'income' ? 'Money in' : 'Money out', { type: '' }),
    ...(q.get('category') || '').split(',').filter(Boolean).map(key => chip(category(key).label, { category: q.get('category').split(',').filter(k => k !== key).join(',') })),
    q.get('merchant') && chip(`Shop: ${q.get('merchant')}`, { merchant: '' }),
    q.get('item') && chip(`Item: ${q.get('item')}`, { item: '' }),
    q.get('payment') && chip(`Paid by ${q.get('payment')}`, { payment: '' }),
    q.get('account') && chip(`Account: ${app.accounts.find(a => a.id === q.get('account'))?.name || 'removed'}`, { account: '' }),
    q.get('tag') && chip(`#${q.get('tag')}`, { tag: '' }),
    q.get('member') && chip(`By ${memberName(q.get('member'))}`, { member: '' }),
    q.get('source') && chip(SOURCES[q.get('source')] || q.get('source'), { source: '' }),
    q.get('business') && chip(q.get('business') === 'true' ? 'Business' : 'Not business', { business: '' }),
    q.get('taxCategory') && chip(q.get('taxCategory') === 'any' ? 'Kept for tax' : `Tax: ${app.taxCategories.find(t => t.key === q.get('taxCategory'))?.label || q.get('taxCategory')}`, { taxCategory: '' }),
    q.get('slip') && chip(q.get('slip') === 'false' ? 'Without a slip' : 'With a slip', { slip: '' }),
    q.get('invoice') && chip(q.get('invoice') === 'false' ? 'Invoice details missing' : 'Invoice details complete', { invoice: '' }),
    q.get('owedBy') && chip(q.get('owedBy') === 'any' ? 'Still to be paid back' : `Still to be paid back by ${q.get('owedBy')}`, { owedBy: '' }),
    q.get('view') === 'me' && app.household && chip('Just mine', { view: '' }),
  ].filter(Boolean);
  if (!list.length) return null;
  const hasPeriod = period.kind !== 'all';
  return h('div', { class: 'row', role: 'group', 'aria-label': 'Filters in use' }, list,
    h('button', { type: 'button', class: 'btn btn-quiet', text: 'Clear all filters', onclick: () => navigate(link('/transactions', hasPeriod ? periodQuery(period) : {})) }));
}

async function openFilters(url) {
  const q = url.searchParams;
  options ||= await api('/filters').catch(() => ({ tags: [], paymentMethods: [] }));
  const chosen = new Set((q.get('category') || '').split(',').filter(Boolean));
  const any = ['', 'Any'];
  const type = field({ label: 'Money in or out', type: 'select', value: q.get('type') || '', options: [any, ['expense', 'Money out'], ['income', 'Money in']] });
  const payment = field({ label: 'Paid by', type: 'select', value: q.get('payment') || '', options: [any, ...new Set([...options.paymentMethods, q.get('payment')].filter(Boolean))].map(o => (Array.isArray(o) ? o : [o, o])) });
  const tag = field({ label: 'Tag', type: 'select', value: q.get('tag') || '', options: [any, ...new Set([...options.tags, q.get('tag')].filter(Boolean))].map(o => (Array.isArray(o) ? o : [o, `#${o}`])) });
  const account = app.accounts.length > 0 && field({ label: 'Account', type: 'select', value: q.get('account') || '', options: [any, ...app.accounts.map(a => [a.id, a.name])], hint: app.household ? 'Only your own entries belong to your accounts.' : '' });
  const source = field({ label: 'How it was logged', type: 'select', value: q.get('source') || '', options: [any, ...Object.entries(SOURCES)] });
  const business = field({ label: 'Business', type: 'select', value: q.get('business') || '', options: [any, ['true', 'Business only'], ['false', 'Not business']] });
  const member = app.household && field({ label: 'Logged by', type: 'select', value: q.get('view') === 'me' ? app.me.id : q.get('member') || '', options: [['', 'Everyone'], ...app.household.members.map(m => [m.id, m.isYou ? `${m.name} (you)` : m.name])] });
  const review = checkbox({ label: 'Only entries to check', checked: q.get('review') === 'true' });
  const cats = h('fieldset', { class: 'cat-pick wide' }, h('legend', { class: 'field-label', text: 'Categories' }),
    h('div', { class: 'cat-grid' }, app.categories.map(c => h('label', { class: 'cat-option' },
      h('input', { type: 'checkbox', value: c.key, checked: chosen.has(c.key) }), h('span', null, h('span', { 'aria-hidden': 'true', text: `${c.emoji} ` }), c.label)))));
  const dialog = formDialog({
    title: 'Filters', submitLabel: 'Show results',
    fields: [type, business, payment, account, tag, source, member, h('div', { class: 'wide' }, review), cats],
    submit: async () => {
      const mine = member && member.value === app.me.id;
      setFilters(url, {
        type: type.value, payment: payment.value, account: account ? account.value : q.get('account'), tag: tag.value, source: source.value, business: business.value,
        member: mine ? '' : member?.value, view: mine ? 'me' : '', review: review.checked ? 'true' : '',
        category: [...cats.querySelectorAll('input:checked')].map(i => i.value).join(','),
      });
    },
    danger: h('button', { type: 'button', class: 'btn btn-quiet', text: 'Clear all', onclick: () => { dialog.close(); navigate(link('/transactions', periodQuery(readPeriod(q, 'all')))); } }),
  });
}

// ── The list ─────────────────────────────────────────────────────────────────

function loadList(url) {
  const query = Object.fromEntries(new URL(listUrl(url), location.origin).searchParams);
  shownList = listQuery(url);
  selected = new Set();
  renderBulk([]);
  return loadInto(listRegion, () => api('/receipts', { query: { ...query, limit: 50 } }), data => renderList(data, url), { skeleton: () => h('div', { class: 'list-pad' }, skeletonRows(8)) });
}

function renderList(data, url) {
  const q = url.searchParams;
  const filtered = FILTERS.some(k => q.get(k)) || readPeriod(q, 'all').kind !== 'all';
  const head = h('div', { class: 'tx-summary' },
    h('p', { role: 'status' }, h('strong', { text: plural(data.total, 'entry', 'entries') }), data.dividedSlips > 0 && ` with ${plural(data.dividedSlips, 'divided slip')}`,
      filtered && ` · ${periodLabel(readPeriod(q, 'all'))}`),
    h('p', { class: 'row muted' },
      h('span', null, 'Spent ', h('strong', { class: 'num tx-total', text: money(data.spent) })),
      data.received > 0 && h('span', null, 'Received ', h('strong', { class: 'num tx-total', text: money(data.received) })),
      data.getBack > 0 && h('span', null, 'Others pay back ', h('strong', { class: 'num tx-total', text: money(data.getBack) }), h('span', { class: 'small', text: ' (not in Spent)' }))));

  if (!data.entries.length) {
    const onlyToCheck = q.get('review') === 'true' && FILTERS.every(k => k === 'review' || k === 'view' || !q.get(k)) && readPeriod(q, 'all').kind === 'all';
    if (onlyToCheck) {
      return [head, empty({ title: 'All checked', text: 'Nothing needs a second look right now.', actions: [h('button', { type: 'button', class: 'btn btn-primary', text: 'Show all transactions', onclick: () => navigate('/transactions') })] })];
    }
    return [head, filtered
      ? empty({ title: 'Nothing matches these filters', text: 'Try a wider period or fewer filters.', actions: [h('button', { type: 'button', class: 'btn btn-primary', text: 'Clear all filters', onclick: () => navigate('/transactions') })] })
      : empty({
        title: 'No transactions yet', text: 'Everything you log in WhatsApp shows here. You can also add one by hand, upload slips, or import a bank statement.',
        actions: [h('a', { class: 'btn btn-primary', href: '/transactions?new=expense', dataset: { overlay: 'new' }, text: 'Add an expense' }), h('a', { class: 'btn', href: '/transactions?import=1', dataset: { overlay: 'import' }, text: 'Import a statement' })],
      })];
  }

  const mine = data.entries.filter(e => e.isMine);
  const all = h('input', { type: 'checkbox', class: 'checkbox', 'aria-label': 'Select all of your entries on this page' });
  const boxes = new Map();
  const sync = () => {
    all.checked = mine.length > 0 && mine.every(e => selected.has(e.id));
    all.indeterminate = !all.checked && mine.some(e => selected.has(e.id));
    renderBulk(data.entries.filter(e => selected.has(e.id)));
  };
  all.addEventListener('change', () => {
    for (const e of mine) { if (all.checked) selected.add(e.id); else selected.delete(e.id); boxes.get(e.id).checked = all.checked; }
    sync();
  });

  const rows = data.entries.map(e => {
    const cat = category(e.category);
    const box = e.isMine && h('input', {
      type: 'checkbox', class: 'checkbox', 'aria-label': `Select ${e.merchant}, ${money(e.total, e.currency)}`,
      onchange: () => { if (box.checked) selected.add(e.id); else selected.delete(e.id); sync(); },
    });
    if (box) boxes.set(e.id, box);
    const foreign = e.currency !== app.currency;
    return h('li', { class: `tx-row${e.needsReview && e.isMine ? ' needs-check' : ''}` },
      h('span', { class: 'tx-check' }, box ? h('label', { class: 'check-cell' }, box) : h('span', { class: 'check-cell', title: `Logged by ${memberName(e.userId)}` }, icon('users', { size: 16, label: `Logged by ${memberName(e.userId)}` }))),
      h('a', { class: 'tx-link', href: withParam(url, 'entry', e.id), dataset: { entry: e.id } },
        h('span', { class: 'emoji', 'aria-hidden': 'true', text: cat.emoji }),
        h('span', { class: 'tx-main' },
          h('span', { class: 'tx-title', text: e.merchant }),
          h('span', { class: 'tx-sub' },
            h('span', { text: relativeDay(e.date, app.today) }),
            h('span', { text: cat.label }),
            e.paymentMethod && h('span', { text: e.paymentMethod }),
            !e.isMine && h('span', { text: memberName(e.userId) }))),
        h('span', { class: 'tx-flags' },
          e.needsReview && e.isMine && h('span', { class: 'badge badge-warn' }, icon('alert', { size: 13 }), e.reviewReasons.includes('duplicate') ? 'Duplicate?' : 'Check'),
          e.getBack > 0 && h('span', { class: 'badge' }, icon('undo', { size: 13 }), backText(e)),
          e.isBusiness && h('span', { class: 'badge' }, icon('briefcase', { size: 13 }), 'Business'),
          app.household && e.isMine && !e.isShared && h('span', { class: 'badge', title: 'Only you can see this' }, icon('lock', { size: 13 }), 'Private'),
          e.hasFile && h('span', { class: 'flag-icon', title: 'Has a slip' }, icon('slip', { size: 16, label: 'Has a slip' }))),
        h('span', { class: 'tx-amount' },
          // An expense with a minus is money back (a refund): shown like money in, and named.
          h('span', { class: `num ${e.type === 'income' || e.total < 0 ? 'is-in' : ''}`, text: `${e.type === 'income' || e.total < 0 ? '+' : ''}${money(Math.abs(e.total), e.currency)}` }),
          e.type === 'expense' && e.total < 0 && h('span', { class: 'small muted', text: 'refund' }),
          e.slipId && h('span', { class: 'small muted num', title: 'One part of a slip that is divided over categories', text: `of ${money(Math.abs(e.slipTotal), e.currency)}` }),
          foreign && h('span', { class: 'small muted num', text: e.fxRate ? `about ${money(e.homeTotal)}` : 'rate not known yet' }))));
  });

  return [head,
    h('div', { class: 'tx-head', 'aria-hidden': mine.length ? null : 'true' }, mine.length ? h('label', { class: 'check-cell' }, all) : h('span', { class: 'check-cell' }),
      h('span', { class: 'small muted', text: mine.length ? 'Select all on this page' : '' })),
    h('ul', { class: 'tx-list' }, rows),
    pager(data, url)];
}

/** "Acme pays back R 2,450.00": who, when the entry is the person's own and one name covers it. */
function backText(e) {
  const open = (e.debts || []).filter(d => !d.settled);
  const who = open.length === 1 ? open[0].person : (e.debts || []).length === 1 ? e.debts[0].person : 'Others';
  const all = e.getBack >= Math.abs(e.homeTotal);
  return open.length || !(e.debts || []).length ? `${who} ${who === 'Others' ? 'pay' : 'pays'} back ${all ? 'all of it' : money(e.getBack)}` : `${who} paid back ${all ? 'all of it' : money(e.getBack)}`;
}

function pager(data, url) {
  if (data.pages <= 1) return null;
  const to = n => { const next = new URL(listUrl(url), location.origin); next.searchParams.set('page', n); return next.pathname + next.search; };
  const step = (label, n, ok) => (ok
    ? h('a', { class: 'btn', href: to(n), text: label })
    : h('span', { class: 'btn', 'aria-disabled': 'true', text: label }));
  return h('nav', { class: 'pager', 'aria-label': 'Pages' },
    step('Previous', data.page - 1, data.page > 1),
    h('span', { class: 'muted', text: `Page ${data.page} of ${data.pages}` }),
    step('Next', data.page + 1, data.page < data.pages));
}

// ── Changing many at once ────────────────────────────────────────────────────

function renderBulk(entries) {
  const box = document.getElementById('tx-bulk');
  if (!box) return;
  if (!entries.length) { replace(box); return; }
  const ids = entries.map(e => e.id);
  const done = (text, changed, more) => { toast(changed === ids.length ? text : `${text} ${ids.length - changed} could not be changed.`, more); refreshList(); loadProfile().catch(() => {}); };
  const toCheck = entries.filter(e => e.needsReview).length;
  replace(box, h('div', { class: 'bulk', role: 'region', 'aria-label': 'Selected entries' },
    h('strong', { text: `${ids.length} selected` }),
    h('div', { class: 'row' },
      h('button', { type: 'button', class: 'btn', text: 'Change…', onclick: () => openBulkChange(ids, done) }),
      toCheck > 0 && actionButton('Mark as checked', async () => {
        const { changed } = await api('/receipts/bulk', { method: 'POST', body: { ids, action: 'reviewed' } });
        done(`${plural(changed, 'entry', 'entries')} marked as checked.`, changed);
      }),
      h('button', {
        type: 'button', class: 'btn btn-danger-quiet', text: 'Delete…',
        onclick: () => confirmDialog({
          title: `Delete ${plural(ids.length, 'entry', 'entries')}?`,
          text: `${entries.slice(0, 3).map(e => `${e.merchant} (${money(e.total, e.currency)})`).join(', ')}${ids.length > 3 ? ` and ${ids.length - 3} more` : ''} will be deleted, together with their slips. You can bring them back for 7 days, in Settings.`,
          confirm: `Delete ${plural(ids.length, 'entry', 'entries')}`,
          work: async () => {
            const { changed, kept } = await api('/receipts/bulk', { method: 'POST', body: { ids, action: 'delete' } });
            done(`${plural(changed, 'entry', 'entries')} deleted.`, changed, undoDelete(kept, refreshAll));
          },
        }),
      }))));
}

function openBulkChange(ids, done) {
  const keep = ['', 'Leave as it is'];
  const cat = field({ label: 'Category', type: 'select', options: [keep, ...categoriesOf('expense').map(c => [c.key, `${c.emoji} ${c.label}`])], hint: 'Money in keeps its own category.' });
  const payment = field({ label: 'Paid by', type: 'select', options: [keep, ...app.paymentMethods.map(p => [p, p])] });
  const date = field({ label: 'Date', type: 'date', optional: true, attrs: { max: app.today } });
  const tags = field({ label: 'Add tags', optional: true, hint: 'Separate with spaces, for example: holiday work', attrs: { autocapitalize: 'off' }, class: 'wide' });
  const business = field({ label: 'Business', type: 'select', options: [keep, ['true', 'Business'], ['false', 'Not business']] });
  const tax = field({ label: 'Keep for tax as', type: 'select', options: [keep, ['none', 'Nothing'], ...app.taxCategories.map(t => [t.key, t.label])] });
  const sharing = app.household && field({ label: 'Who can see them', type: 'select', options: [keep, ['false', `Shared with ${app.household.name}`], ['true', 'Only me']] });
  formDialog({
    title: `Change ${plural(ids.length, 'entry', 'entries')}`, submitLabel: 'Save changes',
    fields: [cat, payment, date, business, tax, sharing, tags],
    submit: async () => {
      const patch = {
        ...(cat.value && { category: cat.value }), ...(payment.value && { paymentMethod: payment.value }), ...(date.value && { date: date.value }),
        ...(business.value && { isBusiness: business.value === 'true' }), ...(tax.value && { taxCategory: tax.value === 'none' ? null : tax.value }),
        ...(sharing?.value && { isPrivate: sharing.value === 'true' }), ...(tags.value && { addTags: tags.value.split(/[\s,]+/).filter(Boolean) }),
      };
      if (!Object.keys(patch).length) throw new Error('Choose at least one thing to change.');
      const { changed } = await api('/receipts/bulk', { method: 'POST', body: { ids, patch } });
      done(`${plural(changed, 'entry', 'entries')} changed.`, changed);
    },
  });
}

// ── What opens on top of the list ────────────────────────────────────────────

async function showOverlay(url) {
  const key = OVERLAYS.map(k => url.searchParams.get(k) && `${k}=${url.searchParams.get(k)}`).find(Boolean) || null;
  if (overlay?.key === key) return;
  if (overlay) {
    if (overlay.dialog.isDirty?.()) {
      // Back was pressed over unsaved changes: put the address back and ask, as Escape does.
      history.pushState({ inApp: true }, '', overlay.href);
      overlay.dialog.tryClose();
      return;
    }
    const old = overlay; overlay = null; old.dialog.close();
  }
  if (!key || url.pathname !== '/transactions') return;
  const back = () => { if (overlay?.key === key) { overlay = null; goBack(listUrl(new URL(location.href))); } };
  const [kind, value] = key.split('=');
  const holder = overlay = { key, href: url.pathname + url.search, dialog: { close() {} } };
  try {
    let dialog;
    if (kind === 'entry') dialog = await (await import('./entry.js')).openEntry(value, { onClose: back, onChange: refreshAll });
    else if (kind === 'new') dialog = openNew(value === 'income' ? 'income' : 'expense', back);
    else if (kind === 'import') dialog = (await import('./import.js')).openImport({ onClose: back, onChange: refreshAll });
    else dialog = (await import('./upload.js')).openUpload({ onClose: back, onChange: refreshAll });
    if (overlay === holder) holder.dialog = dialog; else dialog.close();
  } catch (err) {
    if (overlay === holder) { overlay = null; navigate(listUrl(url), { replace: true }); }
    toastError(err);
  }
}

/** Another page is shown: what was open on top of the list goes with it (after asking, if it has changes). */
export const leave = url => showOverlay(url);

function refreshAll() {
  refreshList();
  options = null;
  loadProfile().catch(() => {});
}

// ── Add by hand ──────────────────────────────────────────────────────────────

const DRAFT = 'draft:new-entry';
const AUTO = 'auto'; // the account follows the way of paying

function openNew(startType, onClose) {
  const draft = visit.getJson(DRAFT) || {};
  let type = draft.type || startType;
  const isIncome = () => type === 'income';
  const catOptions = () => categoriesOf(type).map(c => [c.key, `${c.emoji} ${c.label}`]);

  const typeField = field({ label: 'Kind', type: 'select', value: type, options: [['expense', 'Money out (expense)'], ['income', 'Money in (income)']] });
  const amount = field({
    label: 'Amount', type: 'money', value: draft.amount || '', required: 'Enter the amount, for example 45.50.',
    validate: v => (parseMoney(v) === null ? 'Use numbers only, for example 1299.50.' : parseMoney(v) === 0 ? 'The amount cannot be zero.' : null), class: 'half',
  });
  const currency = field({ label: 'Currency', type: 'select', value: draft.currency || app.currency, options: currencyOptions(), class: 'half' });
  const merchant = field({ label: 'Shop or description', value: draft.merchant || '', required: 'Say where the money went, for example Checkers.', attrs: { maxlength: 120, autocomplete: 'off' }, class: 'wide' });
  const date = field({ label: 'Date', type: 'date', value: draft.date || app.today, required: 'Choose the day it happened.', attrs: { max: app.today }, class: 'half' });
  const cat = field({ label: 'Category', type: 'select', value: draft.category || '', options: [['', 'Choose for me'], ...catOptions()] });
  const payment = field({ label: 'Paid by', type: 'select', value: draft.paymentMethod || '', options: [['', 'Not set'], ...app.paymentMethods.map(p => [p, p])], class: 'half' });
  const account = app.accounts.length > 0 && field({ label: 'Account', type: 'select', value: draft.account ?? AUTO, options: [[AUTO, 'By how you paid'], ...app.accounts.map(a => [a.id, a.name]), ['', 'No account']], hint: 'Its balance moves with this entry.' });
  const claimFrom = suggestNames(field({ label: 'Someone pays it back', optional: true, value: draft.claimFrom || '', hint: 'An employer, a client, the medical aid. That part is then not counted as your spending.', attrs: { maxlength: 40, autocomplete: 'off' } }));
  const claimAmount = field({ label: 'How much of it', type: 'money', optional: true, value: draft.claimAmount || '', hint: 'Leave empty if they pay all of it.', validate: v => (!(parseMoney(v) > 0) ? 'Use numbers only, for example 480.' : null) });
  const showClaim = () => { claimFrom.hidden = isIncome(); claimAmount.hidden = isIncome() || !claimFrom.value; };
  claimFrom.input.addEventListener('input', showClaim);
  const tags = field({ label: 'Tags', optional: true, value: draft.tags || '', hint: 'Separate with spaces.', attrs: { autocapitalize: 'off' }, class: 'wide' });
  const note = field({ label: 'Note', type: 'textarea', optional: true, value: draft.note || '', attrs: { maxlength: 500, rows: 2 }, class: 'wide' });
  const business = checkbox({ label: 'This is a business expense', hint: 'It is kept for your tax-year report.', checked: draft.isBusiness });
  const isPrivate = app.household && checkbox({ label: 'Keep it private', hint: `${app.household.name} will not see it.`, checked: draft.isPrivate });

  typeField.input.addEventListener('change', () => {
    type = typeField.value;
    replace(cat.input, [['', 'Choose for me'], ...catOptions()].map(([value, text]) => h('option', { value, text })));
    business.hidden = isIncome();
    showClaim();
    dialog.setTitle(isIncome() ? 'Add money in' : 'Add an expense');
  });

  const values = () => ({
    type, amount: amount.value, currency: currency.value, merchant: merchant.value, date: date.value, category: cat.value,
    paymentMethod: payment.value, account: account ? account.value : AUTO, claimFrom: isIncome() ? '' : claimFrom.value, claimAmount: claimAmount.hidden ? '' : claimAmount.value, tags: tags.value, note: note.value, isBusiness: business.checked && !isIncome(), isPrivate: Boolean(isPrivate?.checked),
  });
  let saved = false;
  const dialog = formDialog({
    title: type === 'income' ? 'Add money in' : 'Add an expense', submitLabel: 'Save',
    guard: false,
    fields: [amount, currency, merchant, date, payment, account, typeField, cat, claimFrom, claimAmount, tags, note],
    extra: h('div', null, business, isPrivate),
    onClose: () => {
      // Closing by accident (or a reload) should not cost what was typed.
      if (!saved && (amount.value || merchant.value)) visit.setJson(DRAFT, values());
      onClose();
    },
    submit: async () => {
      const v = values();
      const result = await api('/receipts', {
        method: 'POST', query: { check: 'true' },
        body: {
          ...v, amount: parseMoney(v.amount), category: v.category || undefined, paymentMethod: v.paymentMethod || undefined, tags: v.tags.split(/[\s,]+/).filter(Boolean),
          account: undefined, ...(v.account !== AUTO && { accountId: v.account || null }),
          claimFrom: v.claimFrom || undefined, claimAmount: v.claimFrom && v.claimAmount ? parseMoney(v.claimAmount) : undefined,
        },
      });
      saved = true;
      visit.remove(DRAFT);
      refreshAll();
      announceSaved(result);
    },
  });
  business.hidden = isIncome();
  showClaim();
  dialog.el.addEventListener('input', () => visit.setJson(DRAFT, values()));
  if (draft.amount || draft.merchant) toast('Picked up where you left off.', { action: 'Start again', onAction: () => {
    visit.remove(DRAFT);
    for (const f of [amount, merchant, tags, note]) f.input.value = '';
    date.input.value = app.today;
    amount.input.focus();
  } });
  return dialog;
}

/** After a save: say what happened, including what the server noticed (a duplicate, a bill paid, a budget passed). */
function announceSaved({ entry, duplicate, bill, alerts }) {
  const what = `${entry.merchant}, ${money(entry.total, entry.currency)}`;
  if (duplicate) {
    toast(`Saved ${what}. It looks like one you already have from ${formatDay(duplicate.date, { today: app.today })}.`, {
      action: 'Compare', seconds: 12, onAction: () => navigate(link('/transactions', { entry: entry.id }), { state: { inApp: true } }),
    });
  } else {
    toast(`Saved ${what}. ${billText(bill)}`);
  }
  for (const text of alerts || []) setTimeout(() => toast(text.replace(/^\S+\s/, ''), { kind: 'error', seconds: 9 }), 600);
}
