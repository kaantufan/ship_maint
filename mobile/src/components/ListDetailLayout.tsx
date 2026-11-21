import { useState, type ReactNode } from 'react';
import { ScrollView, StyleSheet, View, useWindowDimensions } from 'react-native';
import { AppText as Text } from './AppText';

import { resolveResponsiveLayout } from '@/design/responsive';
import { useAppTheme } from '@/design/theme';
import { useMobileRuntime } from '@/runtime/context';

// Tablet list-detail: the list keeps its own scroll beside the open record. Phones push a route instead.
// `pinnedDetail` is for details that bring their own scroll and pinned footer (PinnedFrame); others scroll here.
export function ListDetailLayout({ list, detail, placeholder, pinnedDetail = false, testID }: {
  list: ReactNode;
  detail: ReactNode | null;
  placeholder: string;
  pinnedDetail?: boolean;
  testID: string;
}) {
  const { palette, tokens } = useAppTheme();
  const { width } = useWindowDimensions();
  return (
    <View style={styles.row} testID={testID}>
      <ScrollView
        contentContainerStyle={styles.listContent}
        keyboardShouldPersistTaps="handled"
        style={[styles.list, { borderColor: palette.border, width: Math.min(400, 0.4 * width) }]}
        testID={`${testID}-list`}
      >
        {list}
      </ScrollView>
      <View style={styles.detail} testID={`${testID}-detail`}>
        {detail === null ? (
          <Text maxFontSizeMultiplier={tokens.type.maximumScale} style={[styles.placeholder, { color: palette.mutedText }]} testID={`${testID}-placeholder`}>
            {placeholder}
          </Text>
        ) : pinnedDetail ? detail : (
          <ScrollView contentContainerStyle={styles.detailContent} keyboardShouldPersistTaps="handled">{detail}</ScrollView>
        )}
      </View>
    </View>
  );
}

// Two or more columns (tablet and wide, not at 200% text) open records beside the list instead of pushing a route.
export function useIsListDetail(): boolean {
  const { width, height, fontScale } = useWindowDimensions();
  return resolveResponsiveLayout({ width, height, fontScale }).columns > 1;
}

// The open record's id, forgotten when the facility changes so a stale id is never sent to another facility's API.
export function useListSelection(): readonly [string | null, (id: string | null) => void] {
  const { snapshot } = useMobileRuntime();
  const facilityId = snapshot.activeFacility?.id ?? null;
  const [selected, setSelected] = useState<{ facilityId: string | null; id: string } | null>(null);
  return [
    selected && selected.facilityId === facilityId ? selected.id : null,
    (id) => setSelected(id ? { facilityId, id } : null),
  ] as const;
}

const styles = StyleSheet.create({
  detail: { flex: 1, minWidth: 0 },
  detailContent: { flexGrow: 1, paddingStart: 16 },
  list: { borderEndWidth: StyleSheet.hairlineWidth, flexGrow: 0, flexShrink: 0 },
  listContent: { gap: 12, paddingEnd: 16 },
  placeholder: { fontSize: 16, lineHeight: 24, padding: 24, textAlign: 'center', writingDirection: 'auto' },
  row: { flex: 1, flexDirection: 'row' },
});
