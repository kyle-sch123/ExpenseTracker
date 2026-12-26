// Names of people they shared something with, offered while typing one.

import { h, replace, uid } from './dom.js';
import { api } from './api.js';

/** Suggest earlier names in this field, so that the same employer or friend is spelled the same every time. */
export function suggestNames(field) {
  const list = h('datalist', { id: uid('names') });
  field.input.setAttribute('list', list.id);
  field.append(list);
  field.input.addEventListener('focus', async () => {
    const { names } = await api('/debts').catch(() => ({ names: [] }));
    replace(list, names.map(name => h('option', { value: name })));
  }, { once: true });
  return field;
}
