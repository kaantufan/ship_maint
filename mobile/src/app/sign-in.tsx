import { Redirect } from 'expo-router';
import { AppScaffold } from '@/components/AppScaffold';
import { MobileSignIn } from '@/components/MobileSignIn';
import { isDevelopmentPreviewEnabled, useMobileRuntime } from '@/runtime/context';

export default function SignInRoute() {
  const { snapshot } = useMobileRuntime();
  const isolatedAccess = snapshot.phase === 'ACCOUNT_ACTION_REQUIRED' || snapshot.phase === 'PRIVACY_STATUS_ONLY';
  if (!isolatedAccess && (isDevelopmentPreviewEnabled(__DEV__) || !['STARTING', 'SIGNED_OUT', 'AUTHENTICATING'].includes(snapshot.phase))) {
    return <Redirect href="/(tabs)" />;
  }
  return <AppScaffold titleKey="runtime.signIn.title" subtitleKey="runtime.signIn.description"><MobileSignIn /></AppScaffold>;
}
