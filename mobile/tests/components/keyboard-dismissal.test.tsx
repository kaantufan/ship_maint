import { useState } from 'react';
import { act, fireEvent, render } from '@testing-library/react-native';
import { Keyboard, ScrollView, StyleSheet, TextInput } from 'react-native';
import { AppScaffold } from '@/components/AppScaffold';
import i18n from '@/i18n';

function NumericForm() {
  const [value, setValue] = useState('');
  return (
    <AppScaffold titleKey="app.name" subtitleKey="app.name">
      <TextInput keyboardType="decimal-pad" onChangeText={setValue} testID="numeric-entry" value={value} />
    </AppScaffold>
  );
}

let listeners: Record<string, () => void>;
let removals: jest.Mock[];

beforeEach(async () => {
  await i18n.changeLanguage('en');
  listeners = {};
  removals = [];
  jest.spyOn(Keyboard, 'isVisible').mockReturnValue(false);
  jest.spyOn(Keyboard, 'addListener').mockImplementation((event, listener) => {
    listeners[event] = listener as () => void;
    const remove = jest.fn();
    removals.push(remove);
    return { remove } as unknown as ReturnType<typeof Keyboard.addListener>;
  });
});

afterEach(() => jest.restoreAllMocks());

test('numeric entry has an explicit dismissal outside scrolling content and retains its value', async () => {
  const dismiss = jest.spyOn(Keyboard, 'dismiss').mockImplementation(() => {});
  const view = render(<NumericForm />);
  await act(async () => {});
  expect(view.queryByTestId('dismiss-keyboard')).toBeNull();
  fireEvent.changeText(view.getByTestId('numeric-entry'), '127,5');
  act(() => listeners.keyboardDidShow!());
  const action = view.getByRole('button', { name: 'Hide keyboard' });
  expect(StyleSheet.flatten(action.props.style).minHeight).toBeGreaterThanOrEqual(48);
  const scroll = view.UNSAFE_getByType(ScrollView);
  expect(scroll.findAllByProps({ testID: 'dismiss-keyboard' })).toHaveLength(0);
  fireEvent.press(action);
  expect(dismiss).toHaveBeenCalledTimes(1);
  // Only a real keyboard-hidden event removes the action; data is never cleared.
  expect(view.getByTestId('dismiss-keyboard')).toBeOnTheScreen();
  act(() => listeners.keyboardDidHide!());
  expect(view.queryByTestId('dismiss-keyboard')).toBeNull();
  expect(view.getByTestId('numeric-entry')).toHaveProp('value', '127,5');
});

test('a route mounted with an already visible keyboard exposes the localized action', async () => {
  await i18n.changeLanguage('tr');
  jest.mocked(Keyboard.isVisible).mockReturnValue(true);
  const view = render(<NumericForm />);
  await act(async () => {});
  expect(view.getByRole('button', { name: 'Klavyeyi kapat' })).toBeOnTheScreen();
});

test('leaving a route removes both keyboard subscriptions', async () => {
  const view = render(<NumericForm />);
  await act(async () => {});
  view.unmount();
  expect(removals).toHaveLength(2);
  for (const remove of removals) expect(remove).toHaveBeenCalledTimes(1);
});
