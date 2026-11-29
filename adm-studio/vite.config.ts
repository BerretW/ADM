import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import path from 'path';
import {defineConfig, Plugin} from 'vite';

function admBinaryMimePlugin(): Plugin {
  const setBinaryMime = (req: {url?: string}, res: {setHeader: (k: string, v: string) => void}, next: () => void) => {
    const cleanPath = (req.url || '').split('?')[0].toLowerCase();
    if (cleanPath.endsWith('.adm') || cleanPath.endsWith('.adm_anim')) {
      res.setHeader('Content-Type', 'application/octet-stream');
    } else if (cleanPath.endsWith('.bvh')) {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    }
    next();
  };
  return {
    name: 'adm-binary-mime',
    configureServer(server) {
      server.middlewares.use(setBinaryMime);
    },
    configurePreviewServer(server) {
      server.middlewares.use(setBinaryMime);
    },
  };
}

export default defineConfig(() => {
  return {
    plugins: [admBinaryMimePlugin(), react(), tailwindcss()],
    resolve: {
      alias: {
        '@': path.resolve(__dirname, '.'),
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
