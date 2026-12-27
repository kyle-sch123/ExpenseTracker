import compression from 'compression';
import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import apiRouter from './routes/api.js';
import downloadRouter from './routes/downloads.js';
import healthRouter from './routes/health.js';
import whatsappRouter from './routes/whatsapp.js';
import { UserError } from './utils/errors.js';

const DASHBOARD = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dashboard');
const PAGES = ['/', '/transactions', '/plan', '/reports', '/settings'];

/** Slips are shown straight from storage, so its address is the only outside one allowed. */
const storageOrigin = () => {
  try { return new URL(process.env.SUPABASE_URL).origin; } catch { return ''; }
};

const contentPolicy = () => [
  "default-src 'none'",
  "script-src 'self'",
  "style-src 'self'",
  "font-src 'self'",
  `img-src 'self' data: blob: ${storageOrigin()}`.trim(),
  "connect-src 'self'",
  "manifest-src 'self'",
  "worker-src 'self'",
  "form-action 'self'",
  "base-uri 'none'",
  "frame-ancestors 'none'",
].join('; ');

function securityHeaders() {
  const headers = {
    'Content-Security-Policy': contentPolicy(),
    'X-Content-Type-Options': 'nosniff',
    'Referrer-Policy': 'no-referrer',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'X-Robots-Tag': 'noindex',
    ...(process.env.RENDER && { 'Strict-Transport-Security': 'max-age=31536000' }),
  };
  return (_req, res, next) => { res.set(headers); next(); };
}

function handleErrors(err, req, res, next) {
  if (res.headersSent) return next(err);
  if (err instanceof UserError) return res.status(err.status).json({ error: err.message, code: err.code });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'That is too big.' });
  // Values of the wrong kind that got as far as the database client count as well.
  if (err.type === 'entity.parse.failed' || err instanceof URIError || err.name === 'PrismaClientValidationError') {
    console.warn(`[Server] ${req.method} ${req.path} could not be read:`, err.message.split('\n').pop());
    return res.status(400).json({ error: 'That request could not be read.' });
  }
  // Packed, cut off, or signed by somebody else.
  if (err.expose && err.status >= 400 && err.status < 500) {
    console.warn(`[Server] ${req.method} ${req.path} was refused:`, err.message);
    return res.status(err.status).json({ error: 'That request could not be read.' });
  }
  if (['QUOTA_EXCEEDED', 'AI_ERROR', 'NOT_CONFIGURED'].includes(err.code)) {
    return res.status(503).json({ error: "This can't be read automatically right now. Please try again later.", code: err.code });
  }
  console.error(`[Server] ${req.method} ${req.path} failed:`, err);
  return res.status(500).json({ error: 'Something went wrong. Please try again.' });
}

export function createServer() {
  const app = express();
  app.disable('x-powered-by');
  app.use(securityHeaders());
  app.use(healthRouter);
  app.use(compression()); // many people here pay for data by the megabyte

  app.use('/webhook', whatsappRouter);
  app.use('/api', apiRouter);
  app.use('/api', (_req, res) => res.status(404).json({ error: 'There is nothing at this address.' }));
  app.use('/download', downloadRouter);

  // Links from before the dashboard was rebuilt.
  app.get('/receipts.html', (_req, res) => res.redirect(301, '/transactions'));
  app.get('/index.html', (_req, res) => res.redirect(301, '/'));

  // Files under vendor carry their version in the name; the rest is checked for changes.
  app.use('/vendor', express.static(path.join(DASHBOARD, 'vendor'), { immutable: true, maxAge: '1y', index: false }));
  app.use(express.static(DASHBOARD, { index: false, setHeaders: res => res.set('Cache-Control', 'no-cache') }));
  app.get(PAGES, (_req, res) => {
    res.set('Cache-Control', 'no-cache');
    res.sendFile(path.join(DASHBOARD, 'index.html'));
  });
  app.use((_req, res) => res.status(404).type('text/plain').send('Not found'));
  app.use(handleErrors);
  return app;
}
