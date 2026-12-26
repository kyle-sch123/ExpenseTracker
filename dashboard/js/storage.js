// What is kept on this device. A browser may refuse storage (private browsing, strict
// settings, no room left). Then the value lives in memory until the tab closes, and
// nothing that depends on it fails.

function store(kind) {
  const memory = new Map();
  return {
    get(key) {
      try { return window[kind].getItem(key) ?? memory.get(key) ?? null; } catch { return memory.get(key) ?? null; }
    },
    set(key, value) {
      try { window[kind].setItem(key, value); memory.delete(key); } catch { memory.set(key, value); }
    },
    remove(key) {
      memory.delete(key);
      try { window[kind].removeItem(key); } catch { /* nothing stored */ }
    },
    getJson(key) {
      try { return JSON.parse(this.get(key) || 'null'); } catch { return null; }
    },
    setJson(key, value) { this.set(key, JSON.stringify(value)); },
  };
}

/** Kept until removed. */
export const device = store('localStorage');
/** Kept for this visit: gone when the tab closes. */
export const visit = store('sessionStorage');
