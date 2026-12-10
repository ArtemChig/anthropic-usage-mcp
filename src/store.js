import { readFileSync, writeFileSync, mkdirSync, renameSync, unlinkSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, dirname } from 'node:path';

/**
 * This server's OWN credential store.
 *
 * Deliberately separate from ~/.claude/.credentials.json. Refresh tokens rotate, so
 * two processes sharing one token family invalidate each other. A separate OAuth grant
 * gives us a separate family, and this server never reads or writes Claude Code's file.
 */
export const STORE_PATH =
  process.env.ANTHROPIC_USAGE_STORE || join(homedir(), '.anthropic-usage-mcp', 'credentials.json');

export function readStore() {
  try {
    return JSON.parse(readFileSync(STORE_PATH, 'utf8'));
  } catch {
    return null;
  }
}

/** Atomic write: a crash mid-write cannot leave a truncated credential file. */
export function writeStore(data) {
  mkdirSync(dirname(STORE_PATH), { recursive: true, mode: 0o700 });
  const tmp = `${STORE_PATH}.tmp-${process.pid}`;
  try {
    writeFileSync(tmp, JSON.stringify(data, null, 2), { mode: 0o600 });
    renameSync(tmp, STORE_PATH);
  } catch (err) {
    try {
      unlinkSync(tmp);
    } catch {
      /* temp file already gone */
    }
    throw err;
  }
}
