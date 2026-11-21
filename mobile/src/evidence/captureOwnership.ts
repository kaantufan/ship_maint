import { Directory, File, Paths } from 'expo-file-system';

export function isOwnedNativeCaptureUri(uri: string): boolean {
  const roots = [
    Paths.cache.uri,
    new Directory(Paths.document, 'NerythEvidence', 'transient').uri,
  ].map((root) => root.endsWith('/') ? root : `${root}/`);
  try {
    const canonical = new File(uri).uri;
    return roots.some((root) => canonical.startsWith(root));
  } catch {
    return false;
  }
}
