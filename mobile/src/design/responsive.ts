export type ViewportMetrics = Readonly<{
  width: number;
  height: number;
  fontScale: number;
}>;

export type ResponsiveLayout = Readonly<{
  contentWidth: number;
  horizontalPadding: number;
  layout: 'phone' | 'tablet' | 'wide';
  columns: 1 | 2 | 3;
  scaledText: boolean;
}>;

export const RESPONSIVE_LIMITS = Object.freeze({
  minimumWidth: 320,
  minimumHeight: 480,
  tabletBreakpoint: 768,
  wideBreakpoint: 1200,
  contentMaximum: 1120,
  phoneHorizontalPadding: 16,
  regularHorizontalPadding: 32,
  scaledTextThreshold: 1.75,
});

export const CAPTURE_LIMITS = Object.freeze({
  photoMaximumWidth: 560,
  qrMaximumWidth: 480,
  minimumVerticalChrome: 96,
});

function assertViewport(metrics: ViewportMetrics): void {
  if (!Number.isFinite(metrics.width)
    || !Number.isFinite(metrics.height)
    || !Number.isFinite(metrics.fontScale)
    || metrics.width < RESPONSIVE_LIMITS.minimumWidth
    || metrics.height < RESPONSIVE_LIMITS.minimumHeight
    || metrics.fontScale <= 0) {
    throw new TypeError('Invalid viewport metrics');
  }
}

export function resolveResponsiveLayout(metrics: ViewportMetrics): ResponsiveLayout {
  assertViewport(metrics);
  const layout = metrics.width >= RESPONSIVE_LIMITS.wideBreakpoint
    ? 'wide'
    : metrics.width >= RESPONSIVE_LIMITS.tabletBreakpoint ? 'tablet' : 'phone';
  const scaledText = metrics.fontScale >= RESPONSIVE_LIMITS.scaledTextThreshold;
  const horizontalPadding = layout === 'phone' || scaledText
    ? RESPONSIVE_LIMITS.phoneHorizontalPadding
    : RESPONSIVE_LIMITS.regularHorizontalPadding;
  const contentWidth = Math.floor(Math.min(
    metrics.width - horizontalPadding * 2,
    RESPONSIVE_LIMITS.contentMaximum,
  ));
  const columns: 1 | 2 | 3 = scaledText || layout === 'phone'
    ? 1
    : layout === 'wide' ? 3 : 2;
  return Object.freeze({ contentWidth, horizontalPadding, layout, columns, scaledText });
}

export function resolveCaptureFrame(
  metrics: ViewportMetrics,
  kind: 'photo' | 'qr',
): Readonly<{ width: number; height: number }> {
  assertViewport(metrics);
  if (kind !== 'photo' && kind !== 'qr') throw new TypeError('Invalid capture kind');
  const { contentWidth } = resolveResponsiveLayout(metrics);
  const boundedFontScale = Math.min(Math.max(metrics.fontScale, 1), 2);
  const availableHeight = Math.floor(
    metrics.height - CAPTURE_LIMITS.minimumVerticalChrome * boundedFontScale,
  );
  if (kind === 'qr') {
    const width = Math.floor(Math.min(
      contentWidth,
      availableHeight,
      CAPTURE_LIMITS.qrMaximumWidth,
    ));
    return Object.freeze({ width, height: width });
  }
  const width = Math.floor(Math.min(
    contentWidth,
    availableHeight * 3 / 4,
    CAPTURE_LIMITS.photoMaximumWidth,
  ));
  return Object.freeze({ width, height: Math.floor(width * 4 / 3) });
}
