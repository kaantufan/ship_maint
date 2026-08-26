import type { PropsWithChildren } from 'react';
import { useEffect, useRef } from 'react';
import {
  Text,
  type StyleProp,
  type TextStyle,
} from 'react-native';
import { focusAccountStateHeading } from '@/presentation/accountStateAccessibility';

export function AccountStateFocusHeading({ children, focusKey, maxFontSizeMultiplier, style }: PropsWithChildren<{
  focusKey: string;
  maxFontSizeMultiplier?: number;
  style?: StyleProp<TextStyle>;
}>) {
  const headingRef = useRef<Text>(null);

  useEffect(() => {
    focusAccountStateHeading(headingRef.current);
  }, [focusKey]);

  return (
    <Text
      accessibilityLiveRegion="assertive"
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
