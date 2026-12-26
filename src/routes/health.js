import { Router } from 'express';
import { settings } from '../config/settings.js';
import { beat } from '../services/heartbeat.js';
import { runDueJobs } from '../services/scheduler.js';

const router = Router();
const commit = () => (process.env.RENDER_GIT_COMMIT || '').slice(0, 7) || null;

/** Is the process up? For Render's own health check, which must not depend on the database. */
router.get('/livez', (_req, res) => {
  res.json({ status: 'ok', uptime: Math.round(process.uptime()), commit: commit() });
});

/**
 * Keep-alive ping. Writes to the database, so Supabase sees activity, and
 * answers 503 when that fails, so a monitor notices.
 */
router.get('/health', async (_req, res) => {
  res.set('Cache-Control', 'no-store');
  const base = {
    ts: Date.now(), uptime: Math.round(process.uptime()), commit: commit(),
    ...(settings.lacksAppSecret && { problem: 'META_APP_SECRET is not set, so WhatsApp messages are refused' }),
  };
  try {
    const { count, at } = await beat();
    res.json({ status: 'ok', db: 'ok', pings: count, lastWrite: new Date(at).toISOString(), ...base });
    runDueJobs(); // reminders and summaries, after the answer has gone out
  } catch (err) {
    console.error('[Health] Database write failed:', err.message);
    res.status(503).json({ status: 'error', db: 'error', ...base });
  }
});

export default router;
