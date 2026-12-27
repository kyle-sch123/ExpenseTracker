// What was deleted stays around for a few days: the Undo button in the message about it,
// on every page, and the list in Settings.

import { api } from './api.js';
import { confirmDialog, toast, toastError } from './ui.js';

export async function bringBack(id) {
  await api(`/removed/${id}/restore`, { method: 'POST' });
  toast('It is back.');
}

/**
 * The rest of a toast about something that was just deleted: its Undo button.
 * @param {string} [kept] - as the server gave it; without one it cannot come back
 * @param {Function} onBack - draws the page again
 */
export const undoDelete = (kept, onBack) => (kept
  ? { action: 'Undo', seconds: 12, onAction: () => bringBack(kept).then(onBack).catch(toastError) }
  : {});

/** Ask, delete what is at this address, say so, and draw the page again. */
export async function confirmDelete(options, path, text, reload) {
  let kept;
  if (!await confirmDialog({ ...options, work: async () => { ({ kept } = await api(path, { method: 'DELETE' })); } })) return;
  toast(text, undoDelete(kept, reload));
  reload();
}
