import fs from 'node:fs';
import path from 'node:path';

import { render } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { EvidenceCamera } from '@/components/EvidenceCamera';
import { resolveCaptureFrame, resolveResponsiveLayout } from '@/design/responsive';
import '@/i18n';

const viewports = [
  { width: 360, height: 800 },
  { width: 768, height: 1024 },
  { width: 1024, height: 768 },
  { width: 1280, height: 800 },
] as const;

test.each(viewports.flatMap((viewport) => [1, 2].map((fontScale) => ({ ...viewport, fontScale }))))(
  'bounds photo and QR capture at $width x $height and $fontScale x text',
  (metrics) => {
    const layout = resolveResponsiveLayout(metrics);
    const photo = resolveCaptureFrame(metrics, 'photo');
    const qr = resolveCaptureFrame(metrics, 'qr');
    const reservedChrome = 96 * Math.min(Math.max(metrics.fontScale, 1), 2);

    expect(layout.contentWidth).toBeLessThanOrEqual(metrics.width);
    expect(photo.width).toBeLessThanOrEqual(layout.contentWidth);
    expect(photo.height + reservedChrome).toBeLessThanOrEqual(metrics.height);
    expect(qr.width).toBe(qr.height);
    expect(qr.height + reservedChrome).toBeLessThanOrEqual(metrics.height);
    if (metrics.fontScale === 2) expect(layout.columns).toBe(1);
  },
);

test('evidence camera consumes the resolved capture frame instead of percentage aspect ratio', () => {
  const view = render(
    <EvidenceCamera
      captureOverride={() => null}
      onCancel={jest.fn()}
      onPlaintextCleanupFailure={jest.fn()}
      onUsePhoto={jest.fn()}
    />,
  );
  const frame = StyleSheet.flatten(view.getByTestId('e2e-camera-fixture').props.style);
  expect(frame).toEqual(expect.objectContaining({ width: expect.any(Number), height: expect.any(Number) }));
  expect(frame).not.toHaveProperty('aspectRatio');
});

test('both production capture surfaces use the shared photo or QR frame resolver', () => {
  const root = path.resolve(__dirname, '../..');
  const evidence = fs.readFileSync(path.join(root, 'src/components/EvidenceCamera.tsx'), 'utf8');
  const assets = fs.readFileSync(path.join(root, 'src/components/AssetsBoard.tsx'), 'utf8');
  expect(evidence).toMatch(/resolveCaptureFrame\([^)]*['"]photo['"]/s);
  expect(assets).toMatch(/resolveCaptureFrame\([^)]*['"]qr['"]/s);
});
