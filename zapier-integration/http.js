const boundedDelay = (value, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(300, Math.max(1, Math.floor(parsed))) : fallback;
};

const afterResponse = (response, z) => {
  if (response.status === 429) {
    const delay = boundedDelay(response.getHeader?.('retry-after'), 60);
    throw new z.errors.ThrottledError('Neryth rate limit reached; retrying with the same idempotency key.', delay);
  }
  if (response.status >= 500 && response.status < 600) {
    throw new z.errors.ThrottledError('Neryth is temporarily unavailable; retrying with the same idempotency key.', 30);
  }
  if (response.status >= 400) response.throwForStatus();
  return response;
};

module.exports = { afterResponse, boundedDelay };
