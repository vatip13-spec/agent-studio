(function(root, factory) { const api = factory(); if (typeof module === 'object' && module.exports) module.exports = api; else root.StudioQuota = api; })(typeof window === 'undefined' ? globalThis : window, function() {
  const resetISO = value => { if (!value) return ''; const d = new Date(typeof value === 'number' ? value < 1e12 ? value * 1000 : value : value); return Number.isFinite(d.getTime()) ? d.toISOString() : ''; };
  function rows(agent, data, window, manual = {}, at = Date.now()) {
    const found = [];
    if (agent === 'codex' && data) {
      const buckets = data.rateLimitsByLimitId ? Object.values(data.rateLimitsByLimitId) : data.rateLimits ? [data.rateLimits] : [];
      for (const bucket of buckets) for (const key of ['primary', 'secondary']) {
        const x = bucket[key]; if (!x) continue;
        const duration = x.windowDurationMins;
        const kind = duration ? duration === 300 ? 'five_hour' : duration === 10080 ? 'seven_day' : 'other' : key === 'primary' ? 'five_hour' : 'seven_day';
        if (kind === window) found.push({ name: bucket.limitName || bucket.limitId || 'Codex', remaining: x.usedPercent == null ? null : Math.max(0, Math.min(100, 100 - Number(x.usedPercent))), reset: resetISO(x.resetsAt) });
      }
    } else {
      const classify = value => /week|seven.?day|7.?day|\b7d\b|위클리|주간/i.test(value) ? 'seven_day' : /five.?hour|5.?hour|\b5h\b|session|5시간/i.test(value) ? 'five_hour' : '';
      const visit = (obj, inherited = '', depth = 0, group = '', keyHint = '') => {
        if (!obj || typeof obj !== 'object' || depth > 8) return;
        // The closest explicit period wins. Never let a parent's Five Hour label
        // relabel a nested weekly quota as another five-hour item.
        const minutes = Number(obj.windowDurationMins ?? obj.window_duration_mins);
        const local = classify([obj.window, obj.period, obj.limit, obj.limitType, obj.bucketId].filter(Boolean).join(' '));
        const kind = Number.isFinite(minutes) ? minutes === 300 ? 'five_hour' : minutes === 10080 ? 'seven_day' : 'unknown' : local || classify(keyHint) || classify([obj.name,obj.label].filter(Boolean).join(' ')) || inherited;
        const ownName = obj.modelGroup || obj.model_group || obj.model || obj.name || obj.label;
        group = ownName && !classify(String(ownName)) ? ownName : group;
        const fraction = obj.remainingFraction ?? obj.remaining_fraction;
        const percent = obj.remainingPercent ?? obj.remaining_percent ?? obj.remainingPercentage ?? (fraction != null ? Number(fraction) * 100 : obj.used_percentage != null ? 100 - Number(obj.used_percentage) : null);
        const reset = resetISO(obj.resetTime ?? obj.reset_time ?? obj.resetsAt ?? obj.resetAt ?? obj.resets_at);
        if (kind === window && percent != null && Number.isFinite(Number(percent))) found.push({ name: group || (agent === 'claude' ? 'Claude Code' : 'AGY'), remaining: Math.max(0, Math.min(100, Number(percent))), reset });
        else if (kind === window && Number.isFinite(obj.remainingCount ?? obj.remaining_count ?? obj.remaining)) found.push({ name: group || agent, count: obj.remainingCount ?? obj.remaining_count ?? obj.remaining, remaining: null, reset });
        for (const [key, value] of Object.entries(obj)) if (value && typeof value === 'object') visit(value, kind, depth + 1, group, key);
      }; visit(data);
    }
    const configured = manual?.[agent]?.[window];
    if (configured && (configured.remaining != null && configured.remaining !== '' || configured.reset)) {
      if (configured.remaining != null && configured.remaining !== '') return [{ name: '수동 입력', remaining: Number(configured.remaining), reset: resetISO(configured.reset), manual: true, expired: !!configured.reset && new Date(configured.reset).getTime() <= at }];
      if (found.length) for (const row of found) { row.reset = resetISO(configured.reset); row.manualReset = true; }
      else return [{ name: '초기화 시각 수동 설정', remaining: null, reset: resetISO(configured.reset), manualReset: true }];
    }
    return found.map(row => ({ ...row, expired: !!row.reset && new Date(row.reset).getTime() <= at }));
  }
  function summary(agent, data, window, manual = {}, at = Date.now()) {
    const items = rows(agent, data, window, manual, at);
    const label = window === 'seven_day' ? '위클리' : '5시간';
    const valid = items.filter(r => !r.expired && r.remaining != null && Number.isFinite(r.remaining));
    if (valid.length) {
      const selected = valid.reduce((a,b) => a.remaining <= b.remaining ? a : b);
      return { ...selected, sourceName: selected.name, name: label, limitCount: items.length };
    }
    return { ...(items.find(r => !r.expired) || items[0] || { remaining: null, reset: '' }), name: label, limitCount: items.length };
  }
  function countdown(reset, at = Date.now()) {
    const end = new Date(reset).getTime(); if (!Number.isFinite(end)) return '초기화 시각 미제공';
    const minutes = Math.ceil((end - at) / 60000); if (minutes <= 0) return '초기화 시각 경과 · 갱신 필요';
    const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60), mins = minutes % 60;
    return '초기화까지 ' + (days ? days + '일 ' : '') + (hours ? hours + '시간 ' : '') + mins + '분';
  }
  return { rows, summary, countdown, resetISO };
});
