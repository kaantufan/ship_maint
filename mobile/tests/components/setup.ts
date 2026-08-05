jest.mock('expo-localization', () => ({
  getLocales: () => [{ languageCode: 'en', languageTag: 'en-US', textDirection: 'ltr' }],
}));

jest.mock('expo-camera', () => {
  const React = jest.requireActual<typeof import('react')>('react');
  const { View } = jest.requireActual<typeof import('react-native')>('react-native');
  const MockCameraView = React.forwardRef((props: any, ref: any) => {
    const { onCameraReady } = props;
    React.useImperativeHandle(ref, () => ({
      takePictureAsync: async (options: unknown) => {
        (global as any).__nerythCameraOptions = options;
        return { uri: '/camera/photo.jpg', width: 1200, height: 1600, format: 'jpg' };
      },
    }));
    React.useEffect(() => { onCameraReady?.(); }, [onCameraReady]);
    return React.createElement(View, { testID: 'mock-camera-view' });
  });
  MockCameraView.displayName = 'MockCameraView';
  return {
    useCameraPermissions: () => [{ granted: true, canAskAgain: true }, jest.fn()],
    CameraView: MockCameraView,
  };
});
