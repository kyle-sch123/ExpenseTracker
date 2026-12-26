// Environment settings in one place, read when used so tests can change them.

const int = (value, fallback) => {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) && n >= 0 ? n : fallback;
};
const trimSlash = url => url.replace(/\/+$/, '');
const isLive = () => Boolean(process.env.RENDER) || process.env.NODE_ENV === 'production';

/** Gemini takes requests of up to 20 MB, and a file grows by a third on the way there. */
export const MAX_FILE_MB = 14;

export const settings = {
  /** Public address of this service. Render provides one when APP_URL is not set. */
  get appUrl() {
    return trimSlash(process.env.APP_URL || process.env.RENDER_EXTERNAL_URL || `http://localhost:${process.env.PORT || 3000}`);
  },
  get graphBase() {
    return trimSlash(process.env.GRAPH_API_BASE || `https://graph.facebook.com/${process.env.GRAPH_API_VERSION || 'v27.0'}`);
  },
  get geminiBase() {
    return trimSlash(process.env.GEMINI_API_BASE || 'https://generativelanguage.googleapis.com/v1beta');
  },
  /** Tried in order: the next one takes over when a model is out of quota or retired. */
  get geminiModels() {
    return (process.env.GEMINI_MODELS || 'gemini-3.5-flash-lite,gemini-helium').split(',').map(s => s.trim()).filter(Boolean);
  },
  get fxBase() {
    return trimSlash(process.env.FX_API_BASE || 'https://api.frankfurter.dev');
  },
  get fxFallbackBase() {
    return trimSlash(process.env.FX_FALLBACK_BASE || 'https://cdn.jsdelivr.net/npm/@fawazahmed0');
  },
  /** Live, but without the secret that proves a message really comes from Meta. */
  get lacksAppSecret() { return isLive() && !process.env.META_APP_SECRET; },
  get receiptsPerDay() { return int(process.env.MAX_RECEIPTS_PER_DAY, 30); },
  /** Text and voice messages per person per day that may use an AI call. */
  get aiMessagesPerDay() { return int(process.env.MAX_AI_MESSAGES_PER_DAY, 40); },
  /** AI calls a day for everyone together, so a busy day cannot run up a bill. */
  get aiCallsPerDay() { return int(process.env.MAX_AI_CALLS_PER_DAY, 400); },
  /** Replies stop here. Meta gives each number 1,000 free ones a month since October 2026. */
  get messagesPerMonth() { return int(process.env.MAX_WHATSAPP_MESSAGES_PER_MONTH, 1000); },
  /** 0 switches the self-ping off. */
  get keepAliveMinutes() { return int(process.env.KEEP_ALIVE_MINUTES, 5); },
};

/**
 * Link to someone's private dashboard. The token sits behind the "#", which
 * browsers never send to a server, so it stays out of request logs.
 */
export function dashboardUrl(user, page = '') {
  return `${settings.appUrl}/${page}#token=${user.dashboardToken}`;
}
