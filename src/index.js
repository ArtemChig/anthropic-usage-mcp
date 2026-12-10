#!/usr/bin/env node
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';

import { resolveToken, AuthError } from './auth.js';
import { fetchUsage, normalizeUsage, formatUsage, UsageError } from './usage.js';
import { findRateLimitEvents, formatEvents } from './history.js';

const server = new McpServer({ name: 'anthropic-usage', version: '0.1.0' });

const textResult = (text, isError = false) => ({
  content: [{ type: 'text', text }],
  ...(isError ? { isError: true } : {}),
});

/* Short-lived cache so repeated checks in one conversation don't hammer the endpoint. */
let cache = { at: 0, payload: null, meta: null };
const CACHE_MS = 20000;

server.registerTool(
  'get_usage_limits',
  {
    title: 'Get Claude usage limits',
    description:
      'Current utilization and reset times for the Claude subscription rate-limit windows ' +
      '(5-hour session, weekly, weekly-Opus). Use this to check how much quota is left ' +
      'before starting expensive work.',
    inputSchema: {
      refresh: z
        .boolean()
        .optional()
        .describe('Bypass the 20-second cache and re-query the API.'),
    },
  },
  async ({ refresh = false }) => {
    let auth;
    try {
      auth = await resolveToken();
    } catch (err) {
      if (err instanceof AuthError) return textResult(`Auth error: ${err.message}`, true);
      throw err;
    }

    const meta = { scopes: auth.scopes };

    if (!refresh && cache.payload && Date.now() - cache.at < CACHE_MS) {
      const out = formatUsage(normalizeUsage(cache.payload), cache.meta ?? meta);
      return textResult(`${out}\n\n(cached ${Math.round((Date.now() - cache.at) / 1000)}s ago)`);
    }

    try {
      const payload = await fetchUsage(auth.token);
      cache = { at: Date.now(), payload, meta };
      return textResult(formatUsage(normalizeUsage(payload), meta));
    } catch (err) {
      if (err instanceof UsageError) return textResult(`Could not read usage: ${err.message}`, true);
      throw err;
    }
  }
);

server.registerTool(
  'get_rate_limit_history',
  {
    title: 'Get local rate-limit history',
    description:
      'Past occasions when a request was actually rejected for hitting a cap, read from ' +
      'local Claude Code transcripts. Only rejections are logged locally — this does not ' +
      'show current utilization.',
    inputSchema: {
      since_days: z.number().int().min(1).max(365).optional().describe('Lookback window. Default 30.'),
      limit: z.number().int().min(1).max(200).optional().describe('Max events to return. Default 20.'),
    },
  },
  async ({ since_days = 30, limit = 20 }) => {
    const result = findRateLimitEvents({ sinceDays: since_days, limit });
    return textResult(formatEvents(result, since_days));
  }
);

const transport = new StdioServerTransport();
await server.connect(transport);
