import { StyleSheet, View } from 'react-native';

import { Button } from './Button';

export function ActionDock({
  primaryLabel,
  onPrimaryPress,
  primaryTestID,
  primaryDisabled = false,
  primaryBusy = false,
  secondaryLabel,
  onSecondaryPress,
  secondaryTestID,
  secondaryDisabled = false,
}: {
  primaryLabel: string;
  onPrimaryPress(): void;
  primaryTestID: string;
  primaryDisabled?: boolean;
  primaryBusy?: boolean;
  secondaryLabel?: string | undefined;
  onSecondaryPress?: (() => void) | undefined;
  secondaryTestID?: string | undefined;
  secondaryDisabled?: boolean;
}) {
  return (
    <View style={styles.container} testID="action-dock">
      <Button
        busy={primaryBusy}
        disabled={primaryDisabled}
        label={primaryLabel}
        onPress={onPrimaryPress}
        operational
        testID={primaryTestID}
        variant="primary"
      />
      {secondaryLabel && onSecondaryPress && secondaryTestID ? (
        <Button
          disabled={secondaryDisabled}
          label={secondaryLabel}
          onPress={onSecondaryPress}
          testID={secondaryTestID}
        />
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { gap: 8, paddingTop: 4 },
});
