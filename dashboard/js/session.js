// The private link. The token arrives behind "#token=" (older links: "?token="),
// is kept on this device and removed from the address straight away.

const KEY = 'dashboardToken';

export function readTokenFromAddress() {
  const url = new URL(location.href);
  const fromHash = new URLSearchParams(url.hash.slice(1)).get('token');
  const fromQuery = url.searchParams.get('token');
  const token = fromHash || fromQuery;
  if (!token) return;
  try { localStorage.setItem(KEY, token); } catch { memory = token; }
  url.searchParams.delete('token');
  history.replaceState(history.state, '', url.pathname + url.search);
}

let memory = null; // when storage is blocked (private browsing), the token lasts until the tab closes

export function getToken() {
  try { return localStorage.getItem(KEY) || memory; } catch { return memory; }
}

export function setToken(token) {
  memory = token;
  try { localStorage.setItem(KEY, token); } catch { /* kept in memory */ }
}

export function clearToken() {
  memory = null;
  try { localStorage.removeItem(KEY); } catch { /* nothing stored */ }
}
