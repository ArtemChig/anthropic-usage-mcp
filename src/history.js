import { readdirSync, statSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, relative, sep } from 'node:path';

const PROJECTS_DIR = join(homedir(), '.claude', 'projects');
const MAX_FILES = 400;

/**
 * Claude Code writes a `quotaLimits` object into the session transcript when the
 * API rejects a request for hitting a cap. Only rejections are recorded — there is
 * no continuous utilization log here — so this answers "when did I last get
 * blocked, and on which window", not "how full am I now".
 */
function* walk(dir, depth = 0) {
  if (depth > 6) return;
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) yield* walk(full, depth + 1);
    else if (entry.name.endsWith('.jsonl')) yield full;
  }
}

export function findRateLimitEvents({ sinceDays = 30, limit = 20 } = {}) {
  const cutoff = Date.now() - sinceDays * 86400000;

  const files = [];
  for (const file of walk(PROJECTS_DIR)) {
    try {
      const st = statSync(file);
      if (st.mtimeMs >= cutoff) files.push({ file, mtimeMs: st.mtimeMs });
    } catch {
      /* file vanished mid-scan; skip */
    }
  }
  files.sort((a, b) => b.mtimeMs - a.mtimeMs);

  const events = [];
  for (const { file } of files.slice(0, MAX_FILES)) {
    let text;
    try {
      text = readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    if (!text.includes('"quotaLimits"')) continue;

    for (const line of text.split('\n')) {
      if (!line.includes('"quotaLimits"')) continue;
      let rec;
      try {
        rec = JSON.parse(line);
      } catch {
        continue;
      }
      const q = rec.quotaLimits;
      if (!q) continue;
      events.push({
        timestamp: rec.timestamp ?? null,
        rateLimitType: q.rateLimitType ?? null,
        status: q.status ?? null,
        resetsAt: q.resetsAt ? new Date(q.resetsAt * 1000).toISOString() : null,
        isUsingOverage: q.isUsingOverage ?? null,
        // Usage credits let work continue past a cap; these say whether that was available.
        overageStatus: q.overageStatus ?? null,
        overageDisabledReason: q.overageDisabledReason ?? null,
        project: relative(PROJECTS_DIR, file).split(sep)[0],
      });
    }
  }

  events.sort((a, b) => String(b.timestamp ?? '').localeCompare(String(a.timestamp ?? '')));

  // One rejection fans out across every parallel session and subagent transcript, so the
  // same block shows up many times. Collapse by (window, reset time) — that is one real
  // "you were capped during this period" event — and keep a count of the raw hits.
  const byPeriod = new Map();
  for (const e of events) {
    const key = `${e.rateLimitType}|${e.resetsAt}`;
    const existing = byPeriod.get(key);
    if (existing) {
      existing.occurrences += 1;
      existing.projects.add(e.project);
    } else {
      byPeriod.set(key, { ...e, occurrences: 1, projects: new Set([e.project]) });
    }
  }

  const deduped = [...byPeriod.values()]
    .map((e) => ({ ...e, projects: [...e.projects] }))
    .slice(0, limit);

  return { scannedFiles: Math.min(files.length, MAX_FILES), events: deduped, totalRaw: events.length };
}

export function formatEvents({ scannedFiles, events, totalRaw }, sinceDays) {
  if (events.length === 0) {
    return `No rate-limit rejections recorded in the last ${sinceDays} days (${scannedFiles} transcripts scanned).`;
  }
  const lines = [
    `${events.length} rate-limit period(s) in the last ${sinceDays} days ` +
      `(${totalRaw} raw records across ${scannedFiles} transcripts):`,
    '',
  ];
  for (const e of events) {
    const when = e.timestamp ? new Date(e.timestamp).toLocaleString() : 'unknown time';
    const reset = e.resetsAt ? ` → reset ${new Date(e.resetsAt).toLocaleString()}` : '';
    const where = e.projects.length === 1 ? e.projects[0] : `${e.projects.length} projects`;
    lines.push(
      `• ${when}  [${e.rateLimitType ?? '?'}] ${e.status ?? '?'}${reset}` +
        `  ×${e.occurrences} (${where})`
    );
    if (e.isUsingOverage) {
      lines.push('    usage credits were carrying the request');
    } else if (e.overageStatus === 'rejected') {
      lines.push(`    no usage credits available${e.overageDisabledReason ? ` (${e.overageDisabledReason})` : ''}`);
    }
  }
  lines.push('');
  lines.push('Note: only rejections are logged locally. Use get_usage_limits for current utilization.');
  return lines.join('\n');
}
