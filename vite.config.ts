import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig} from 'vite';

export default defineConfig(() => {
  return {
    plugins: [react(), tailwindcss(), {
      name: 'v79-approved-ffpro-visual-overrides',
      transformIndexHtml: {
        order: 'post',
        handler(html) {
          return html.replace('</head>', '<link rel="stylesheet" href="/assets/v79-flat-v1.css?v=project-contrast-20261204">\n<link rel="stylesheet" href="/brand/official/v1/native-consumers-v2.css">\n</head>');
        },
      },
    }],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modifyâfile watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
