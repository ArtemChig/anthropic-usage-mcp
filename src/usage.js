const API_BASE = process.env.ANTHROPIC_USAGE_API_BASE || 'https://api.anthropic.com';
const USAGE_PATH = '/api/oauth/usage';

export class UsageError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export async function fetchUsage(token, { timeoutMs = 15000 } = {}) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), timeoutMs);
  let res;
  try {
    res = await fetch(API_BASE + USAGE_PATH, {
      headers: {
        authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        'user-agent': 'anthropic-usage-mcp/0.1.0',
        accept: 'application/json',
      },
      signal: ac.signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw new UsageError(0, `Request timed out after ${timeoutMs}ms.`);
    throw new UsageError(0, `Network error: ${err.message}`);
  } finally {
    clearTimeout(timer);
  }

  const text = await res.text();
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    body = { _unparsed: text.slice(0, 2000) };
  }

  if (!res.ok) {
    const detail = body?.error?.message || res.statusText || 'unknown error';
    if (res.status === 401) {
      throw new UsageError(
        401,
        `${detail} — the token is expired or revoked. Run \`claude setup-token\` and update ` +
          `CLAUDE_CODE_OAUTH_TOKEN.`
      );
    }
    throw new UsageError(res.status, `HTTP ${res.status}: ${detail}`);
  }

  return body;
}

/* ---------- normalization ----------
 * The endpoint is undocumented, so rather than hard-coding one shape we look for
 * any nested object that carries window-like fields and lift it into a common form.
 * The raw payload is always returned alongside so nothing is silently dropped. */

const LABELS = {
  five_hour: '5-hour session',
  seven_day: 'Weekly (all models)',
  seven_day_opus: 'Weekly (Opus)',
  seven_day_sonnet: 'Weekly (Sonnet)',
  seven_day_oauth_apps: 'Weekly (OAuth apps)',
  monthly: 'Monthly',
};

const UTIL_KEYS = ['utilization', 'used_percent', 'percent_used', 'usage_percent', 'used_pct', 'percentage'];
const RESET_KEYS = ['resets_at', 'resetsAt', 'reset_at', 'resetAt', 'expires_at', 'resets'];
const REMAIN_KEYS = ['remaining', 'remaining_percent', 'remaining_pct'];

function pickNumber(obj, keys) {
  for (const k of keys) {
    const v = obj[k];
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return null;
}

function pickValue(obj, keys) {
  for (const k of keys) if (obj[k] != null) return obj[k];
  return null;
}

export function parseResetTime(value) {
  if (value == null) return null;
  if (typeof value === 'number') {
    // Epoch seconds vs milliseconds: anything below ~year 5138 in ms is seconds.
    const ms = value < 1e11 ? value * 1000 : value;
    const d = new Date(ms);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  if (typeof value === 'string') {
    const d = new Date(value);
    return Number.isNaN(d.getTime()) ? null : d;
  }
  return null;
}

function asWindow(key, obj) {
  const utilization = pickNumber(obj, UTIL_KEYS);
  const remaining = pickNumber(obj, REMAIN_KEYS);
  const resetsAt = parseResetTime(pickValue(obj, RESET_KEYS));
  if (utilization == null && remaining == null && resetsAt == null) return null;

  return {
    key,
    label: LABELS[key] || key.replace(/_/g, ' '),
    // Some APIs express utilization as 0-1, others 0-100. Normalize to percent.
    utilizationPct: utilization == null ? null : utilization <= 1 ? utilization * 100 : utilization,
    remaining,
    resetsAt: resetsAt ? resetsAt.toISOString() : null,
    raw: obj,
  };
}

export function normalizeUsage(payload) {
  const windows = [];
  const seen = new Set();

  const visit = (node) => {
    if (!node || typeof node !== 'object' || Array.isArray(node)) return;
    for (const [key, value] of Object.entries(node)) {
      if (!value || typeof value !== 'object' || Array.isArray(value)) continue;
      const win = asWindow(key, value);
      if (win && !seen.has(win.key)) {
        seen.add(win.key);
        windows.push(win);
      } else {
        visit(value);
      }
    }
  };
  visit(payload);

  // Stable, meaningful ordering: shortest window first.
  const order = Object.keys(LABELS);
  windows.sort((a, b) => {
    const ai = order.indexOf(a.key), bi = order.indexOf(b.key);
    return (ai === -1 ? 99 : ai) - (bi === -1 ? 99 : bi);
  });

  return { windows, raw: payload };
}

/* ---------- presentation ---------- */

export function humanizeDuration(ms) {
  if (ms == null) return 'unknown';
  if (ms <= 0) return 'now';
  const mins = Math.round(ms / 60000);
  const d = Math.floor(mins / 1440);
  const h = Math.floor((mins % 1440) / 60);
  const m = mins % 60;
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function bar(pct, width = 10) {
  if (pct == null) return '─'.repeat(width);
  const filled = Math.max(0, Math.min(width, Math.round((pct / 100) * width)));
  return '█'.repeat(filled) + '░'.repeat(width - filled);
}

export function formatUsage({ windows, raw }, meta = {}) {
  const now = Date.now();
  const lines = [];

  // Prefer plan details from the response itself; fall back to whatever the caller knew.
  const who = [
    raw?.subscription_type ?? raw?.subscriptionType ?? meta.subscriptionType,
    raw?.rate_limit_tier ?? raw?.rateLimitTier ?? meta.rateLimitTier,
  ]
    .filter(Boolean)
    .join(' · ');
  lines.push(`Claude usage${who ? ` — ${who}` : ''}`);
  lines.push(`Checked ${new Date(now).toISOString()}`);
  lines.push('');

  if (windows.length === 0) {
    lines.push('No recognizable rate-limit windows in the response.');
    lines.push('Raw payload below — the response shape may have changed.');
  } else {
    const pad = Math.max(...windows.map((w) => w.label.length));
    for (const w of windows) {
      const pct = w.utilizationPct;
      const pctText = pct == null ? '  ?%' : `${Math.round(pct).toString().padStart(3)}%`;
      const reset = w.resetsAt ? new Date(w.resetsAt) : null;
      const resetText = reset
        ? `resets in ${humanizeDuration(reset.getTime() - now)} (${reset.toLocaleString()})`
        : 'reset time unknown';
      lines.push(`${w.label.padEnd(pad)}  ${bar(pct)} ${pctText}   ${resetText}`);
    }

    const highest = windows
      .filter((w) => w.utilizationPct != null)
      .sort((a, b) => b.utilizationPct - a.utilizationPct)[0];
    if (highest && highest.utilizationPct >= 80) {
      lines.push('');
      lines.push(`⚠ ${highest.label} is at ${Math.round(highest.utilizationPct)}% — close to the cap.`);
    }
  }

  lines.push('');
  lines.push('Raw response:');
  lines.push(JSON.stringify(raw, null, 2));
  return lines.join('\n');
}
