import { getUserByToken } from '../services/userService.js';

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
