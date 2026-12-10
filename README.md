# Anthropic Usage MCP

An MCP server that lets Claude check your Claude subscription's rate-limit windows —
5-hour session, weekly, weekly-Opus — on demand, from inside a conversation.

```
Claude usage — Max

5-hour session       ███████░░░  68%   resets in 1h 12m
Weekly (all models)  ████░░░░░░  41%   resets in 3d 4h
```

## Status — read this first

| Part | State |
|---|---|
| `get_rate_limit_history` | **Working and verified** against real transcript data. |
| `get_usage_limits` | Login's authorize step **verified**; token exchange and usage call **not yet run end-to-end**. See below. |

The usage endpoint and its scope requirement are confirmed. The OAuth parameters are no
longer guesses either — they were read directly out of Claude Code's own bundled OAuth
config, which defines `CLAUDE_AI_AUTHORIZE_URL`, `TOKEN_URL`, `MANUAL_REDIRECT_URL` and
`CLIENT_ID`, and the request is now assembled exactly the way Claude Code assembles it.

The **authorize step is verified** in a real browser: a signed-in account reaches the
consent page and receives an authorization code. What remains unconfirmed is the rest of
the chain — exchanging that code for tokens, and the first real call to the usage
endpoint. Both follow Claude Code's own request shapes, but neither has run end-to-end yet.
(The authorize URL redirects to `claude.ai`, which serves Cloudflare's bot challenge to
scripts, so this can only be tested by a human in a browser.)

> **v0.3.0 and earlier shipped a broken login** that failed with **"Invalid request
> format."** The cause was the OAuth `state` parameter: it was 22 characters, and the
> authorize page only accepts the 43-character shape Claude Code sends. This was found by
> A/B testing in a browser — Claude Code's own URL passed, ours failed, and the identical
> request with only a 43-character `state` passed. (v0.3.0's notes blamed the redirect
> URI; that was wrong.) Update to v0.3.1.

**If you complete a login — or have to correct a parameter — please open an issue or PR.**
Every OAuth parameter stays env-overridable so you can work around a change without
touching source.

## Tools

| Tool | What it answers |
|---|---|
| `get_usage_limits` | **Live** utilization % and reset time per window. |
| `get_rate_limit_history` | When you actually *got blocked* in the past, from local transcripts. |

## Requirements

- Node.js 18+
- A Claude **subscription** (Pro, Max, or Ultra). API-key billing is a different system — see Caveats.

## Which windows exist

Current as of December 2026. Anthropic changes these, so treat it as a snapshot:

| Window | Applies to |
|---|---|
| 5-hour session | Pro, Max, Team seats. **Verified Ultra accounts have none.** |
| Weekly (all models) | Every paid plan. Resets at a fixed time assigned to your account. |
| Weekly (Fable) | Max and Ultra — a separate allowance drawing on the same weekly pool. |

Notes on what changed recently, and what that means for this tool:

- **Max 20x is now Ultra; Max 5x is now Max.** Internal identifiers still use the old
  spellings (`default_claude_max_20x`), so the server maps them to current plan names for
  display and passes anything unrecognized through untouched.
- **Verified Ultra accounts have no 5-hour limit.** A missing 5-hour window is therefore
  normal rather than a fault, and the output says so instead of leaving a silent gap. You
  can confirm your own status in Settings → Usage: no "Current session" bar means verified.
- **There is no separate weekly Opus limit.** An earlier version of this README showed one
  in its example output. That was wrong — Anthropic's docs don't describe one, and across
  231 `quotaLimits` records in real transcripts only `five_hour` and `seven_day` ever
  appear. Opus draws on the ordinary weekly pool.
- **Usage credits** can carry work past a cap, subject to a monthly spend limit, and the
  history tool reports whether they were available when you were blocked.
- A **"wrapping up"** allowance lets an in-progress response finish after the 5-hour limit
  is hit, counting against your weekly total. It is rolling out gradually, and verified
  Ultra accounts don't get it.

Unlisted windows are not an error: any window the API returns is rendered with a generic
label, so a new one will show up without a code change.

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

One trap worth naming: Anthropic runs **two** authorize endpoints. Subscription logins go
through `https://claude.com/cai/oauth/authorize` (which 307-redirects to `claude.ai`),
while `https://platform.claude.com/oauth/authorize` is for Console/API accounts. Sending a
subscription login to the Console endpoint fails. The token endpoint is shared.

### Environment overrides

| Variable | Default |
|---|---|
| `ANTHROPIC_OAUTH_AUTHORIZE_URL` | `https://claude.com/cai/oauth/authorize` |
| `ANTHROPIC_OAUTH_TOKEN_URL` | `https://platform.claude.com/v1/oauth/token` |
| `ANTHROPIC_OAUTH_CLIENT_ID` | Claude Code's public client ID |
| `ANTHROPIC_OAUTH_REDIRECT_URI` | `https://platform.claude.com/oauth/code/callback` |
| `ANTHROPIC_OAUTH_SCOPES` | `user:profile user:inference user:sessions:claude_code user:mcp_servers` |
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
- **Anthropic adjusts these limits and plan names at its discretion**, and has done so
  repeatedly through 2026. Window labels and tier names here are a snapshot; the parser is
  deliberately structural so a change degrades into a generically-labelled window rather
  than a crash or a wrong number.
- This is an unofficial project, not affiliated with or endorsed by Anthropic.

## References

Official pages this was checked against:

- [How usage and length limits work](https://support.claude.com/en/articles/11647753-how-do-usage-and-length-limits-work)
- [What is the Ultra plan?](https://support.claude.com/en/articles/17728952-what-is-the-ultra-plan)
- [Use Claude Code with your Pro, Max, or Ultra plan](https://support.claude.com/en/articles/11145838-using-claude-code-with-your-pro-or-max-plan)
- [Fable models on your plan](https://support.claude.com/en/articles/15424964-claude-fable-models-on-your-plan)
- [Claude Code costs](https://code.claude.com/docs/en/costs)
- [Pricing](https://claude.com/pricing)

None of them document the `/api/oauth/usage` response shape — that remains reverse-engineered.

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
