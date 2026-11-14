import { Redirect } from 'expo-router';
import { AppScaffold } from '@/components/AppScaffold';
import { MobileSignIn } from '@/components/MobileSignIn';
import { isDevelopmentPreviewEnabled, useMobileRuntime } from '@/runtime/context';
import { MOBILE_LOGOUT_BLOCKING_PHASES } from '@/runtime/types';

export default function SignInRoute() {
  const { snapshot } = useMobileRuntime();
  const isolatedAccess = snapshot.phase === 'ACCOUNT_ACTION_REQUIRED' || snapshot.phase === 'PRIVACY_STATUS_ONLY';
  const logoutBlocked = MOBILE_LOGOUT_BLOCKING_PHASES.some((phase) => phase === snapshot.phase);
  if (!isolatedAccess && !logoutBlocked
    && (isDevelopmentPreviewEnabled(__DEV__) || !['STARTING', 'SIGNED_OUT', 'AUTHENTICATING', 'REAUTHENTICATION_REQUIRED'].includes(snapshot.phase))) {
    return <Redirect href="/(tabs)" />;
  }
  return <AppScaffold showBrand={false} titleKey="runtime.signIn.title" subtitleKey="runtime.signIn.description"><MobileSignIn /></AppScaffold>;
}
