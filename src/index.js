import 'dotenv/config';
import { createServer } from './server.js';
import { settings } from './config/settings.js';
import prisma from './db.js';
import { startInbox } from './bot/inbox.js';
import { beat, startKeepAlive } from './services/heartbeat.js';
import { currentRun, startScheduler } from './services/scheduler.js';
import { ensureBucket } from './services/storage.js';
import { ensureAdmin } from './services/userService.js';

const port = Number.parseInt(process.env.PORT, 10) || 3000;
const server = createServer().listen(port, () => {
  console.log(`[Server] Listening on port ${port}`);
  console.log(`[Server] Dashboard: ${settings.appUrl}`);
  console.log(`[Server] Webhook:   ${settings.appUrl}/webhook`);
  if (settings.lacksAppSecret) {
    console.error('[Server] META_APP_SECRET is not set, so every WhatsApp message is refused. You find it in the Meta app under Settings > Basic.');
  }
});

// The server runs before these finish, so a slow database cannot fail the deploy.
beat().catch(err => console.error('[System] The database does not answer yet:', err.message)); // so the first message need not wait for connections
ensureAdmin().catch(err => console.error('[System] Could not set up the admin account:', err.message));
ensureBucket().catch(err => console.error('[System] Could not check the slip storage:', err.message));
const stopKeepAlive = startKeepAlive();
const stopScheduler = startScheduler();
const stopInbox = startInbox();

let stopping = false;
async function shutdown(signal) {
  if (stopping) return;
  stopping = true;
  console.log(`[System] ${signal}: finishing open messages, then stopping.`);
  stopKeepAlive();
  stopScheduler();
  // Render waits 30 seconds before it kills the process.
  setTimeout(() => process.exit(1), 25_000).unref();
  await Promise.all([new Promise(resolve => { server.close(resolve); server.closeIdleConnections(); }), stopInbox()]);
  await currentRun();
  await prisma.$disconnect();
  process.exit(0);
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
process.on('unhandledRejection', reason => console.error('[System] Unhandled rejection:', reason));
