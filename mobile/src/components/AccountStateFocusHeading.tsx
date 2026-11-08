import type { PropsWithChildren } from 'react';
import { useEffect, useRef } from 'react';
import { type StyleProp, type Text as RNText, type TextStyle } from 'react-native';
import { AppText as Text } from './AppText';
import { focusAccountStateHeading } from '@/presentation/accountStateAccessibility';

export function AccountStateFocusHeading({ children, focusKey, maxFontSizeMultiplier, style }: PropsWithChildren<{
  focusKey: string;
  maxFontSizeMultiplier?: number;
  style?: StyleProp<TextStyle>;
}>) {
  const headingRef = useRef<RNText>(null);

  useEffect(() => {
    focusAccountStateHeading(headingRef.current);
  }, [focusKey]);

  return (
    <Text
      accessibilityRole="header"
      maxFontSizeMultiplier={maxFontSizeMultiplier}
      ref={headingRef}
      style={style}
      testID="account-state-heading"
    >
      {children}
    </Text>
  );
}
