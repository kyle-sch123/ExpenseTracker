// Reports: getting things out. Downloads, the tax year, the travel logbook and price history.

import { h, icon, replace } from '../dom.js';
import { api, ApiError } from '../api.js';
import { app } from '../store.js';
import { money, moneyShort, parseAmount, plural } from '../format.js';
import { diffDays, formatDay, taxYearOf } from '../dates.js';
import { link, navigate } from '../router.js';
import { periodLabel, periodPicker, periodQuery, readPeriod, setPeriod } from '../period.js';
import { dotChart } from '../charts.js';
import { actionButton, busy, checkbox, confirmDialog, empty, field, formAlert, formDialog, loadInto, notice, skeletonRows, toast } from '../ui.js';

const TABS = [['downloads', 'Downloads'], ['tax', 'Tax year'], ['logbook', 'Logbook'], ['prices', 'Prices']];
const RENDER = { downloads, tax, logbook, prices };

let region;

export function show(root, url) {
  const tab = TABS.some(([key]) => key === url.searchParams.get('tab')) ? url.searchParams.get('tab') : 'downloads';
  region = h('div', { class: 'stack' });
  replace(root,
    h('div', { class: 'page-head' }, h('div', null, h('h1', { class: 'page-title', text: 'Reports' }))),
    h('nav', { class: 'tabs', 'aria-label': 'Kinds of report' }, TABS.map(([key, label]) => h('a', { href: link('/reports', { tab: key }), 'aria-current': key === tab ? 'page' : null, text: label }))),
    region);
  RENDER[tab](url);
}

// ── Getting a file ───────────────────────────────────────────────────────────

/**
 * Ask the server to prepare a file, then fetch it. The address works once and holds no token.
 * A ZIP of slips can be very large, so the browser downloads that one itself instead of
 * holding it in memory first.
 */
async function download(body) {
  const { url } = await api('/exports', { method: 'POST', body });
  if (body.format === 'zip') { location.assign(url); return; }
  let response;
  try { response = await fetch(url); } catch { throw new ApiError('No connection. Check your data or Wi-Fi, then try again.'); }
  if (!response.ok) throw new ApiError((await response.text().catch(() => '')) || 'The file could not be made. Please try again.', { status: response.status });
  const name = /filename="?([^";]+)"?/.exec(response.headers.get('content-disposition') || '')?.[1] || `expenses.${body.format}`;
  const href = URL.createObjectURL(await response.blob());
  const a = h('a', { href, download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(href), 60_000);
  toast(`Downloaded ${name}.`);
}

const FORMATS = [
  ['xlsx', 'Excel', 'A spreadsheet with every entry and its items. Good for an accountant.'],
  ['pdf', 'PDF', 'A report to read, print or send.'],
  ['csv', 'CSV', 'Plain rows for any other program.'],
  ['zip', 'ZIP of slips', 'Every slip picture and PDF in the period, with a list.'],
];

function formatButtons(bodyOf, alertBox, countOf) {
  return h('div', { class: 'grid grid-2' }, FORMATS.map(([format, label, text]) => {
    const button = h('button', { type: 'button', class: 'download' }, icon('download'),
      h('span', { class: 'list-main' }, h('strong', { text: `Download ${label}` }), h('span', { class: 'small muted', text })));
    button.addEventListener('click', () => busy(button, async () => {
      replace(alertBox);
      try {
        if (countOf && countOf() === 0) throw new ApiError('There is nothing to download for that period and those filters. Choose a wider period.');
        await download({ format, ...bodyOf() });
      } catch (err) {
        replace(alertBox, formAlert(err.message));
      }
    }));
    return button;
  }));
}

function downloads(url) {
  const q = url.searchParams;
  const period = readPeriod(q, 'month');
  const all = q.get('all') === '1';
  const type = field({ label: 'Money in or out', type: 'select', value: q.get('type') || '', options: [['', 'Both'], ['expense', 'Money out'], ['income', 'Money in']] });
  const cat = field({ label: 'Category', type: 'select', value: q.get('category') || '', options: [['', 'All categories'], ...app.categories.map(c => [c.key, `${c.emoji} ${c.label}`])] });
  const business = field({ label: 'Business', type: 'select', value: q.get('business') || '', options: [['', 'Everything'], ['true', 'Business only'], ['false', 'Not business']] });
  const view = app.household && field({ label: 'Whose', type: 'select', value: q.get('view') || '', options: [['', `Everyone in ${app.household.name}`], ['me', 'Just mine']] });
  const filters = () => ({ type: type.value, category: cat.value, business: business.value, view: view?.value || '' });
  const when = () => (all ? { to: app.today } : periodQuery(period));
  const go = (p, isAll = false) => {
    const next = setPeriod(new URLSearchParams({ tab: 'downloads' }), p);
    for (const [key, value] of Object.entries(filters())) if (value) next.set(key, value);
    if (isAll) { for (const key of ['month', 'week', 'year', 'taxyear', 'from', 'to']) next.delete(key); next.set('all', '1'); }
    navigate(`/reports?${next}`, { replace: true });
  };
  const summary = h('p', { class: 'muted', role: 'status' });
  const alertBox = h('div', { role: 'alert' });
  let count = null;
  const refresh = async () => {
    count = null;
    summary.textContent = 'Counting…';
    try {
      const data = await api('/receipts', { query: { ...when(), ...filters(), limit: 1 } });
      count = data.total;
      replace(summary, h('strong', { text: plural(data.total, 'entry', 'entries') }), ` in ${all ? 'all time' : periodLabel(period)} · spent ${money(data.spent)} · received ${money(data.received)}. `,
        data.total > 0 && h('a', { href: link('/transactions', { ...(all ? {} : periodQuery(period)), ...filters() }), text: 'See them' }));
    } catch (err) {
      summary.textContent = err.message;
    }
  };
  // A filter only changes the count, so the form stays put (and keeps the focus); the address is updated for reload and Back.
  for (const f of [type, cat, business, view]) {
    f?.input.addEventListener('change', () => {
      const next = new URL(location.href);
      for (const [key, value] of Object.entries(filters())) { if (value) next.searchParams.set(key, value); else next.searchParams.delete(key); }
      history.replaceState(history.state, '', next);
      refresh();
    });
  }
  const allTime = checkbox({ label: 'Everything, from the very first entry', checked: all });
  allTime.input.addEventListener('change', () => go(period, allTime.checked));

  replace(region,
    h('section', { class: 'card stack' },
      h('h2', { class: 'card-title', text: 'What to include' }),
      !all && periodPicker(period, p => go(p)), allTime,
      h('div', { class: 'form-grid' }, type, cat, business, view),
      h('hr', { class: 'till' }), summary),
    h('section', { class: 'stack' }, h('h2', { class: 'card-title', text: 'Download as' }), alertBox,
      formatButtons(() => ({ ...when(), ...filters() }), alertBox, () => count),
      h('p', { class: 'small muted', text: 'Files hold what you see here, in your own currency, with the original amount beside it for foreign money. Download links work once and stop after a minute.' })));
  refresh();
}

// ── Tax year ─────────────────────────────────────────────────────────────────

const yearStepper = (tab, year) => {
  const current = taxYearOf(app.today);
  const to = y => link('/reports', { tab, year: y === current ? '' : y });
  return h('div', { class: 'period-step' },
    h('a', { class: 'icon-btn outlined', href: to(year - 1), 'aria-label': `Earlier: ${year - 1} tax year` }, icon('left')),
    h('span', { class: 'period-label', text: `${year} tax year` }),
    year < current
      ? h('a', { class: 'icon-btn outlined', href: to(year + 1), 'aria-label': `Later: ${year + 1} tax year` }, icon('right'))
      : h('span', { class: 'icon-btn outlined', 'aria-disabled': 'true', role: 'img', 'aria-label': 'This is the current tax year' }, icon('right')));
};

function tax(url) {
  const year = Number(url.searchParams.get('year')) || taxYearOf(app.today);
  loadInto(region, () => api('/tax', { query: { year } }), data => {
    const entries = extra => link('/transactions', { taxyear: year, view: 'me', ...extra });
    const alertBox = h('div', { role: 'alert' });
    const todo = [
      data.withoutSlip > 0 && [`${plural(data.withoutSlip, 'tax entry has', 'tax entries have')} no slip.`, 'SARS can ask for proof of each one. Upload the slip, or keep the paper one for five years.', entries({ slip: 'false', business: 'true' }), 'See business entries without a slip', entries({ slip: 'false', taxCategory: 'any' }), 'See other tax entries without a slip'],
      data.withoutInvoice > 0 && [`${plural(data.withoutInvoice, 'business expense', 'business expenses')} above ${money(data.fullInvoiceAbove, 'ZAR', { decimals: 0 })} ${data.withoutInvoice === 1 ? 'lacks' : 'lack'} a VAT number or invoice number.`, 'Above that amount a full tax invoice is needed. Open the entry and fill both in from the slip.', entries({ invoice: 'false' }), 'See the entries with details missing'],
      data.travel.km > 0 && !data.travel.hasOpening && ['The logbook has no odometer reading for the start of the tax year.', 'SARS asks for the reading on 1 March and on the last day of February.', link('/reports', { tab: 'logbook', year: url.searchParams.get('year') || '' }), 'Add a reading'],
      data.travel.km > 0 && !data.travel.hasClosing && ['The logbook has no closing odometer reading yet.', 'Add it on the last day of February, when the tax year ends.', link('/reports', { tab: 'logbook', year: url.searchParams.get('year') || '' }), 'Open the logbook'],
    ].filter(Boolean);
    const nothing = !data.business.count && !data.others.length && !data.travel.km;
    return [
      h('div', { class: 'spread' }, yearStepper('tax', year), h('span', { class: 'muted small', text: `${formatDay(data.from)} – ${formatDay(data.to)}` })),
      nothing
        ? h('div', { class: 'card' }, empty({
          title: `Nothing marked for tax in ${year}`, text: 'Mark an expense as business, medical, a donation or another tax kind when you log or edit it. It then shows here, ready for tax time.',
          actions: [h('a', { class: 'btn btn-primary', href: entries({}), text: 'Go through this tax year' })],
        }))
        : [
          h('div', { class: 'grid grid-3' },
            h('section', { class: 'card stack-sm' }, h('h2', { class: 'card-title', text: 'Business expenses' }),
              h('a', { class: 'figure num', href: entries({ business: 'true' }), text: money(data.business.total) }),
              h('p', { class: 'small muted', text: `${plural(data.business.count, 'entry', 'entries')} · VAT on the slips ${money(data.business.vat)}` })),
            h('section', { class: 'card stack-sm' }, h('h2', { class: 'card-title', text: 'Work travel' }),
              h('a', { class: 'figure num', href: link('/reports', { tab: 'logbook', year: url.searchParams.get('year') || '' }), text: `${data.travel.km.toLocaleString('en-US')} km` }),
              h('p', { class: 'small muted', text: `Worth ${money(data.travel.value, 'ZAR')} at ${data.travel.isRateMissing ? 'the last known SARS rate: the one for this tax year is not in the app yet.' : 'the SARS rate per kilometre.'}` })),
            h('section', { class: 'card stack-sm' }, h('h2', { class: 'card-title', text: 'Other deductions' }),
              data.others.length
                ? h('ul', { class: 'list' }, data.others.map(o => h('li', { class: 'list-row' },
                  h('a', { class: 'list-main', href: entries({ taxCategory: o.key, business: 'false' }) }, h('span', { class: 'list-title', text: o.label }), h('span', { class: 'list-sub', text: plural(o.count, 'entry', 'entries') })),
                  h('span', { class: 'num', text: money(o.total) }))))
                : h('p', { class: 'small muted', text: 'Nothing marked as medical, donation, home office or retirement.' }))),
          h('section', { class: 'card stack' }, h('h2', { class: 'card-title', text: 'Still missing for SARS' }),
            todo.length
              ? h('ul', { class: 'stack' }, todo.map(([title, text, href, label, href2, label2]) => h('li', { class: 'notice notice-warn' }, icon('alert', { size: 18 }),
                h('div', { class: 'grow stack-sm' }, h('strong', { text: title }), h('span', { class: 'small', text }), h('span', { class: 'row' }, h('a', { href, text: label }), href2 && h('a', { href: href2, text: label2 }))))))
              : notice('good', h('span', { text: 'Nothing is missing: every tax entry has its slip and the invoice details it needs.' }))),
          h('section', { class: 'stack' }, h('h2', { class: 'card-title', text: 'Take it to your accountant' }), alertBox,
            formatButtons(() => ({ taxyear: year, tax: 'true', view: 'me' }), alertBox),
            h('p', { class: 'small muted', text: 'These hold your business expenses and everything else you marked for tax, such as medical costs and donations. The logbook has its own download. This page helps you keep records in order; it is not tax advice.' })),
        ],
    ];
  }, { skeleton: () => skeletonRows(5) });
}

// ── Travel logbook ───────────────────────────────────────────────────────────

function logbook(url) {
  const year = Number(url.searchParams.get('year')) || taxYearOf(app.today);
  const reload = () => loadInto(region, () => api('/trips', { query: { year } }), data => {
    const alertBox = h('div', { role: 'alert' });
    const get = actionButton('Download the logbook (Excel)', async () => {
      replace(alertBox);
      try { await download({ format: 'xlsx', what: 'logbook', taxyear: year }); } catch (err) { replace(alertBox, formAlert(err.message)); }
    }, { iconName: 'download' });
    return [
      h('div', { class: 'spread' }, yearStepper('logbook', year),
        h('div', { class: 'row' },
          h('button', { type: 'button', class: 'btn', text: 'Add odometer reading', onclick: () => readingForm() }),
          h('button', { type: 'button', class: 'btn btn-primary', onclick: () => tripForm() }, icon('plus', { size: 18 }), 'Add a trip'))),
      h('div', { class: 'grid grid-3' },
        h('section', { class: 'card stack-sm' }, h('h2', { class: 'card-title', text: 'Business kilometres' }), h('p', { class: 'figure num', text: `${data.businessKm.toLocaleString('en-US')} km` }),
          h('p', { class: 'small muted', text: data.privateKm > 0 ? `Plus ${data.privateKm.toLocaleString('en-US')} km private trips logged.` : 'Only business trips are logged.' })),
        h('section', { class: 'card stack-sm' }, h('h2', { class: 'card-title', text: 'Worth' }), h('p', { class: 'figure num', text: money(data.claimValue, 'ZAR') }),
          h('p', { class: 'small muted', text: data.isRateMissing ? 'At the last known SARS rate: the one for this tax year is not in the app yet.' : 'Business kilometres at the SARS rate of each trip’s tax year.' })),
        h('section', { class: 'card stack-sm' }, h('h2', { class: 'card-title', text: 'Odometer' }),
          h('p', { class: 'figure num', text: data.totalKm !== null ? `${data.totalKm.toLocaleString('en-US')} km` : '–' }),
          h('p', { class: 'small muted', text: data.opening
            ? `Opening ${data.opening.reading.toLocaleString('en-US')} km on ${formatDay(data.opening.date)}${data.closing ? `, closing ${data.closing.reading.toLocaleString('en-US')} km on ${formatDay(data.closing.date)}.` : '. Add the closing reading at the end of February.'}`
            : 'No reading yet. SARS asks for the reading at the start and the end of the tax year.' }))),
      h('section', { class: 'card card-flush' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: plural(data.trips.length, 'trip') })),
        data.trips.length
          ? h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
            h('thead', null, h('tr', null, ['Date', 'From', 'To', 'Reason', 'Kind'].map(text => h('th', { scope: 'col', text })), h('th', { scope: 'col', class: 'right', text: 'Distance' }), h('th', { scope: 'col' }, h('span', { class: 'sr-only', text: 'Remove' })))),
            h('tbody', null, data.trips.map(t => h('tr', null,
              h('td', { class: 'nowrap', text: formatDay(t.date, { today: app.today }) }), h('td', { text: t.origin || '–' }), h('td', { text: t.destination || '–' }), h('td', { text: t.reason || '–' }),
              h('td', { text: t.isBusiness ? 'Business' : 'Private' }), h('td', { class: 'right num', text: `${t.km.toLocaleString('en-US')} km` }),
              h('td', { class: 'right' }, h('button', {
                type: 'button', class: 'icon-btn', 'aria-label': `Remove the trip of ${formatDay(t.date)} to ${t.destination || 'somewhere'}`, onclick: () => confirmDialog({
                  title: `Remove the trip of ${formatDay(t.date)}?`, text: `${t.km} km${t.destination ? ` to ${t.destination}` : ''} is taken out of the logbook.`,
                  confirm: 'Remove trip', work: () => api(`/trips/${t.id}`, { method: 'DELETE' }),
                }).then(ok => { if (ok) { toast('Trip removed.'); reload(); } }),
              }, icon('trash', { size: 18 }))))))))
          : empty({ title: 'No trips in this tax year', text: 'Log each business trip with its distance, where it went and why. That is what SARS asks for in a logbook.', actions: [h('button', { type: 'button', class: 'btn btn-primary', text: 'Add a trip', onclick: () => tripForm() })] })),
      data.readings.length > 0 && h('section', { class: 'card stack-sm' }, h('h2', { class: 'card-title', text: 'Odometer readings' }),
        h('ul', { class: 'list' }, data.readings.map(r => h('li', { class: 'list-row' }, h('span', { class: 'list-main', text: formatDay(r.date) }), h('span', { class: 'num', text: `${r.reading.toLocaleString('en-US')} km` }))))),
      alertBox, h('div', { class: 'row' }, get),
    ];
  }, { skeleton: () => skeletonRows(5) });
  reload();

  function tripForm() {
    const date = field({ label: 'Date', type: 'date', value: app.today, required: 'Choose the day of the trip.', attrs: { max: app.today } });
    const km = field({ label: 'Distance in km', type: 'money', required: 'Enter the distance, for example 46.', validate: v => (!(parseAmount(v) > 0) ? 'Enter the distance as a number, for example 46.' : parseAmount(v) > 5000 ? 'A single trip can be up to 5,000 km.' : null) });
    const origin = field({ label: 'From', optional: true, attrs: { maxlength: 120 } });
    const destination = field({ label: 'To', optional: true, attrs: { maxlength: 120 } });
    const reason = field({ label: 'Reason', optional: true, hint: 'For example: client meeting.', attrs: { maxlength: 200 }, class: 'wide' });
    const isBusiness = checkbox({ label: 'Business trip', hint: 'Untick for a private trip you want in the logbook.', checked: true });
    formDialog({
      title: 'Add a trip', submitLabel: 'Add trip', fields: [date, km, origin, destination, reason], extra: isBusiness,
      submit: async () => {
        await api('/trips', { method: 'POST', body: { date: date.value, km: parseAmount(km.value), origin: origin.value, destination: destination.value, reason: reason.value, isBusiness: isBusiness.checked } });
        toast('Trip added.');
        if (taxYearOf(date.value) !== year) navigate(link('/reports', { tab: 'logbook', year: taxYearOf(date.value) })); else reload();
      },
    });
  }

  function readingForm() {
    const reading = field({ label: 'Odometer reading in km', type: 'money', required: 'Enter what the odometer shows, for example 45210.', validate: v => (!(parseAmount(v) > 0) ? 'Enter the reading as a number.' : null) });
    const date = field({ label: 'Date', type: 'date', value: app.today, required: 'Choose the day you read it.', attrs: { max: app.today } });
    formDialog({
      title: 'Add an odometer reading', submitLabel: 'Save reading', size: 'small', fields: [reading, date],
      submit: async () => { await api('/odometer', { method: 'POST', body: { reading: parseAmount(reading.value), date: date.value } }); toast('Reading saved.'); reload(); },
    });
  }
}

// ── Prices ───────────────────────────────────────────────────────────────────

function prices(url) {
  const item = (url.searchParams.get('item') || '').trim();
  const results = h('div', { class: 'stack' });
  const search = field({ label: 'Product', type: 'search', value: item, hint: 'Type part of a name from your slips, such as milk or bread.', required: 'Type at least two letters.', validate: v => (v.length < 2 ? 'Type at least two letters.' : null), attrs: { enterkeyhint: 'search', autocomplete: 'off' } });
  const form = h('form', { class: 'price-search', onsubmit: event => { event.preventDefault(); if (search.check()) navigate(link('/reports', { tab: 'prices', item: search.value })); else search.input.focus(); } },
    search, h('button', { type: 'submit', class: 'btn btn-primary' }, icon('search', { size: 18 }), 'Look up'));
  replace(region, h('section', { class: 'card stack' }, h('h2', { class: 'card-title', text: 'What did it cost, and where?' }), form), results);
  if (item.length < 2) {
    replace(results, h('div', { class: 'card' }, empty({ title: 'Look up a product', text: 'Prices come from the item lines on slips you sent. The more slips with items, the more there is to compare.' })));
    return;
  }
  loadInto(results, () => api('/prices', { query: { item } }), data => {
    if (!data.prices.length) {
      return h('div', { class: 'card' }, empty({ title: `No slip lines match “${item}”`, text: 'Try a shorter word, or the way the shop prints it on the slip.', actions: [h('button', { type: 'button', class: 'btn', text: 'Clear the search', onclick: () => navigate('/reports?tab=prices') })] }));
    }
    const list = data.prices; // newest first
    const first = list[list.length - 1].date;
    const span = Math.max(1, diffDays(list[0].date, first));
    const shops = [...Map.groupBy(list, p => p.merchant)].map(([merchant, lines]) => {
      const values = lines.map(l => l.price);
      return { merchant, latest: lines[0], low: Math.min(...values), high: Math.max(...values), count: lines.length, currency: lines[0].currency };
    }).sort((a, b) => a.latest.price - b.latest.price);
    const names = new Set(list.map(l => l.name.toLowerCase()));
    return [
      names.size > 1 && notice('info', h('span', { text: `${names.size} different products match, so prices may not be like for like. Type more of the name to narrow it down.` })),
      h('section', { class: 'card stack' }, h('h2', { class: 'card-title', text: `By shop, cheapest last time first` }),
        h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
          h('thead', null, h('tr', null, h('th', { scope: 'col', text: 'Shop' }), h('th', { scope: 'col', class: 'right', text: 'Last paid' }), h('th', { scope: 'col', class: 'right', text: 'Lowest' }), h('th', { scope: 'col', class: 'right', text: 'Highest' }), h('th', { scope: 'col', class: 'right', text: 'Times' }))),
          h('tbody', null, shops.map((s, i) => h('tr', null,
            h('td', null, h('a', { href: link('/transactions', { merchant: s.merchant, item }), text: s.merchant }), i === 0 && shops.length > 1 && h('span', { class: 'badge badge-good push-left' }, icon('check', { size: 13 }), 'Cheapest')),
            h('td', { class: 'right' }, h('span', { class: 'num', text: money(s.latest.price, s.currency) }), h('br'), h('span', { class: 'small muted', text: formatDay(s.latest.date, { today: app.today }) })),
            h('td', { class: 'right num', text: money(s.low, s.currency) }), h('td', { class: 'right num', text: money(s.high, s.currency) }), h('td', { class: 'right num', text: String(s.count) }))))))),
      list.length > 1 && h('section', { class: 'card stack' }, h('h2', { class: 'card-title', text: 'Price each time it was bought' }),
        dotChart({
          count: span + 1, formatAxis: v => moneyShort(v, list[0].currency),
          ticks: [{ index: 0, label: formatDay(first, { today: app.today }) }, { index: span, label: formatDay(list[0].date, { today: app.today }) }],
          points: list.map(p => ({ index: diffDays(p.date, first), value: p.price, tip: () => [h('strong', { text: p.merchant }), h('span', { text: `${money(p.price, p.currency)} · ${formatDay(p.date, { today: app.today })}` }), h('span', { class: 'muted', text: p.name })] })),
          summary: `${list.length} prices for ${item} between ${formatDay(first)} and ${formatDay(list[0].date)}, from ${money(Math.min(...list.map(p => p.price)), list[0].currency)} to ${money(Math.max(...list.map(p => p.price)), list[0].currency)}. The table below lists each one.`,
        })),
      h('section', { class: 'card card-flush' }, h('div', { class: 'card-head' }, h('h2', { class: 'card-title', text: `${plural(list.length, 'time')} on a slip` })),
        h('div', { class: 'table-wrap' }, h('table', { class: 'table' },
          h('thead', null, h('tr', null, h('th', { scope: 'col', text: 'Date' }), h('th', { scope: 'col', text: 'Shop' }), h('th', { scope: 'col', text: 'On the slip' }), h('th', { scope: 'col', class: 'right', text: 'Price each' }))),
          h('tbody', null, list.slice(0, 60).map(p => h('tr', null, h('td', { class: 'nowrap', text: formatDay(p.date, { today: app.today }) }), h('td', { text: p.merchant }),
            h('td', { text: p.quantity !== 1 ? `${p.name} × ${p.quantity}` : p.name }), h('td', { class: 'right num', text: money(p.price, p.currency) }))))))),
    ];
  }, { skeleton: () => skeletonRows(5) });
}
