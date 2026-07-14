import { LOCALES, ROUTES } from '../config.mjs';

export function routeHref(locale, routeId, fragment = '') {
  if (!LOCALES.some((candidate) => candidate.id === locale)) throw new Error(`Unsupported landing locale: ${locale}`);
  const route = ROUTES.find((candidate) => candidate.id === routeId);
  if (!route) throw new Error(`Unknown landing route: ${routeId}`);
  const path = locale === 'en' ? route.en : route.tr;
  const normalizedFragment = String(fragment).replace(/^#/, '');
  return `${path}${normalizedFragment ? `#${encodeURIComponent(normalizedFragment)}` : ''}`;
}
