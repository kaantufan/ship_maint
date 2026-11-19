import fs from 'node:fs';
import path from 'node:path';

import { render } from '@testing-library/react-native';
import { Dimensions, StyleSheet, Text } from 'react-native';

import { EvidenceCamera } from '@/components/EvidenceCamera';
import { ListDetailLayout } from '@/components/ListDetailLayout';
import { OperationalContext } from '@/components/OperationalContext';
import { resolveCaptureFrame, resolveResponsiveLayout } from '@/design/responsive';
import '@/i18n';

const viewports = [
  { width: 280, height: 400 },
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

test('accepts finite compact viewports and never returns negative capture bounds', () => {
  const metrics = { width: 280, height: 400, fontScale: 1 } as const;
  const layout = resolveResponsiveLayout(metrics);
  const photo = resolveCaptureFrame(metrics, 'photo');
  const qr = resolveCaptureFrame(metrics, 'qr');

  expect(layout.contentWidth).toBeGreaterThanOrEqual(0);
  expect(photo.width).toBeGreaterThanOrEqual(0);
  expect(photo.height).toBeGreaterThanOrEqual(0);
  expect(qr.width).toBeGreaterThanOrEqual(0);
  expect(qr.height).toBeGreaterThanOrEqual(0);
});

test.each([
  { width: 0, height: 480, fontScale: 1 },
  { width: 320, height: 0, fontScale: 1 },
  { width: Number.NaN, height: 480, fontScale: 1 },
])('rejects invalid non-positive or non-finite viewport dimensions', (metrics) => {
  expect(() => resolveResponsiveLayout(metrics)).toThrow(TypeError);
});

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

function withWindow(metrics: { width: number; height: number; fontScale: number }, run: () => void) {
  const original = Dimensions.get('window');
  try {
    Dimensions.set({ window: { ...original, ...metrics } });
    run();
  } finally {
    Dimensions.set({ window: original });
  }
}

const appBarContext = {
  facilityName: 'MV Atlas Pioneer Long Facility Name', identityName: 'Mehmet Demir', connection: 'online' as const,
  lastSuccessfulSync: null, saveState: null,
};

test.each([
  [1, 0, undefined, 1],
  [2, '100%', 'wrap', undefined],
])('app bar at %s x text: facility basis %s, flexWrap %s, facility name lines %s', (fontScale, basis, wrap, lines) => {
  withWindow({ width: 402, height: 874, fontScale }, () => {
    const view = render(<OperationalContext context={appBarContext} onSyncPress={() => undefined} roleName="Technician" />);
    // The (non-pressable) facility header sits directly in the facility column.
    let column = view.getByTestId('facility-context').parent;
    while (column && StyleSheet.flatten(column.props.style)?.flexBasis === undefined) column = column.parent;
    expect(StyleSheet.flatten(column!.props.style).flexBasis).toBe(basis);
    // At normal text the bar is one row in every sync state (the facility name gives way); large text wraps.
    expect(StyleSheet.flatten(view.getByTestId('operational-context').props.style).flexWrap).toBe(wrap);
    expect(view.getByText('MV Atlas Pioneer Long Facility Name').props.numberOfLines).toBe(lines);
    view.unmount();
  });
});

test('list-detail caps the list pane at 400pt or 40 percent and shows the placeholder until a record opens', () => {
  withWindow({ width: 768, height: 1024, fontScale: 1 }, () => {
    const view = render(<ListDetailLayout detail={null} list={<Text>list</Text>} placeholder="Pick one" testID="split" />);
    expect(StyleSheet.flatten(view.getByTestId('split-list').props.style).width).toBeCloseTo(307.2);
    expect(view.getByTestId('split-placeholder')).toHaveTextContent('Pick one');
    view.unmount();
  });
  withWindow({ width: 1280, height: 800, fontScale: 1 }, () => {
    const view = render(<ListDetailLayout detail={<Text>open</Text>} list={<Text>list</Text>} placeholder="Pick one" testID="split" />);
    expect(StyleSheet.flatten(view.getByTestId('split-list').props.style).width).toBe(400);
    expect(view.queryByTestId('split-placeholder')).toBeNull();
    expect(view.getByText('open')).toBeOnTheScreen();
    view.unmount();
  });
});
