# Anthropic Usage MCP

An MCP server that lets Claude check your Claude subscription's rate-limit windows —
5-hour session, weekly, weekly-Opus — on demand, from inside a conversation.

```
Claude usage — max · default_claude_max_20x

5-hour session       ███████░░░  68%   resets in 1h 12m
Weekly (all models)  ████░░░░░░  41%   resets in 3d 4h
Weekly (Opus)        ██░░░░░░░░  18%   resets in 3d 4h
```

## Status — read this first

| Part | State |
|---|---|
| `get_rate_limit_history` | **Working and verified** against real transcript data. |
| `get_usage_limits` | **Unverified end-to-end.** See below. |

The usage endpoint and its scope requirement are confirmed. What is *not* confirmed is the
OAuth login flow: its client ID, authorize URL and redirect URI are **inferred from Claude
Code's own behavior, not from published documentation**, and no one has yet completed a
login with them. The authorize URL sits behind Cloudflare's bot challenge, so it cannot be
validated by script — only by a human in a browser.

So: `npm run login` may work first try, or may need a corrected parameter. Every OAuth
parameter is env-overridable precisely for that reason. **If you get it working — or fix a
parameter — please open an issue or PR.** That's the one thing this project most needs.

## Tools

| Tool | What it answers |
|---|---|
| `get_usage_limits` | **Live** utilization % and reset time per window. |
| `get_rate_limit_history` | When you actually *got blocked* in the past, from local transcripts. |

## Requirements

- Node.js 18+
- A Claude **subscription** (Pro or Max). API-key billing is a different system — see Caveats.

## Setup

```bash
git clone https://github.com/ArtemChig/anthropic-usage-mcp.git
cd anthropic-usage-mcp
npm install
npm run login      # opens an OAuth flow; paste the code back
npm test           # verify
```

Then register the server, using the path where you cloned it:

```bash
claude mcp add anthropic-usage --scope user -- node /absolute/path/to/anthropic-usage-mcp/src/index.js
```

On Windows, quote the path if it contains spaces:

```bash
claude mcp add anthropic-usage --scope user -- node "C:\path\to\anthropic-usage-mcp\src\index.js"
```

No token goes in the MCP config — the server reads its own store.

Ask Claude *"what are my usage limits?"* and it will call the tool.

## Authentication

This was the hard part, so it's worth recording why it works the way it does.

`get_usage_limits` calls `GET https://api.anthropic.com/api/oauth/usage`, which requires
the **`user:profile`** scope. Two obvious shortcuts do not work:

- **`claude setup-token` does not work.** It issues a long-lived but inference-only token.
  The usage endpoint rejects it with `403 oauth_scope_insufficient`. Worse, the credentials
  file it writes still *lists* `user:profile` in its `scopes` field — so that file is not a
  reliable indicator of what was actually granted. Only the API's response is.
  (It also overwrites `~/.claude/.credentials.json`, which may log out your `claude` CLI.)
- **Reusing Claude Code's login token does not work durably.** Those tokens expire in
  roughly 8 hours, and refresh tokens **rotate** — so if this server and the `claude` CLI
  shared one token family, whichever refreshed last would invalidate the other.

So `npm run login` performs its own OAuth authorization-code + PKCE flow, requesting
`user:profile user:inference`, and stores the result in its own file at
`~/.anthropic-usage-mcp/credentials.json` (mode `0600`, written atomically). A separate
grant means a separate token family: this server refreshes itself and **never reads or
writes `~/.claude/.credentials.json`**.

Concurrent refreshes are serialized, since rotation would otherwise let two simultaneous
tool calls invalidate each other's token.

### Environment overrides

| Variable | Default |
|---|---|
| `ANTHROPIC_OAUTH_AUTHORIZE_URL` | `https://claude.ai/oauth/authorize` |
| `ANTHROPIC_OAUTH_TOKEN_URL` | `https://console.anthropic.com/v1/oauth/token` |
| `ANTHROPIC_OAUTH_CLIENT_ID` | Claude Code's public client ID |
| `ANTHROPIC_OAUTH_REDIRECT_URI` | `https://console.anthropic.com/oauth/code/callback` |
| `ANTHROPIC_OAUTH_SCOPES` | `user:profile user:inference` |
| `ANTHROPIC_USAGE_STORE` | `~/.anthropic-usage-mcp/credentials.json` |
| `ANTHROPIC_USAGE_TOKEN` | — (bypasses the store entirely; for testing) |
| `ANTHROPIC_USAGE_API_BASE` | `https://api.anthropic.com` |

## Rate-limit history

`get_rate_limit_history` reads `~/.claude/projects/**/*.jsonl`. Claude Code writes a
`quotaLimits` record into the transcript when a request is rejected for hitting a cap.

**Only rejections are logged** — there is no continuous utilization log on disk, which is
why current usage has to come from the API. One rejection also fans out across every
parallel session and subagent transcript, so events are deduplicated by (window, reset
time) with an occurrence count.

This tool needs no authentication and works immediately after `npm install`.

## Caveats

- `/api/oauth/usage` is **undocumented** and can change or disappear without notice. The
  parser looks for any window-shaped object rather than assuming fixed field names, handles
  both `0–1` and `0–100` percentages and both epoch-seconds and ISO timestamps, and
  **always appends the raw JSON** so a shape change is visible rather than silent.
- Subscription (OAuth) accounts only. API-key billing uses the Admin API's usage report,
  which this does not cover.
- Responses are cached for 20 seconds; pass `refresh: true` to bypass.
- Probing this endpoint repeatedly will rate-limit you (`429`) independently of your
  subscription caps.
- This is an unofficial project, not affiliated with or endorsed by Anthropic.

## Layout

```
src/index.js    MCP server, two tools, 20s cache
src/usage.js    API call, defensive normalization, formatting
src/auth.js     Token resolution and refresh
src/oauth.js    PKCE flow, code exchange, refresh
src/store.js    Own credential store, atomic writes
src/history.js  Local transcript scanner
scripts/login.mjs      Interactive OAuth login
scripts/smoke-test.mjs End-to-end check
```

## License

MIT
