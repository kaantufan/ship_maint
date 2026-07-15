import { MEDIA_CONTRACT } from '../config.mjs';
import { escapeHtml } from '../escape-html.mjs';

function getMedia(id) {
  const media = MEDIA_CONTRACT.find((candidate) => candidate.id === id);
  if (!media || id === 'social-card') throw new Error(`Unknown responsive landing media: ${id}`);
  return media;
}

function resolveAsset(assetMap, sourcePath, id) {
  const emitted = assetMap?.[sourcePath] ?? assetMap?.[sourcePath.split('/').at(-1)];
  if (!emitted) throw new Error(`Missing emitted media source: ${id}:${sourcePath}`);
  return `/${emitted}`;
}

function renderSourceSet({ media, format, mime, assetMap }) {
  const sources = media.sources[format];
  if (!Array.isArray(sources) || sources.length !== 4) throw new Error(`Incomplete ${format} source set: ${media.id}`);
  const srcset = sources.map(({ path, width }) => `${resolveAsset(assetMap, path, media.id)} ${width}w`).join(', ');
  return `<source type="${mime}" srcset="${escapeHtml(srcset)}" sizes="${escapeHtml(media.sizes)}">`;
}

export function renderResponsiveMedia({
  id,
  locale,
  assetMap,
  className = '',
  loading = 'lazy',
  fetchPriority = 'low',
  caption = true,
} = {}) {
  const media = getMedia(id);
  if (locale !== 'tr' && locale !== 'en') throw new Error(`Unsupported media locale: ${locale}`);
  if (loading !== 'lazy' && loading !== 'eager') throw new Error(`Unsupported media loading mode: ${loading}`);
  if (fetchPriority !== 'low' && fetchPriority !== 'high' && fetchPriority !== 'auto') throw new Error(`Unsupported media priority: ${fetchPriority}`);
  const alt = media.alt[locale];
  if (!alt) throw new Error(`Missing localized media alt: ${id}:${locale}`);
  const fallback = media.sources.jpeg.at(-1);
  const fallbackSrc = resolveAsset(assetMap, fallback.path, media.id);
  const classes = ['representative-media', className].filter(Boolean).join(' ');
  const captionText = locale === 'tr' ? 'Temsili görsel' : 'Representative image';
  const aspectToken = media.aspectRatio.replace(/\s+/g, '').replace('/', '-');

  const heroImageAttribute = id === 'home-hero' ? ' data-hero-image' : '';
  return `<figure class="${escapeHtml(classes)}" data-media-asset="${escapeHtml(id)}" data-media-slot="${escapeHtml(id)}" data-media-aspect="${escapeHtml(aspectToken)}" data-parallax>
    <picture>
      ${renderSourceSet({ media, format: 'avif', mime: 'image/avif', assetMap })}
      ${renderSourceSet({ media, format: 'webp', mime: 'image/webp', assetMap })}
      <source type="image/jpeg" srcset="${escapeHtml(media.sources.jpeg.map(({ path, width }) => `${resolveAsset(assetMap, path, media.id)} ${width}w`).join(', '))}" sizes="${escapeHtml(media.sizes)}">
      <img${heroImageAttribute} src="${escapeHtml(fallbackSrc)}" width="${media.intrinsic.width}" height="${media.intrinsic.height}" alt="${escapeHtml(alt)}" loading="${loading}" fetchpriority="${fetchPriority}" decoding="async">
    </picture>
    ${caption ? `<figcaption>${escapeHtml(captionText)}</figcaption>` : ''}
  </figure>`;
}
