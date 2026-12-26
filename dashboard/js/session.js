// The private link. The token arrives behind "#token=" (older links: "?token="),
// is kept on this device and removed from the address straight away.

import { device } from './storage.js';

const KEY = 'dashboardToken';

export function readTokenFromAddress() {
  const url = new URL(location.href);
  const fromHash = new URLSearchParams(url.hash.slice(1)).get('token');
  const fromQuery = url.searchParams.get('token');
  const token = fromHash || fromQuery;
  if (!token) return;
  device.set(KEY, token);
  url.searchParams.delete('token');
  history.replaceState(history.state, '', url.pathname + url.search);
}

export const getToken = () => device.get(KEY);
export const setToken = token => device.set(KEY, token);
export const clearToken = () => device.remove(KEY);
