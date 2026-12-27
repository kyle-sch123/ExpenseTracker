// One change at a time per person.
//
// Most changes look something up first: what is still open with Sam, how many
// payments are left. Two at the same moment, from the chat and the dashboard or by a
// double click, would both go by the same answer. The app runs as one process, so it
// is enough that they wait for each other here.

import { AsyncLocalStorage } from 'node:async_hooks';

// `request`: the message or web request that is being answered. `turns`: whose data it may change now.
const current = new AsyncLocalStorage();
const queues = new Map(); // by person, the last change in line
let version = 0; // goes up when anything that is remembered changes

/**
 * Answer a message or a web request. What it finds with remember() is looked up once.
 * @template T
 * @param {() => T} work
 * @param {{ onChange?: () => void }} [options] - onChange: called once, before the first change to someone's data
 * @returns {T}
 */
export const answering = (work, { onChange } = {}) => current.run({ request: { known: new Map(), changed: false, onChange }, turns: [] }, work);

function begin(request) {
  const tell = request?.onChange;
  if (!tell) return;
  request.onChange = null;
  tell();
}

/** Whether the message or request that is being answered changed anything so far. */
export const hasChanged = () => Boolean(current.getStore()?.request?.changed);

/**
 * Make a function that changes someone's data wait for their other changes. A change
 * inside a change belongs to the same turn.
 * @template {(user: Object|string, ...args: any[]) => Promise<any>} T
 * @param {T} change - its first argument is the person, or their id
 * @returns {T}
 */
export const inTurn = change => async (user, ...args) => {
  const id = user.id ?? user;
  const { request, turns = [] } = current.getStore() || {};
  if (turns.includes(id)) return change(user, ...args);
  const turn = (queues.get(id) || Promise.resolve())
    .then(() => { begin(request); return current.run({ request, turns: [...turns, id] }, () => change(user, ...args)); });
  const end = turn.then(() => {}, () => {});
  queues.set(id, end);
  try {
    const result = await turn;
    if (request) request.changed = true;
    return result;
  } finally {
    if (queues.get(id) === end) queues.delete(id);
  }
};

/**
 * Look something up, once per message or request.
 * @template T
 * @param {string} key
 * @param {() => Promise<T>} load
 * @returns {Promise<T>} shared by everyone who asks, so do not change what is in it
 */
export function remember(key, load) {
  const known = current.getStore()?.request?.known;
  if (!known) return load();
  const before = known.get(key);
  if (before?.version === version) return before.value;
  const value = Promise.resolve(load());
  known.set(key, { version, value });
  value.catch(() => known.delete(key));
  return value;
}

/** To call after changing anything that is remembered. */
export const forget = () => { version++; };
