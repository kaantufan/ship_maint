import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
const here = path.dirname(fileURLToPath(import.meta.url));
const src = path.resolve(here, '../src');
export default defineConfig({
  root: here,
  plugins: [react(), {
    name: 'native-static-image-preview',
    transform(code, id) {
      if (!id.startsWith(src)) return null;
      return code.replace(/require\(['"](\.\.\/\.\.\/assets\/[^'"]+\.png)['"]\)/g,
        (_match, asset) => `new URL(${JSON.stringify(asset)}, import.meta.url).href`);
    },
  }],
  // Example origins only: they make the sign-in links render; the preview Linking adapter never opens them.
  define: { __DEV__: 'true', 'process.env.EXPO_OS': '"web"', 'process.env.EXPO_PUBLIC_NERYTH_API_ORIGIN': '"https://app.example.test"', 'process.env.EXPO_PUBLIC_NERYTH_PRIVACY_URL': '"https://example.test/privacy"' },
  resolve: {
    extensions: ['.web.tsx', '.web.ts', '.web.jsx', '.web.js', '.tsx', '.ts', '.jsx', '.js', '.mjs', '.json'],
    alias: [
      { find: /^react-native-safe-area-context$/, replacement: path.join(here, 'safe-area.jsx') },
      { find: /^react-native$/, replacement: path.join(here, 'rn-web-shim.jsx') },
      { find: /^expo-linking$/, replacement: path.join(here, 'linking.js') },
      { find: /^@\/auth\/lastWorkspace$/, replacement: path.join(here, 'last-workspace.js') },
      { find: /^@expo\/vector-icons$/, replacement: path.join(here, 'icons.jsx') },
      { find: /^@expo\/vector-icons\/Ionicons$/, replacement: path.join(here, 'icons.jsx') },
      { find: /^@\/i18n$/, replacement: path.join(here, 'i18n.js') },
      { find: /^@\/store\/uiStore$/, replacement: path.join(here, 'store.js') },
      { find: /^@\/runtime\/context$/, replacement: path.join(here, 'runtime.js') },
      { find: /^@\/features\/work-execution$/, replacement: path.join(src, 'features/work-execution/types.ts') },
      { find: /^@\/evidence$/, replacement: path.join(src, 'evidence/types.ts') },
      { find: /^\.\/EvidenceCamera$/, replacement: path.join(here, 'native-boundaries.jsx') },
      { find: /^\.\/EvidenceSignature$/, replacement: path.join(here, 'native-boundaries.jsx') },
      { find: '@', replacement: src },
    ],
  },
  server: { host: '127.0.0.1', port: 8796, strictPort: true, fs: { allow: [path.resolve(here, '..')] } },
  build: { rollupOptions: { input: { app: path.join(here, 'index.html'), review: path.join(here, 'review.html') } }, outDir: path.join(here, 'dist'), emptyOutDir: true },
});
