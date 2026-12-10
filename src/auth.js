import { readStore, writeStore, STORE_PATH } from './store.js';
import { refreshTokens, OAuthError } from './oauth.js';

export class AuthError extends Error {}

const LOGIN_HINT = 'Run `npm run login` in the server directory to authorize.';

/* Refresh a little early so a token cannot expire mid-request. */
const REFRESH_SKEW_MS = 60000;

/* Serialize refreshes: two concurrent tool calls must not both spend the refresh token,
 * since rotation would make the second one's result invalid. */
let inFlightRefresh = null;

/**
 * Resolve a usable access token from this server's own store.
 *
 * Note this never touches ~/.claude/.credentials.json. That file belongs to Claude Code,
 * which rotates it on its own schedule; sharing it would have the two invalidate each other.
 */
export async function resolveToken() {
  const envToken = process.env.ANTHROPIC_USAGE_TOKEN?.trim();
  if (envToken) return { token: envToken, source: 'env:ANTHROPIC_USAGE_TOKEN', refreshed: false };

  const credential = readStore();
  if (!credential?.accessToken) {
    throw new AuthError(`No credentials at ${STORE_PATH}. ${LOGIN_HINT}`);
  }

  const stillValid = credential.expiresAt && credential.expiresAt - REFRESH_SKEW_MS > Date.now();
  if (stillValid) {
    return { token: credential.accessToken, source: STORE_PATH, refreshed: false, scopes: credential.scopes };
  }

  if (!inFlightRefresh) {
    inFlightRefresh = (async () => {
      try {
        const next = await refreshTokens(credential);
        try {
          writeStore(next);
        } catch (err) {
          // Not fatal: the new token works for this call, we just could not persist it.
          console.error(`[anthropic-usage] could not persist refreshed token: ${err.message}`);
        }
        return next;
      } finally {
        inFlightRefresh = null;
      }
    })();
  }

  try {
    const next = await inFlightRefresh;
    return { token: next.accessToken, source: STORE_PATH, refreshed: true, scopes: next.scopes };
  } catch (err) {
    if (err instanceof OAuthError) throw new AuthError(`${err.message} ${LOGIN_HINT}`);
    throw err;
  }
}
