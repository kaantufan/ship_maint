// Local seam around vite-plugin-pwa's build-time virtual module. Keeping the
// generated import here lets the update lifecycle be unit-tested without
// teaching Vitest how to resolve Vite-only module IDs.
export { registerSW } from 'virtual:pwa-register';
