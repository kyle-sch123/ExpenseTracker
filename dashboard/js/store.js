// What the whole app shares: the person, their categories and today's date.
// "Today" comes from the server (the person's own time zone), not from this device's clock.

import { api } from './api.js';

export const app = {
  me: null, today: '', currency: 'ZAR', categories: [], household: null, review: 0,
  paymentMethods: [], taxCategories: [], limits: {}, accounts: [],
};

const listeners = new Set();
export const onProfile = fn => listeners.add(fn);

export function setProfile(profile) {
  Object.assign(app, {
    me: profile.user, today: profile.today, currency: profile.user.currency, categories: profile.categories,
    household: profile.household, review: profile.review, paymentMethods: profile.paymentMethods,
    taxCategories: profile.taxCategories, limits: profile.limits, accounts: profile.accounts || [],
  });
  for (const fn of listeners) fn(app);
}

export async function loadProfile() {
  setProfile(await api('/me'));
  return app;
}

/** Label and emoji for a category key, also for ones that were removed since. */
export function category(key) {
  const found = app.categories.find(c => c.key === key);
  if (found) return found;
  if (key === 'total') return { key, label: 'Total spending', emoji: '💰', type: 'expense' };
  const text = String(key || 'other').replace(/[-_]+/g, ' ').trim() || 'other';
  return { key, label: text.charAt(0).toUpperCase() + text.slice(1), emoji: '📦', type: 'expense' };
}

export const categoriesOf = type => app.categories.filter(c => c.type === type);
export const memberName = id => app.household?.members.find(m => m.id === id)?.name || 'Someone';
