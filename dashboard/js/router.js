// Addresses inside the app. main.js decides what a path shows; pages only ask to go somewhere.

let route = () => {};
export function onRoute(handler) { route = handler; }

/** Go to an address inside the app. `replace` keeps Back from stepping through every filter change. */
export function navigate(to, { replace = false, state = null } = {}) {
  const url = new URL(to, location.href);
  if (url.href !== location.href) history[replace ? 'replaceState' : 'pushState'](state, '', url);
  return route();
}

/** Close something that was opened with navigate(): step back when that is safe, else go to `fallback`. */
export function goBack(fallback) {
  if (history.state?.inApp) history.back();
  else navigate(fallback, { replace: true });
}

/** "/transactions?month=2026-12&category=groceries" from a plain object; empty values are left out. */
export function link(path, query = {}) {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined && value !== null && value !== '' && value !== false) params.set(key, value);
  }
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}
