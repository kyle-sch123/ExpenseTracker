import { getUserByToken } from '../services/userService.js';

const WRITES_PER_MINUTE = 120;

/** Only a header, never a query parameter: addresses end up in logs. */
export async function requireAuth(req, res, next) {
  try {
    const token = req.get('authorization')?.match(/^Bearer\s+(\S+)$/i)?.[1];
    const user = await getUserByToken(token);
    if (!user) {
      return res.status(401).json({ error: 'Please open the dashboard with your private link. Send "dashboard" to the bot to get it.', code: 'NO_ACCESS' });
    }
    if (user.status !== 'active') return res.status(403).json({ error: 'Your access is not active. Please ask the admin.', code: 'NO_ACCESS' });
    req.user = user;
    return next();
  } catch (err) {
    return next(err);
  }
}

let minute = 0;
let writes = new Map(); // changes per person in this minute

/** Far more changes than a person makes by hand: a script, or a link in the wrong hands. */
export function limitWrites(req, res, next) {
  if (req.method === 'GET') return next();
  const now = Math.floor(Date.now() / 60_000);
  if (now !== minute) { minute = now; writes = new Map(); }
  const count = (writes.get(req.user.id) || 0) + 1;
  writes.set(req.user.id, count);
  if (count > WRITES_PER_MINUTE) return res.status(429).json({ error: 'That is a lot at once. Please wait a minute.' });
  return next();
}
