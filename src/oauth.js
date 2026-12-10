import { createHash, randomBytes } from 'node:crypto';

/* Every OAuth parameter is env-overridable. These defaults are inferred from Claude Code's
 * own login flow rather than from published documentation, so being able to correct one
 * without editing source matters. */
export const AUTHORIZE_URL =
  process.env.ANTHROPIC_OAUTH_AUTHORIZE_URL || 'https://claude.ai/oauth/authorize';
export const TOKEN_URL =
  process.env.ANTHROPIC_OAUTH_TOKEN_URL || 'https://console.anthropic.com/v1/oauth/token';
export const CLIENT_ID =
  process.env.ANTHROPIC_OAUTH_CLIENT_ID || '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
export const REDIRECT_URI =
  process.env.ANTHROPIC_OAUTH_REDIRECT_URI || 'https://console.anthropic.com/oauth/code/callback';
/* user:profile is the scope the usage endpoint demands; user:inference keeps the token
 * useful for anything else. `claude setup-token` omits user:profile, which is why it fails. */
export const SCOPES = process.env.ANTHROPIC_OAUTH_SCOPES || 'user:profile user:inference';

export class OAuthError extends Error {}

const b64url = (buf) =>
  buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

export function createPkce() {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash('sha256').update(verifier).digest());
  return { verifier, challenge, state: b64url(randomBytes(16)) };
}

export function buildAuthorizeUrl({ challenge, state }) {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set('code', 'true');
  url.searchParams.set('client_id', CLIENT_ID);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('redirect_uri', REDIRECT_URI);
  url.searchParams.set('scope', SCOPES);
  url.searchParams.set('code_challenge', challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', state);
  return url.toString();
}

/** The callback page presents the code as `code#state`; accept either form. */
export function splitPastedCode(pasted) {
  const trimmed = pasted.trim();
  const hash = trimmed.indexOf('#');
  if (hash === -1) return { code: trimmed, state: null };
  return { code: trimmed.slice(0, hash), state: trimmed.slice(hash + 1) };
}

function toCredential(body, previous = {}) {
  if (!body.access_token) {
    throw new OAuthError('Token response contained no access_token.');
  }
  return {
    accessToken: body.access_token,
    // Rotation: keep the new refresh token or we can never refresh again.
    refreshToken: body.refresh_token ?? previous.refreshToken ?? null,
    expiresAt: body.expires_in ? Date.now() + body.expires_in * 1000 : null,
    scopes: body.scope ? body.scope.split(' ') : (previous.scopes ?? null),
    obtainedAt: Date.now(),
  };
}

async function postToken(payload, what) {
  let res, body;
  try {
    res = await fetch(TOKEN_URL, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
    });
    const text = await res.text();
    try {
      body = JSON.parse(text);
    } catch {
      body = { _unparsed: text.slice(0, 500) };
    }
  } catch (err) {
    throw new OAuthError(`${what} request failed: ${err.message}`);
  }
  if (!res.ok) {
    const detail = body?.error_description || body?.error || body?._unparsed || res.statusText;
    throw new OAuthError(`${what} rejected (HTTP ${res.status}): ${detail}`);
  }
  return body;
}

export async function exchangeCode({ code, verifier, state }) {
  const body = await postToken(
    {
      grant_type: 'authorization_code',
      code,
      redirect_uri: REDIRECT_URI,
      client_id: CLIENT_ID,
      code_verifier: verifier,
      ...(state ? { state } : {}),
    },
    'Authorization code exchange'
  );
  return toCredential(body);
}

export async function refreshTokens(credential) {
  if (!credential?.refreshToken) {
    throw new OAuthError('No refresh token stored; run `npm run login` again.');
  }
  const body = await postToken(
    {
      grant_type: 'refresh_token',
      refresh_token: credential.refreshToken,
      client_id: CLIENT_ID,
    },
    'Token refresh'
  );
  return toCredential(body, credential);
}
