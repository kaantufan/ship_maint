import { Tabs } from 'expo-router';
import { useTranslation } from 'react-i18next';

import { useAppTheme } from '@/design/theme';
import { directionForLocale } from '@/i18n';
import navigation from '@/navigation/routes.json';

const TAB_ROUTES = navigation.tabs;

export default function TabLayout() {
  const { t, i18n } = useTranslation();
  const { palette, tokens } = useAppTheme();
  const direction = directionForLocale(i18n.language);
  const orderedTabs = direction.isRTL ? [...TAB_ROUTES].reverse() : TAB_ROUTES;

  return (
    <Tabs
      backBehavior="history"
      screenOptions={{
        headerShown: false,
        tabBarActiveTintColor: palette.text,
        tabBarInactiveTintColor: palette.mutedText,
        tabBarItemStyle: { minHeight: tokens.size.minimumTouchTarget },
        tabBarLabelStyle: { fontSize: 12, fontWeight: '700' },
        tabBarStyle: {
          backgroundColor: palette.surface,
          borderTopColor: palette.border,
          minHeight: 68,
          paddingBottom: 8,
          paddingTop: 8,
        },
      }}
    >
      {orderedTabs.map((route) => (
        <Tabs.Screen
          key={route.id}
          name={route.route}
          options={{
            tabBarAccessibilityLabel: t(route.accessibilityLabelKey),
            title: t(route.labelKey),
          }}
        />
      ))}
    </Tabs>
  );
}
