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
  const hasSecondary = Boolean(secondaryLabel && onSecondaryPress && secondaryTestID);
  // Back (neutral) leads and Continue fills the rest of the row; the row mirrors itself in RTL.
  return (
    <View style={styles.container} testID="action-dock">
      {hasSecondary ? (
        <View style={styles.secondary}>
          <Button
            disabled={secondaryDisabled}
            label={secondaryLabel!}
            onPress={onSecondaryPress!}
            operational
            testID={secondaryTestID!}
          />
        </View>
      ) : null}
      <View style={styles.primary}>
        <Button
          busy={primaryBusy}
          disabled={primaryDisabled}
          label={primaryLabel}
          onPress={onPrimaryPress}
          operational
          testID={primaryTestID}
          variant="primary"
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  container: { alignItems: 'flex-start', flexDirection: 'row', gap: 12, paddingTop: 4 },
  primary: { flex: 1 },
  secondary: { flexShrink: 0, maxWidth: '45%', minWidth: 104 },
});
