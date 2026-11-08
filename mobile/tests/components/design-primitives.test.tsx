import { act, fireEvent, render } from '@testing-library/react-native';
import { StyleSheet } from 'react-native';

import { Button } from '@/components/Button';
import { FieldProjectionState } from '@/components/FieldProjectionState';
import { ListRow, ListSection } from '@/components/ListSection';
import { StatusLabel } from '@/components/StatusLabel';
import tokens from '@/design/tokens.json';
import i18n from '@/i18n';
import { useUIStore } from '@/store/uiStore';

const flat = (node: { props: { style?: unknown } }) => StyleSheet.flatten(node.props.style as never) as Record<string, unknown>;

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(() => { act(() => { useUIStore.setState({ themePreference: 'system' }); }); });

describe('Button', () => {
  test('disabled state uses disabled colours in dark mode and never opacity', () => {
    act(() => { useUIStore.setState({ themePreference: 'dark' }); });
    const view = render(<Button disabled label="Save" onPress={jest.fn()} testID="save" variant="primary" />);
    const style = flat(view.getByTestId('save'));
    expect(style.backgroundColor).toBe(tokens.color.dark.disabledBg);
    expect(style.opacity).toBeUndefined();
    expect(view.getByText('Save')).toHaveStyle({ color: tokens.color.dark.disabledText });
    expect(view.getByTestId('save')).toBeDisabled();
  });

  test('busy buttons are disabled and do not fire', () => {
    const onPress = jest.fn();
    const view = render(<Button busy label="Save" onPress={onPress} testID="save" />);
    expect(view.getByTestId('save')).toBeDisabled();
    expect(view.getByTestId('save').props.accessibilityState).toEqual(expect.objectContaining({ busy: true, disabled: true }));
    fireEvent.press(view.getByTestId('save'));
    expect(onPress).not.toHaveBeenCalled();
  });

  test('disabledReason renders only while disabled', () => {
    const view = render(<Button disabled disabledReason="Write a note first" label="Send" onPress={jest.fn()} testID="send" />);
    expect(view.getByText('Write a note first')).toBeOnTheScreen();
    view.rerender(<Button disabledReason="Write a note first" label="Send" onPress={jest.fn()} testID="send" />);
    expect(view.queryByText('Write a note first')).toBeNull();
  });

  test('rejections and synchronous throws are routed to onError', async () => {
    const onError = jest.fn();
    const view = render(<Button label="Go" onError={onError} onPress={() => Promise.reject(new Error('nope'))} testID="go" />);
    await act(async () => { fireEvent.press(view.getByTestId('go')); });
    expect(onError).toHaveBeenCalledTimes(1);
    view.rerender(<Button label="Go" onError={onError} onPress={() => { throw new Error('sync'); }} testID="go" />);
    await act(async () => { fireEvent.press(view.getByTestId('go')); });
    expect(onError).toHaveBeenCalledTimes(2);
  });

  test('keeps the 48 and 56 point targets, font scaling cap and iconOnly label', () => {
    const view = render(
      <>
        <Button label="Default" onPress={jest.fn()} testID="default" />
        <Button label="Operational" onPress={jest.fn()} operational testID="operational" />
        <Button icon="search" iconOnly label="Search" onPress={jest.fn()} testID="icon" />
      </>,
    );
    expect(flat(view.getByTestId('default')).minHeight).toBe(48);
    expect(flat(view.getByTestId('operational')).minHeight).toBe(56);
    expect(view.getByText('Default')).toHaveProp('maxFontSizeMultiplier', tokens.type.maximumScale);
    expect(view.getByTestId('icon')).toHaveProp('accessibilityLabel', 'Search');
    expect(view.queryByText('Search')).toBeNull();
  });
});

describe('ListSection', () => {
  test('radio rows expose checked and disabled state and fire onPress', () => {
    const onPress = jest.fn();
    const view = render(
      <ListSection title="Facility">
        <ListRow onPress={onPress} role="radio" selected testID="row-a" title="Alpha" />
        <ListRow disabled onPress={onPress} role="radio" testID="row-b" title="Beta" />
      </ListSection>,
    );
    expect(view.getByTestId('row-a')).toHaveProp('accessibilityRole', 'radio');
    expect(view.getByTestId('row-a').props.accessibilityState).toEqual(expect.objectContaining({ checked: true, disabled: false }));
    expect(view.getByTestId('row-b').props.accessibilityState).toEqual(expect.objectContaining({ checked: false, disabled: true }));
    fireEvent.press(view.getByTestId('row-a'));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(flat(view.getByTestId('row-a')).minHeight).toBeGreaterThanOrEqual(56);
  });
});

describe('StatusLabel', () => {
  test('uses the tonal background with the primary text colour', () => {
    const view = render(<StatusLabel label="Overdue" testID="chip" tone="critical" />);
    expect(flat(view.getByTestId('chip')).backgroundColor).toBe(tokens.color.light.criticalBg);
    expect(view.getByText('Overdue')).toHaveStyle({ color: tokens.color.light.text });
  });
});

describe('FieldProjectionState', () => {
  test('empty copy can be overridden so requests and assets never claim "Nothing assigned"', () => {
    const view = render(<FieldProjectionState empty emptyTitle="No requests yet" state="FRESH" testID="requests" />);
    expect(view.getByText('No requests yet')).toBeOnTheScreen();
    expect(view.queryByText('Nothing assigned')).toBeNull();
    view.rerender(<FieldProjectionState empty state="FRESH" testID="requests" />);
    expect(view.getByText('Nothing assigned')).toBeOnTheScreen();
  });
});
