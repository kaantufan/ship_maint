// React Native Web has no Keyboard.metrics (PinnedFrame reads it on mount). A browser has no on-screen keyboard to report.
import { Keyboard as WebKeyboard } from 'react-native-web';
export * from 'react-native-web';
export const Keyboard = { ...WebKeyboard, metrics: () => null };
