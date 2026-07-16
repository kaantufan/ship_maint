#!/usr/bin/env node
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import process from 'node:process';

function fail(message) {
  process.stderr.write(`ERROR: ${message}\n`);
  process.exitCode = 2;
}

function metric(run, name, field, fallback = 0) {
  const raw = run?.metrics?.[name]?.values?.[field];
  return Number.isFinite(raw) ? raw : fallback;
}

function median(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  if (sorted.length === 0) return Number.NaN;
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? (sorted[middle - 1] + sorted[middle]) / 2 : sorted[middle];
}

function percentDelta(control, candidate) {
  if (!Number.isFinite(control) || !Number.isFinite(candidate) || control === 0) return Number.NaN;
  return ((candidate - control) / control) * 100;
}

function format(value, suffix = '') {
  return Number.isFinite(value) ? `${value.toFixed(2)}${suffix}` : 'missing';
}

function cohortRuns(runs, cohort) {
  return runs
    .filter(({ json }) => json?.neryth?.runLabel?.startsWith(`${cohort}-`))
    .sort((a, b) => a.json.neryth.runLabel.localeCompare(b.json.neryth.runLabel, undefined, { numeric: true }));
}

function medians(runs) {
  return {
    cpu: median(runs.map(({ json }) => json?.neryth?.serverMetrics?.backendCpuPercent)),
    rss: median(runs.map(({ json }) => json?.neryth?.serverMetrics?.backendRssMb)),
    p50: median(runs.map(({ json }) => metric(json, 'http_req_duration', 'p(50)', Number.NaN))),
    p95: median(runs.map(({ json }) => metric(json, 'http_req_duration', 'p(95)', Number.NaN))),
    p99: median(runs.map(({ json }) => metric(json, 'http_req_duration', 'p(99)', Number.NaN))),
    throughput: median(runs.map(({ json }) => metric(json, 'http_reqs', 'rate', Number.NaN))),
    falsePositives: runs.reduce((sum, { json }) => sum + metric(json, 'golden_false_positives', 'count'), 0),
    requests: runs.reduce((sum, { json }) => sum + metric(json, 'http_reqs', 'count'), 0),
    uncontrolled5xx: runs.reduce((sum, { json }) => sum + metric(json, 'security_uncontrolled_5xx', 'count'), 0),
  };
}

function gate(name, pass, detail, blockers = []) {
  return { name, status: blockers.length > 0 ? 'HOLD' : pass ? 'PASS' : 'FAIL', detail, blockers };
}

export function compareSecurityPerformance(runs) {
  const controlRuns = cohortRuns(runs, 'control');
  const candidateRuns = cohortRuns(runs, 'candidate');
  if (controlRuns.length < 5 || candidateRuns.length < 5) {
    throw new Error(`at least five control and five candidate summaries are required; found ${controlRuns.length}/${candidateRuns.length}`);
  }

  const control = medians(controlRuns);
  const candidate = medians(candidateRuns);
  const p95Added = candidate.p95 - control.p95;
  const p99Added = candidate.p99 - control.p99;
  const throughputLoss = -percentDelta(control.throughput, candidate.throughput);
  const cpuDelta = percentDelta(control.cpu, candidate.cpu);
  const rssDelta = percentDelta(control.rss, candidate.rss);
  const errorRate = candidate.requests > 0 ? candidate.uncontrolled5xx / candidate.requests : Number.NaN;
  const missingServerMetrics = [];
  if (!Number.isFinite(control.cpu) || !Number.isFinite(candidate.cpu)) missingServerMetrics.push('backend CPU');
  if (!Number.isFinite(control.rss) || !Number.isFinite(candidate.rss)) missingServerMetrics.push('backend RSS');
  const benchmarkMetadata = [...controlRuns, ...candidateRuns].map(({ json }) => json?.neryth ?? {});
  const buildShas = new Set(benchmarkMetadata.map(({ buildSha }) => buildSha).filter(Boolean));
  const datasetIds = new Set(benchmarkMetadata.map(({ datasetId }) => datasetId).filter(Boolean));
  const requestedRates = new Set(benchmarkMetadata.map(({ requestedRps }) => requestedRps).filter(Number.isFinite));
  const controlRevisions = new Set(controlRuns.map(({ json }) => json?.neryth?.protectionRevision).filter(Boolean));
  const candidateRevisions = new Set(candidateRuns.map(({ json }) => json?.neryth?.protectionRevision).filter(Boolean));
  const benchmarkBlockers = [];
  if (buildShas.size !== 1 || benchmarkMetadata.some(({ buildSha }) => !/^[a-f0-9]{40}$/.test(buildSha ?? ''))) {
    benchmarkBlockers.push('runs do not share one immutable full build SHA');
  }
  if (datasetIds.size !== 1 || benchmarkMetadata.some(({ datasetId }) => !/^security-dataset-[a-f0-9]{16,64}$/.test(datasetId ?? ''))) {
    benchmarkBlockers.push('runs do not share one synthetic dataset snapshot');
  }
  if (requestedRates.size !== 1) benchmarkBlockers.push('runs do not declare one fixed requested RPS');
  if (controlRevisions.size !== 1 || candidateRevisions.size !== 1) {
    benchmarkBlockers.push('each cohort must declare one stable protection revision');
  } else if ([...controlRevisions][0] === [...candidateRevisions][0]) {
    benchmarkBlockers.push('control and candidate protection revisions are identical');
  }

  const attackRuns = runs.filter(({ json }) => [
    'security_blocked_at_edge',
    'security_rejected_at_origin',
    'security_unattributed_rejects',
    'security_protected_actions',
  ].some((name) => json?.metrics?.[name]));
  const edgeBlocks = attackRuns.reduce((sum, { json }) => sum + metric(json, 'security_blocked_at_edge', 'count'), 0);
  const originRejects = attackRuns.reduce((sum, { json }) => sum + metric(json, 'security_rejected_at_origin', 'count'), 0);
  const unknownRejects = attackRuns.reduce((sum, { json }) => sum + metric(json, 'security_unattributed_rejects', 'count'), 0);
  const protectedActions = attackRuns.reduce((sum, { json }) => sum + metric(json, 'security_protected_actions', 'count'), 0);
  const attack5xx = attackRuns.reduce((sum, { json }) => sum + metric(json, 'security_uncontrolled_5xx', 'count'), 0);
  const attackTotal = edgeBlocks + originRejects + unknownRejects + protectedActions;
  const edgeStopRate = attackTotal > 0 ? edgeBlocks / attackTotal : Number.NaN;

  const g8Blockers = [];
  if (attackRuns.length === 0) g8Blockers.push('attack corpus summaries are missing');
  if (unknownRejects > 0) g8Blockers.push('some rejects have no trusted edge/origin attribution');
  const g8 = gate(
    'G8 Availability',
    protectedActions === 0 && attack5xx === 0 && edgeStopRate >= 0.95,
    `edge stop ${format(edgeStopRate * 100, '%')}; protected actions ${protectedActions}; uncontrolled 5xx ${attack5xx}`,
    g8Blockers,
  );
  const fullGoldenFlowCoverage = candidateRuns.every(
    ({ json }) => json?.neryth?.goldenFlowCoverage === 'full',
  );
  const g9 = gate(
    'G9 False positive',
    candidate.falsePositives === 0,
    `${candidate.falsePositives} false blocks/challenges across ${candidate.requests} candidate requests`,
    fullGoldenFlowCoverage ? [] : ['full login, mutation, upload, Socket.IO, and AI golden-flow evidence is missing'],
  );
  const g10 = gate(
    'G10 Performance',
    p95Added <= Math.max(control.p95 * 0.05, 25) &&
      p99Added <= Math.max(control.p99 * 0.10, 75) &&
      throughputLoss <= 3 &&
      cpuDelta <= 5 &&
      rssDelta <= 5 &&
      errorRate < 0.005,
    `p95 +${format(p95Added, ' ms')}; p99 +${format(p99Added, ' ms')}; throughput loss ${format(throughputLoss, '%')}; CPU ${format(cpuDelta, '%')}; RSS ${format(rssDelta, '%')}; 5xx ${format(errorRate * 100, '%')}`,
    [
      ...(missingServerMetrics.length > 0 ? [`missing same-RPS telemetry: ${missingServerMetrics.join(', ')}`] : []),
      ...benchmarkBlockers,
    ],
  );

  return { attackRuns, candidate, candidateRuns, control, controlRuns, gates: [g8, g9, g10] };
}

export function renderReport(result) {
  const rows = result.gates.map((item) =>
    `| ${item.name} | **${item.status}** | ${item.detail}${item.blockers.length ? `; ${item.blockers.join('; ')}` : ''} |`,
  );
  return [
    '# Security protection performance report',
    '',
    '> Generated from alternating, immutable-build k6 summaries. HOLD means required evidence was absent; it is not treated as PASS.',
    '',
    `Control runs: ${result.controlRuns.length} · Candidate runs: ${result.candidateRuns.length} · Attack summaries: ${result.attackRuns.length}`,
    '',
    '| Gate | Verdict | Evidence |',
    '|---|---|---|',
    ...rows,
    '',
    '| Metric | Control median | Candidate median | Delta |',
    '|---|---:|---:|---:|',
    `| p50 | ${format(result.control.p50, ' ms')} | ${format(result.candidate.p50, ' ms')} | ${format(percentDelta(result.control.p50, result.candidate.p50), '%')} |`,
    `| p95 | ${format(result.control.p95, ' ms')} | ${format(result.candidate.p95, ' ms')} | ${format(percentDelta(result.control.p95, result.candidate.p95), '%')} |`,
    `| p99 | ${format(result.control.p99, ' ms')} | ${format(result.candidate.p99, ' ms')} | ${format(percentDelta(result.control.p99, result.candidate.p99), '%')} |`,
    `| Throughput | ${format(result.control.throughput, ' req/s')} | ${format(result.candidate.throughput, ' req/s')} | ${format(percentDelta(result.control.throughput, result.candidate.throughput), '%')} |`,
    `| Backend CPU | ${format(result.control.cpu, '%')} | ${format(result.candidate.cpu, '%')} | ${format(percentDelta(result.control.cpu, result.candidate.cpu), '%')} |`,
    `| Backend RSS | ${format(result.control.rss, ' MiB')} | ${format(result.candidate.rss, ' MiB')} | ${format(percentDelta(result.control.rss, result.candidate.rss), '%')} |`,
    '',
  ].join('\n');
}

async function main() {
  const args = process.argv.slice(2);
  const input = args[0];
  const outIndex = args.indexOf('--out');
  const output = outIndex >= 0 ? args[outIndex + 1] : undefined;
  if (!input || !output) return fail('usage: performance-compare.mjs <raw-directory> --out <report.md>');

  const files = (await readdir(input)).filter((name) => name.endsWith('.json')).sort();
  const runs = await Promise.all(files.map(async (name) => ({
    file: name,
    json: JSON.parse(await readFile(path.join(input, name), 'utf8')),
  })));
  const result = compareSecurityPerformance(runs);
  const report = renderReport(result);
  await mkdir(path.dirname(output), { recursive: true });
  await writeFile(output, report, 'utf8');
  process.stdout.write(`${output}\n`);
  if (result.gates.some(({ status }) => status !== 'PASS')) process.exitCode = 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url))) {
  main().catch((error) => fail(error instanceof Error ? error.message : String(error)));
}
