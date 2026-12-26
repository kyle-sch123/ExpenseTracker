// Getting a file out: used by Reports and by what a person still has to pay back.

import { h } from './dom.js';
import { api, ApiError } from './api.js';
import { toast } from './ui.js';

/**
 * Ask the server to prepare a file, then fetch it. The address works once and holds no token.
 * A ZIP of slips can be very large, so the browser downloads that one itself instead of
 * holding it in memory first.
 */
export async function download(body) {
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
