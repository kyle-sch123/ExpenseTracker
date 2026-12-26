// One way to talk to the server. Errors carry the server's own wording when it has any.

import { getToken } from './session.js';

export class ApiError extends Error {
  constructor(message, { status = 0, code } = {}) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const FALLBACK = {
  0: 'No connection. Check your data or Wi-Fi, then try again.',
  404: 'That was not found. It may have been deleted.',
  413: 'That is too big. Please choose a smaller file.',
  429: 'Too many requests. Please wait a minute, then try again.',
};

let onLocked = () => {};
/** main.js listens here to show the "get a link" page. */
export function whenLocked(handler) { onLocked = handler; }
/** Settings calls this after logging out or erasing the account. */
export const lock = kind => onLocked(kind);

/**
 * api('/receipts', { query: { month } })            → GET
 * api('/receipts', { method: 'POST', body: {...} }) → JSON
 * api('/receipts/upload', { method: 'POST', file }) → the file's bytes, with its own type
 */
export async function api(path, { method = 'GET', body, file, query, timeout = file ? 120_000 : 30_000 } = {}) {
  const url = new URL(`/api${path}`, location.origin);
  for (const [key, value] of Object.entries(query || {})) {
    if (value !== undefined && value !== null && value !== '') url.searchParams.set(key, value);
  }
  const headers = { Authorization: `Bearer ${getToken() || ''}` };
  if (file) headers['Content-Type'] = file.type || 'application/octet-stream';
  else if (body !== undefined) headers['Content-Type'] = 'application/json';

  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), timeout);
  let response;
  try {
    response = await fetch(url, { method, headers, body: file || (body === undefined ? undefined : JSON.stringify(body)), signal: stop.signal, cache: 'no-store' });
  } catch {
    throw new ApiError(stop.signal.aborted ? 'That took too long. Check your connection, then try again.' : FALLBACK[0]);
  } finally {
    clearTimeout(timer);
  }

  const data = await response.json().catch(() => null);
  if (response.ok) return data;
  const error = new ApiError(data?.error || FALLBACK[response.status] || 'Something went wrong on our side. Please try again.', { status: response.status, code: data?.code });
  if (response.status === 401) onLocked('signed-out', error);
  else if (response.status === 403 && data?.code === 'NO_ACCESS') onLocked('blocked', error);
  throw error;
}
