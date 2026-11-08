import { act, render } from '@testing-library/react-native';
import { Keyboard, Platform, Text, View } from 'react-native';

import { PinnedFrame, ScaffoldViewportContext } from '@/components/PinnedFrame';
import '@/i18n';

const WINDOW_TOP = 100;
const VIEWPORT = 700;
const FRAME_TOP = 40;

let listeners: Record<string, (event?: unknown) => void>;
let removals: jest.Mock[];

beforeEach(() => {
  listeners = {};
  removals = [];
  jest.replaceProperty(Platform, 'OS', 'ios');
  jest.spyOn(Keyboard, 'metrics').mockReturnValue(undefined);
  jest.spyOn(Keyboard, 'addListener').mockImplementation((event, listener) => {
    listeners[event] = listener as (event?: unknown) => void;
    const remove = jest.fn();
    removals.push(remove);
    return { remove } as unknown as ReturnType<typeof Keyboard.addListener>;
  });
  // The frame sits FRAME_TOP below the scaffold viewport top; in the window it is where the viewport is.
  // Its window height follows the style it was given, like a real layout would.
  jest.spyOn(View.prototype as unknown as { measureLayout: jest.Mock }, 'measureLayout')
    .mockImplementation(((_node: unknown, onSuccess: (x: number, y: number) => void) => onSuccess(0, FRAME_TOP)) as never);
});
afterEach(() => jest.restoreAllMocks());

function frameHeight(view: ReturnType<typeof render>) {
  const style = view.getByTestId('frame').props.style as { height?: number };
  return style.height;
}

function mount() {
  const scrollRef = { current: { getNativeScrollRef: () => ({}) } } as never;
  const tree = (
    <ScaffoldViewportContext value={{ height: VIEWPORT, scrollRef, safeBottom: true }}>
      <PinnedFrame footer={<Text>dock</Text>} testID="frame"><Text>body</Text></PinnedFrame>
    </ScaffoldViewportContext>
  );
  const view = render(tree);
  // measureInWindow reports the frame at its current height, so the keyboard overlap is derived from it.
  jest.spyOn(View.prototype as unknown as { measureInWindow: jest.Mock }, 'measureInWindow')
    .mockImplementation(((onSuccess: (x: number, y: number, w: number, h: number) => void) => {
      onSuccess(0, WINDOW_TOP + FRAME_TOP, 360, frameHeight(view) ?? 0);
    }) as never);
  return view;
}

test('the frame shrinks by the keyboard overlap so the dock sits above the keyboard, and restores on hide', () => {
  const view = mount();
  expect(frameHeight(view)).toBe(VIEWPORT - FRAME_TOP);
  // Frame bottom in the window: 100 + 40 + 660 = 800. A keyboard whose top edge is 560 covers 240 of it.
  act(() => listeners.keyboardWillShow!({ endCoordinates: { screenY: 560 } }));
  expect(frameHeight(view)).toBe(VIEWPORT - FRAME_TOP - 240);
  act(() => listeners.keyboardWillHide!());
  expect(frameHeight(view)).toBe(VIEWPORT - FRAME_TOP);
});

test('a keyboard that does not reach the frame leaves its height alone, and overlap never goes negative', () => {
  const view = mount();
  act(() => listeners.keyboardWillShow!({ endCoordinates: { screenY: 2000 } }));
  expect(frameHeight(view)).toBe(VIEWPORT - FRAME_TOP);
});

test('Android listens to the Did events and both subscriptions are removed on unmount', () => {
  jest.replaceProperty(Platform, 'OS', 'android');
  const view = mount();
  expect(listeners.keyboardWillShow).toBeUndefined();
  act(() => listeners.keyboardDidShow!({ endCoordinates: { screenY: 560 } }));
  expect(frameHeight(view)).toBe(VIEWPORT - FRAME_TOP - 240);
  view.unmount();
  for (const remove of removals) expect(remove).toHaveBeenCalledTimes(1);
  expect(removals).toHaveLength(2);
});
