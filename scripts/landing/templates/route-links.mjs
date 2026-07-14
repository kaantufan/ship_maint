import { ROUTES } from '../config.mjs';

export function routeHref(locale, routeId, fragment = '') {
  const route = ROUTES.find((candidate) => candidate.id === routeId);
  if (!route) throw new Error(`Unknown landing route: ${routeId}`);
  const path = locale === 'en' ? route.en : route.tr;
  return `${path}${fragment ? `#${fragment.replace(/^#/, '')}` : ''}`;
}
