const EMAIL = /^[^\s@?&#]+@[^\s@?&#]+$/;

export function createMailto({ to, subject, body } = {}) {
  if (typeof to !== 'string' || !EMAIL.test(to) || /[\r\n]/.test(to)) throw new Error('Invalid mailto recipient');
  const query = [];
  for (const [key, value] of [['subject', subject], ['body', body]]) {
    if (value === undefined) continue;
    if (typeof value !== 'string') throw new TypeError(`Invalid mailto ${key}`);
    if (key === 'subject' && /[\r\n]/.test(value)) throw new Error('Invalid mailto subject');
    query.push(`${key}=${encodeURIComponent(value)}`);
  }
  return `mailto:${to}${query.length ? `?${query.join('&')}` : ''}`;
}
