import { SITE_ORIGIN } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';

function documentShell({ locale, title, canonical, body, refresh, script, stylesheet }) {
  return `<!doctype html>
<html lang="${escapeHtml(locale)}">
  <head>
    <meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <meta name="robots" content="noindex,follow">
    <link rel="canonical" href="${escapeHtml(`${SITE_ORIGIN}${canonical}`)}">
${stylesheet ? `    <link rel="stylesheet" href="/${escapeHtml(stylesheet)}">
` : ''}${refresh ? `    <meta http-equiv="refresh" content="0;url=${escapeHtml(refresh)}">
` : ''}
    <title>${escapeHtml(title)}</title>
  </head>
  <body>${body}${script ? `<script type="module" src="/${escapeHtml(script)}"></script>` : ''}</body>
</html>`;
}

export function renderLocaleGateway(assetMap = {}) {
  const gatewayScript = assetMap['js/gateway.js'];
  const gatewayStyles = assetMap['css/gateway.css'];
  if (!gatewayScript) throw new Error('Locale gateway requires its hashed external script');
  if (!gatewayStyles) throw new Error('Locale gateway requires its hashed self-hosted stylesheet');
  return documentShell({
    locale: 'tr',
    title: 'Dil seçin | Neryth / Choose a language | Neryth',
    canonical: '/en/',
    body: `<main><h1>Neryth</h1><p>Dil seçin / Choose a language</p><nav aria-label="Dil seçimi / Language selection"><a href="/tr/">Türkçe</a> <a href="/en/" hreflang="en">English</a></nav></main>`,
    script: gatewayScript,
    stylesheet: gatewayStyles,
  });
}

export function renderCompatibilityRedirect({ locale, to }) {
  const isTurkish = locale === 'tr';
  const title = isTurkish ? 'Yönlendiriliyor | Neryth' : 'Redirecting | Neryth';
  const label = isTurkish ? 'Yeni sayfaya geçin' : 'Continue to the new page';
  return documentShell({
    locale,
    title,
    canonical: to,
    refresh: to,
    body: `<main><p><a href="${escapeHtml(to)}">${escapeHtml(label)}</a></p></main>`,
  });
}
