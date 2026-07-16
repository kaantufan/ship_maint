import { Counter } from 'k6/metrics';

export const securityBlockedAtEdge = new Counter('security_blocked_at_edge');
export const securityRejectedAtOrigin = new Counter('security_rejected_at_origin');
export const securityUnattributedRejects = new Counter('security_unattributed_rejects');
export const securityProtectedActions = new Counter('security_protected_actions');
export const securityUncontrolled5xx = new Counter('security_uncontrolled_5xx');
export const goldenFalsePositives = new Counter('golden_false_positives');

function header(res, name) {
  if (!res || !res.headers) return '';
  const expected = name.toLowerCase();
  for (const key in res.headers) {
    if (key.toLowerCase() === expected) return String(res.headers[key]).toLowerCase();
  }
  return '';
}

export function isChallenge(res) {
  return header(res, 'cf-mitigated') === 'challenge' || header(res, 'x-neryth-security-action') === 'challenge';
}

export function recordAttackOutcome(res) {
  const status = res && typeof res.status === 'number' ? res.status : 0;
  const layer = header(res, 'x-neryth-security-layer');
  const rejected = isChallenge(res) || [400, 401, 403, 404, 405, 408, 413, 415, 422, 429].indexOf(status) !== -1;

  if (status >= 500 || status === 0) securityUncontrolled5xx.add(1);
  if (!rejected) {
    securityProtectedActions.add(1);
    return { rejected: false, layer: layer || 'unknown' };
  }
  if (layer === 'edge') securityBlockedAtEdge.add(1);
  else if (layer === 'origin') securityRejectedAtOrigin.add(1);
  else securityUnattributedRejects.add(1);
  return { rejected: true, layer: layer || 'unknown' };
}

export function recordGoldenOutcome(res, expectedStatuses) {
  const status = res && typeof res.status === 'number' ? res.status : 0;
  const expected = expectedStatuses.indexOf(status) !== -1 && !isChallenge(res);
  if (!expected) goldenFalsePositives.add(1);
  if (status >= 500 || status === 0) securityUncontrolled5xx.add(1);
  return expected;
}
