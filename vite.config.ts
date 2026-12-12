import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import fs from 'fs';
import path from 'path';
import {fileURLToPath} from 'url';
import {defineConfig} from 'vite';

const rootDir = import.meta.dirname ?? path.dirname(fileURLToPath(import.meta.url));

/**
 * The browser E2E suite runs against a dedicated bundle that swaps the Firebase
 * SDK for deterministic mocks (see `tests/browser/mocks/`). The bundle is
 * emitted into a separate directory so the production `dist/` output — which is
 * audited by `verify:secrets` and `verify:bundle-budget` — is never touched.
 */
const isE2eBuild = process.env.FAHAMNI_E2E_BUILD === 'true';
const buildOutDir = isE2eBuild ? 'dist-e2e' : 'dist';

export default defineConfig(() => {
  return {
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(rootDir, buildOutDir);
          const srcAssets = path.resolve(rootDir, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    resolve: {
      alias: [
        { find: '@', replacement: path.resolve(rootDir, '.') },
        ...(isE2eBuild
          ? [
              {
                find: /^firebase\/app$/,
                replacement: path.resolve(rootDir, 'tests/browser/mocks/firebaseAppMock.ts'),
              },
              {
                find: /^firebase\/auth$/,
                replacement: path.resolve(rootDir, 'tests/browser/mocks/firebaseAuthMock.ts'),
              },
            ]
          : []),
      ],
    },
    build: {
      outDir: buildOutDir,
      emptyOutDir: true,
      chunkSizeWarningLimit: 600,
      rollupOptions: {
        output: {
          manualChunks(id) {
            if (id.includes('node_modules/katex')) {
              return 'vendor-katex';
            }
            if (id.includes('node_modules/pdfjs-dist')) {
              return 'vendor-pdf';
            }
            if (id.includes('node_modules/pdfkit')) {
              return 'vendor-pdfkit';
            }
            if (id.includes('node_modules/firebase') || id.includes('node_modules/@firebase')) {
              return 'vendor-firebase';
            }
            if (id.includes('node_modules/react') || id.includes('node_modules/react-dom')) {
              return 'vendor-react';
            }
            if (id.includes('node_modules/lucide-react')) {
              return 'vendor-icons';
            }
            if (id.includes('node_modules/motion')) {
              return 'vendor-motion';
            }
            if (id.includes('node_modules/zod')) {
              return 'vendor-zod';
            }
            if (id.includes('src/locales/')) {
              return 'locales-i18n';
            }
          },
        },
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
