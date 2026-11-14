import { act, fireEvent, render } from '@testing-library/react-native';
import { StyleSheet, View } from 'react-native';

import { Button } from '@/components/Button';
import { SegmentedControl } from '@/components/SegmentedControl';
import { FieldProjectionState } from '@/components/FieldProjectionState';
import { FieldRecordCard } from '@/components/FieldRecordCard';
import { FieldStatePanel } from '@/components/FieldStatePanel';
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

  test('a disabled reason is also announced as the accessibility hint, and only while disabled', () => {
    const view = render(<Button disabled disabledReason="Write a note first" label="Send" onPress={jest.fn()} testID="send" />);
    expect(view.getByTestId('send')).toHaveProp('accessibilityHint', 'Write a note first');
    view.rerender(<Button disabledReason="Write a note first" label="Send" onPress={jest.fn()} testID="send" />);
    expect(view.getByTestId('send').props.accessibilityHint).toBeUndefined();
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

  test('without onError a throw propagates to the caller; a throwing onError never escapes', () => {
    const view = render(<Button label="Go" onPress={() => { throw new Error('sync'); }} testID="go" />);
    expect(() => fireEvent.press(view.getByTestId('go'))).toThrow('sync');
    view.rerender(<Button label="Go" onError={() => { throw new Error('reporter'); }} onPress={() => { throw new Error('sync'); }} testID="go" />);
    expect(() => fireEvent.press(view.getByTestId('go'))).not.toThrow();
  });

  test('passes onPressIn and accessibilityLabel through', () => {
    const onPressIn = jest.fn();
    const view = render(<Button accessibilityLabel="Sign out of this device" label="Sign out" onPress={jest.fn()} onPressIn={onPressIn} testID="out" />);
    fireEvent(view.getByTestId('out'), 'pressIn');
    expect(onPressIn).toHaveBeenCalledTimes(1);
    expect(view.getByTestId('out')).toHaveProp('accessibilityLabel', 'Sign out of this device');
  });

  test('busy labels keep full text contrast while disabled labels stay muted', () => {
    const view = render(<><Button busy label="Creating" onPress={jest.fn()} testID="busy" /><Button disabled label="Off" onPress={jest.fn()} testID="off" /></>);
    expect(view.getByText('Creating')).toHaveStyle({ color: tokens.color.light.text });
    expect(view.getByText('Off')).toHaveStyle({ color: tokens.color.light.disabledText });
  });

  test('danger is a solid critical button, distinct from the soft-red destructive variant', () => {
    const view = render(<><Button label="Delete" onPress={jest.fn()} testID="danger" variant="danger" /><Button label="Arm" onPress={jest.fn()} testID="arm" variant="destructive" /></>);
    expect(flat(view.getByTestId('danger')).backgroundColor).toBe(tokens.color.light.criticalFill);
    expect(view.getByText('Delete')).toHaveStyle({ color: tokens.color.light.onAction });
    expect(flat(view.getByTestId('arm')).backgroundColor).toBe(tokens.color.light.criticalBg);
    expect(view.getByText('Arm')).toHaveStyle({ color: tokens.color.light.critical });
  });

  test('primary is the tint fill with the soft shadow; secondary is the neutral fill with primary text; no variant draws a border', () => {
    const view = render(<><Button label="Go" onPress={jest.fn()} testID="primary" variant="primary" /><Button label="Back" onPress={jest.fn()} testID="secondary" /><Button label="More" onPress={jest.fn()} testID="plain" variant="tertiary" /></>);
    expect(flat(view.getByTestId('primary'))).toMatchObject({ backgroundColor: tokens.color.light.action, borderRadius: tokens.radius.control, minHeight: tokens.size.button });
    expect(flat(view.getByTestId('primary')).shadowOpacity).toBe(tokens.elevation.light.raised.shadowOpacity);
    expect(view.getByText('Go')).toHaveStyle({ color: tokens.color.light.onAction, fontWeight: '600' });
    expect(flat(view.getByTestId('secondary')).backgroundColor).toBe(tokens.color.light.fill);
    expect(flat(view.getByTestId('secondary')).shadowOpacity).toBeUndefined();
    expect(view.getByText('Back')).toHaveStyle({ color: tokens.color.light.text });
    expect(flat(view.getByTestId('plain')).backgroundColor).toBe('transparent');
    expect(view.getByText('More')).toHaveStyle({ color: tokens.color.light.actionText });
    for (const id of ['primary', 'secondary', 'plain']) expect(flat(view.getByTestId(id)).borderWidth).toBe(0);
  });

  test('keeps the 48 point touch target, the 54 point operational button, font scaling cap and iconOnly label', () => {
    const view = render(
      <>
        <Button label="Default" onPress={jest.fn()} testID="default" />
        <Button label="Operational" onPress={jest.fn()} operational testID="operational" />
        <Button icon="search" iconOnly label="Search" onPress={jest.fn()} testID="icon" />
      </>,
    );
    expect(flat(view.getByTestId('default')).minHeight).toBe(48);
    expect(flat(view.getByTestId('operational')).minHeight).toBe(tokens.size.button);
    expect(tokens.size.button).toBe(54);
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

  test('rows draw a full focus ring for keyboard and switch-control users', () => {
    const view = render(<ListSection><ListRow onPress={jest.fn()} testID="row" title="Security" /></ListSection>);
    expect(flat(view.getByTestId('row')).borderWidth ?? 0).toBe(0);
    fireEvent(view.getByTestId('row'), 'focus');
    expect(flat(view.getByTestId('row')).borderWidth).toBe(tokens.accessibility.focusIndicatorWidth);
    fireEvent(view.getByTestId('row'), 'blur');
    expect(flat(view.getByTestId('row')).borderWidth ?? 0).toBe(0);
  });

  test('a section of radio rows is a radio group; mixed sections are not', () => {
    const view = render(
      <>
        <ListSection testID="radios">
          <ListRow onPress={jest.fn()} role="radio" testID="r1" title="One" />
          <ListRow onPress={jest.fn()} role="radio" testID="r2" title="Two" />
        </ListSection>
        <ListSection testID="mixed">
          <ListRow onPress={jest.fn()} role="radio" testID="m1" title="One" />
          <ListRow onPress={jest.fn()} testID="m2" title="Two" />
        </ListSection>
      </>,
    );
    expect(JSON.stringify(view.toJSON()).match(/"accessibilityRole":"radiogroup"/g)).toHaveLength(1);
  });

  test('the group is a borderless white surface; hairlines are inset to the text column and clear an icon tile', () => {
    const view = render(
      <ListSection testID="group">
        <ListRow onPress={jest.fn()} testID="a" title="Alpha" />
        <ListRow icon="settings-outline" onPress={jest.fn()} testID="b" title="Beta" />
        <ListRow onPress={jest.fn()} testID="c" title="Gamma" />
      </ListSection>,
    );
    const group = view.getByTestId('group').children[0] as unknown as { props: { style?: unknown } };
    expect(flat(group)).toMatchObject({ backgroundColor: tokens.color.light.surface, borderRadius: tokens.radius.card });
    expect(flat(group).borderWidth).toBeUndefined();
    const lines = view.UNSAFE_getAllByType(View).map(flat).filter((style) => style?.height === StyleSheet.hairlineWidth);
    expect(lines.map((style) => [style.backgroundColor, style.marginStart])).toEqual([
      [tokens.color.light.separator, 58], // above Beta: its icon tile pushes the text column
      [tokens.color.light.separator, 14], // above Gamma: text only
    ]);
  });

  test('a disabled row explains itself in readable muted text', () => {
    const view = render(<ListSection><ListRow disabled disabledReason="Needs a connection" onPress={jest.fn()} testID="row" title="Sync" /></ListSection>);
    expect(view.getByText('Needs a connection')).toHaveStyle({ color: tokens.color.light.mutedText });
  });
});

describe('SegmentedControl', () => {
  test('is an iOS-style neutral track with a raised white thumb on the selected segment only', () => {
    const view = render(<SegmentedControl onChange={jest.fn()} segments={[{ value: 'a', label: 'One' }, { value: 'b', label: 'Two' }]} testID="seg" value="a" />);
    expect(flat(view.getByTestId('seg'))).toMatchObject({ backgroundColor: tokens.color.light.fill, borderRadius: tokens.radius.md });
    expect(flat(view.getByTestId('seg-a'))).toMatchObject({ backgroundColor: tokens.color.light.thumb, borderRadius: tokens.radius.thumb, shadowOpacity: tokens.elevation.light.thumb.shadowOpacity });
    expect(flat(view.getByTestId('seg-b')).backgroundColor).toBeUndefined();
    expect(flat(view.getByTestId('seg-a')).minHeight).toBeGreaterThanOrEqual(48);
    expect(view.getByText('One')).toHaveStyle({ fontWeight: '600' });
  });
});

describe('StatusLabel', () => {
  test('is a soft tinted pill: the tonal background with the tone text colour', () => {
    const view = render(<StatusLabel label="Overdue" testID="chip" tone="critical" />);
    expect(flat(view.getByTestId('chip'))).toMatchObject({ backgroundColor: tokens.color.light.criticalBg, borderRadius: tokens.radius.pill });
    expect(view.getByText('Overdue')).toHaveStyle({ color: tokens.color.light.critical, fontWeight: '600' });
  });

  test('is announced by its label and shows the tone icon unless one is given', () => {
    const view = render(<><StatusLabel label="Overdue" testID="chip" tone="critical" /><StatusLabel icon="time" label="Soon" testID="soon" tone="warning" /></>);
    expect(view.getByTestId('chip')).toHaveProp('accessibilityLabel', 'Overdue');
    expect(view.getByTestId('chip')).toHaveProp('accessibilityRole', 'text');
    expect(view.UNSAFE_getByProps({ name: 'warning' })).toBeTruthy();
    expect(view.UNSAFE_getByProps({ name: 'time' })).toBeTruthy();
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

describe('FieldStatePanel', () => {
  test('retry runs the handler and can be disabled', () => {
    const onRetry = jest.fn();
    const view = render(<FieldStatePanel onRetry={onRetry} state="stale" testID="panel" />);
    fireEvent.press(view.getByTestId('panel-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
    view.rerender(<FieldStatePanel onRetry={onRetry} retryDisabled state="stale" testID="panel" />);
    expect(view.getByTestId('panel-retry')).toBeDisabled();
  });
});

describe('FieldRecordCard', () => {
  test('announces the unrendered action label as an accessibility hint', () => {
    const view = render(<FieldRecordCard actionLabel="Open" onPress={jest.fn()} testID="card" title="Pump" />);
    expect(view.getByTestId('card')).toHaveProp('accessibilityHint', 'Open');
    expect(view.queryByText('Open')).toBeNull();
  });
});
