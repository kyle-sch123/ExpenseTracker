// Start-up: the session, the five pages and moving between them.

import { focusPage, h, icon, replace } from './dom.js';
import { whenLocked } from './api.js';
import { clearToken, getToken, readTokenFromAddress } from './session.js';
import { app, loadProfile, onProfile } from './store.js';
import { visit } from './storage.js';
import { actionButton } from './ui.js';
import { navigate, onRoute } from './router.js';

const PAGES = [
  { path: '/', label: 'Overview', icon: 'M3 10l7-6 7 6v7h-4.5v-4.5h-5V17H3v-7z', load: () => import('./pages/overview.js') },
  { path: '/transactions', label: 'Transactions', icon: 'M3 5h14M3 10h14M3 15h9', load: () => import('./pages/transactions.js') },
  { path: '/plan', label: 'Plan', icon: 'M10 18a8 8 0 100-16 8 8 0 000 16zM10 10V2M10 10l6 5', load: () => import('./pages/plan.js') },
  { path: '/reports', label: 'Reports', icon: 'M4 17V9M10 17V3M16 17v-5', load: () => import('./pages/reports.js') },
  { path: '/settings', label: 'Settings', icon: 'M3 6h8M15 6h2M3 14h2M9 14h8M13 4v4M7 12v4', load: () => import('./pages/settings.js') },
];

const shell = document.getElementById('shell');
const gate = document.getElementById('gate');
const page = document.getElementById('page');
const main = document.getElementById('main');

// ── Moving between pages ─────────────────────────────────────────────────────

let shownPath = null;
let shownModule = null;

// "Just me" or "Everyone" is one choice for the visit: these pages show it, and the menu takes it along.
const VIEW_PAGES = ['/', '/transactions'];
const VIEW = 'view';

function keepView(url, path, changed) {
  if (!VIEW_PAGES.includes(path)) return;
  // Arriving through a link that names no one (a shared budget's entries) is not a change of mind.
  if (url.searchParams.get('view') === 'me') visit.set(VIEW, 'me');
  else if (!changed) visit.set(VIEW, 'all');
  const mine = app.household && visit.get(VIEW) === 'me';
  for (const a of document.querySelectorAll('[data-nav] a')) {
    if (VIEW_PAGES.includes(a.pathname)) a.search = mine ? '?view=me' : '';
  }
}

async function route() {
  const url = new URL(location.href);
  const found = PAGES.find(p => p.path === url.pathname) || PAGES[0];
  for (const link of document.querySelectorAll('[data-nav] a')) {
    if (link.pathname === found.path) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  document.title = `${found.label} · Expenses`;
  const changed = shownPath !== found.path;
  shownPath = found.path;
  keepView(url, found.path, changed);
  try {
    const module = await found.load();
    if (shownPath !== found.path) return; // moved on while the page's code was loading
    if (changed) {
      shownModule?.leave?.(url); // a page may have something open on top of itself
      shownModule = module;
      if (page.contains(document.activeElement)) focusPage();
      replace(page);
      scrollTo(0, 0);
    }
    module.show(page, url, { fresh: changed });
    if (changed && document.activeElement === document.body) main.focus({ preventScroll: true });
  } catch (err) {
    // Usually a failed download of the page's code on a weak connection.
    console.error(err);
    replace(page, h('div', { class: 'card' }, h('div', { class: 'empty', role: 'alert' },
      h('h1', { class: 'empty-title', text: 'This page did not load' }),
      h('p', { class: 'muted', text: 'Check your connection, then try again.' }),
      h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', type: 'button', text: 'Try again', onclick: () => location.reload() })))));
  }
}

// Plain links to pages of the app are handled here, so the page does not reload.
document.addEventListener('click', event => {
  const link = event.target.closest?.('a[href]');
  if (!link || event.defaultPrevented || event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  if (link.target || link.hasAttribute('download') || link.origin !== location.origin) return;
  if (!PAGES.some(p => p.path === link.pathname)) return;
  if (link.hash && link.pathname === location.pathname && link.search === location.search) return; // the skip link
  event.preventDefault();
  navigate(link.href);
});
window.addEventListener('popstate', route);
onRoute(route);

function buildNav() {
  for (const nav of document.querySelectorAll('[data-nav]')) {
    replace(nav, PAGES.map(p => {
      const glyph = icon('plus', { size: 22 });
      glyph.firstChild.setAttribute('d', p.icon);
      const link = h('a', { href: p.path }, glyph, h('span', { text: p.label }));
      if (p.path === '/transactions') link.append(h('span', { class: 'nav-count', dataset: { review: '' }, hidden: true }));
      return link;
    }));
  }
}

onProfile(() => {
  for (const badge of document.querySelectorAll('[data-review]')) {
    badge.hidden = !app.review;
    replace(badge, String(app.review), h('span', { class: 'sr-only', text: ' to check' }));
  }
  document.getElementById('side-foot').textContent = app.household ? `${app.me.name || 'You'} · ${app.household.name}` : app.me.name || '';
});

// ── Without a working link ───────────────────────────────────────────────────

function showGate(kind, error) {
  shell.hidden = true;
  for (const dialog of document.querySelectorAll('dialog[open]')) dialog.remove();
  const content = {
    'signed-out': () => [
      h('h1', { class: 'gate-title', text: kind === 'expired' ? 'This link no longer works' : 'Open your dashboard from WhatsApp' }),
      h('p', { class: 'muted', text: kind === 'expired' ? 'A newer link replaced it, or it was switched off. Here is how to get a new one:' : 'This page opens with your own private link. Here is how to get it:' }),
      h('ol', { class: 'gate-steps' },
        h('li', null, h('span', { text: 'Open your chat with the expense bot on WhatsApp.' })),
        h('li', null, h('span', null, 'Send the word ', h('strong', { class: 'say', text: 'dashboard' }), '.')),
        h('li', null, h('span', { text: 'Tap the link it sends back.' }))),
      h('p', { class: 'muted small', text: 'The link is yours alone. Anyone who has it can see your spending, so do not pass it on.' }),
    ],
    blocked: () => [
      h('h1', { class: 'gate-title', text: 'Your access is not active' }),
      h('p', { class: 'muted', text: 'Your account is still waiting for approval, or it was switched off. Please ask the person who runs the bot to let you in.' }),
      h('div', { class: 'row' }, h('button', { class: 'btn btn-primary', type: 'button', text: 'Try again', onclick: () => location.reload() })),
    ],
    offline: () => [
      h('h1', { class: 'gate-title', text: 'The dashboard did not load' }),
      h('p', { class: 'muted', text: error?.message || 'Check your connection, then try again.' }),
      h('div', { class: 'row' }, actionButton('Try again', start, { class: 'btn btn-primary' })),
    ],
  }[kind === 'expired' ? 'signed-out' : kind]();
  replace(gate, h('main', { class: 'gate' }, h('div', { class: 'gate-card' },
    h('div', { class: 'brand' }, icon('slip', { size: 22 }), h('span', { text: 'expenses' })), content)));
  document.title = 'Expenses';
}

whenLocked(kind => {
  if (kind !== 'blocked') clearToken();
  showGate(kind);
});

// ── Start ────────────────────────────────────────────────────────────────────

async function start() {
  if (!getToken()) return showGate('signed-out');
  try {
    await loadProfile();
  } catch (err) {
    if (err.status !== 401 && err.status !== 403) showGate('offline', err);
    return undefined;
  }
  replace(gate);
  shell.hidden = false;
  return route();
}

readTokenFromAddress();
buildNav();
start();

// A new link pasted into a tab that is already open only changes the part behind "#".
// Start again with it, so nothing of the earlier person stays on the page.
window.addEventListener('hashchange', () => {
  if (new URLSearchParams(location.hash.slice(1)).has('token')) location.reload();
});

// The service worker only keeps the app's own files for a weak connection. It never stores answers from the API.
if ('serviceWorker' in navigator) {
  window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
}

// Keep "today" and the count of things to check fresh when the tab comes back after a while.
let lastSeen = Date.now();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || shell.hidden || Date.now() - lastSeen < 10 * 60_000) return;
  lastSeen = Date.now();
  loadProfile().catch(() => {});
});
