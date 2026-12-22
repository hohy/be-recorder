import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';

export default defineConfig(({ command }) => {
  const base = command === 'serve' ? '/' : '/be-recorder/';

  return {
    base,
    plugins: [
      react(),
      VitePWA({
        registerType: 'autoUpdate',
        includeAssets: [
          'worklets/tape-processor.js',
          'icons/icon-192.png',
          'icons/icon-512.png',
          'icons/apple-touch-icon.png',
          'icons/favicon.svg',
        ],
        manifest: {
          name: 'TP-7 Field Recorder',
          short_name: 'TP-7',
          description:
            'Teenage Engineering TP-7 inspired tactile tape recorder PWA with variable speed, spinning reel scrubbing, and A-B looping.',
          theme_color: '#cfd2d8',
          background_color: '#17181b',
          display: 'standalone',
          orientation: 'portrait',
          id: base,
          scope: base,
          start_url: base,
          categories: ['music', 'utilities', 'productivity'],
          icons: [
            {
              src: 'icons/icon-192.png',
              sizes: '192x192',
              type: 'image/png',
            },
            {
              src: 'icons/icon-512.png',
              sizes: '512x512',
              type: 'image/png',
            },
            {
              src: 'icons/icon-512.png',
              sizes: '512x512',
              type: 'image/png',
              purpose: 'maskable',
            },
          ],
        },
        workbox: {
          globPatterns: ['**/*.{js,css,html,ico,png,svg,woff2}'],
        },
      }),
    ],
    server: {
      host: true,
      port: 5173,
    },
  };
});
