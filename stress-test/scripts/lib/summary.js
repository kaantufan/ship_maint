function valueOr(data, metricName, valueName, fallback) {
  var metric = data && data.metrics ? data.metrics[metricName] : null;
  var raw = metric && metric.values ? metric.values[valueName] : null;
  return typeof raw === 'number' && isFinite(raw) ? raw : fallback;
}

export function metricValue(data, metricName, valueName) {
  return valueOr(data, metricName, valueName, 0);
}

export function metricFixed(data, metricName, valueName, digits) {
  return metricValue(data, metricName, valueName).toFixed(digits == null ? 0 : digits);
}

export function durationSeconds(data) {
  var durationMs = data && data.state ? data.state.testRunDurationMs : 0;
  return (typeof durationMs === 'number' && isFinite(durationMs) ? durationMs : 0) / 1000;
}

export function standardTextSummary(data, label, includeChecks) {
  var lines = [
    '',
    '=== ' + label + ' TEST SUMMARY ===',
    'Duration: ' + durationSeconds(data).toFixed(1) + 's',
    'Iterations: ' + metricFixed(data, 'iterations', 'count', 0),
    'HTTP Reqs: ' + metricFixed(data, 'http_reqs', 'count', 0) +
      ' (' + metricFixed(data, 'http_reqs', 'rate', 1) + ' req/s)',
    'Failed: ' + (metricValue(data, 'http_req_failed', 'rate') * 100).toFixed(2) + '%',
    'p50/p95/p99: ' + metricFixed(data, 'http_req_duration', 'p(50)', 0) + 'ms / ' +
      metricFixed(data, 'http_req_duration', 'p(95)', 0) + 'ms / ' +
      metricFixed(data, 'http_req_duration', 'p(99)', 0) + 'ms',
    'VUs max: ' + metricFixed(data, 'vus_max', 'max', 0),
  ];

  if (includeChecks) {
    lines.push('Checks pass: ' + (metricValue(data, 'checks', 'rate') * 100).toFixed(1) + '%');
  }

  lines.push('==============================', '');
  return lines.join('\n');
}
