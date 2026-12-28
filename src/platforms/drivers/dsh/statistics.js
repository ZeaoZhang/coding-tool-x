'use strict';

const { emptyTokens, addTokens } = require('./session-history-adapter');

const SOURCE = 'dsh';
const CST_OFFSET = 8 * 60 * 60 * 1000;
const DAY = 24 * 60 * 60 * 1000;

function createStatisticsDriver(index) {
  const empty = () => ({ requests: 0, tokens: emptyTokens(), cost: 0 });

  async function collect(options, date) {
    let start;
    if (date !== undefined) start = Date.parse(`${date}T00:00:00+08:00`);
    const rows = await index.getUsageGroups(SOURCE, { force: options.force, start, end: start === undefined ? undefined : start + DAY });
    const total = empty();
    const models = new Map();
    const channels = new Map();
    let lastUsed = null;
    for (const row of rows) {
      total.requests += row.requests;
      addTokens(total.tokens, row.tokens);
      if (row.lastUsed > lastUsed) lastUsed = row.lastUsed;
      for (const [groups, key] of [[models, row.model || 'unknown'], [channels, row.provider || 'unknown']]) {
        let entry = groups.get(key);
        if (!entry) groups.set(key, entry = { name: key, ...empty() });
        entry.requests += row.requests;
        addTokens(entry.tokens, row.tokens);
      }
    }
    const breakdown = { source: 'sessions', byChannel: Object.fromEntries(channels), byModel: Object.fromEntries(models) };
    if (date !== undefined) {
      return { ...breakdown, date, summary: { requests: total.requests, tokens: total.tokens.total, cost: total.cost } };
    }
    return {
      ...breakdown,
      lastUpdated: lastUsed ? new Date(lastUsed).toISOString() : null,
      global: { totalRequests: total.requests, totalTokens: total.tokens.total, totalCost: total.cost }
    };
  }

  return {
    getStatistics: (options = {}) => collect(options),
    getTodayStatistics: (options = {}) => collect(options, new Date(Date.now() + CST_OFFSET).toISOString().slice(0, 10)),
    getDailyStatistics(date, options = {}) {
      const timestamp = /^\d{4}-\d\d-\d\d$/.test(date) ? Date.parse(`${date}T00:00:00Z`) : NaN;
      if (!Number.isFinite(timestamp) || new Date(timestamp).toISOString().slice(0, 10) !== date) {
        return { status: 'invalid', error: 'Expected a valid date in YYYY-MM-DD format' };
      }
      return collect(options, date);
    }
  };
}

module.exports = { createStatisticsDriver };
