import { File, Paths } from 'expo-file-system';

export function isOwnedNativeCaptureUri(uri: string): boolean {
  const root = Paths.cache.uri.endsWith('/') ? Paths.cache.uri : `${Paths.cache.uri}/`;
  try { return new File(uri).uri.startsWith(root); } catch { return false; }
}
