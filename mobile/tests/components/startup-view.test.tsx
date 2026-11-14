import { fireEvent, render, screen } from '@testing-library/react-native';
import { Animated } from 'react-native';

import { MotionContext } from '@/components/motion';
import { StartupView } from '@/components/StartupView';
import tokens from '@/design/tokens.json';
import i18n from '@/i18n';

const motion = (reduceMotion: boolean, active = true) => (
  <MotionContext value={{ reduceMotion, active }}><StartupView failed={false} onRetry={jest.fn()} /></MotionContext>
);

beforeEach(async () => { await i18n.changeLanguage('en'); });

test('shows the brand and the loading message on the theme background instead of a bare spinner', () => {
  render(motion(true));
  expect(screen.getByText('Neryth CMMS')).toBeOnTheScreen();
  expect(screen.getByText(i18n.t('states.loading.description'))).toBeOnTheScreen();
  const style = screen.getByTestId('runtime-attachment-pending').props.style as { backgroundColor: string }[];
  expect(style.some((entry) => entry.backgroundColor === tokens.color.light.background)).toBe(true);
});

test('pulses only when motion is allowed', () => {
  const loop = jest.spyOn(Animated, 'loop');
  try {
    render(motion(true));
    screen.unmount();
    render(motion(false, false));
    screen.unmount();
    expect(loop).not.toHaveBeenCalled();
    render(motion(false));
    expect(loop).toHaveBeenCalledTimes(1);
  } finally {
    loop.mockRestore();
  }
});

test('a failed attach keeps the retry action instead of the pulse', () => {
  const onRetry = jest.fn();
  render(<StartupView failed onRetry={onRetry} />);
  expect(screen.getByText(i18n.t('states.unavailable.description'))).toBeOnTheScreen();
  fireEvent.press(screen.getByTestId('runtime-attachment-retry'));
  expect(onRetry).toHaveBeenCalledTimes(1);
});
