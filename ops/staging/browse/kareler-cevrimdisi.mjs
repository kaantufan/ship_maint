// Only the offline-label frames of kareler.mjs (few requests: a second full run inside the API rate-limit window gets 429).
process.env.KARELER_ONLY = '28,29,30';
await import('./kareler.mjs');
