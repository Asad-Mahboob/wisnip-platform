import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command }) => {
  const runtime = command === 'build' ? readFileSync('public/runtime/visual-runtime.js') : undefined;
  const asset = runtime && 'assets/visual-runtime-' +
    createHash('sha256').update(runtime).digest('hex').slice(0, 20) + '.js';
  return {
    define: {
      __WISNIP_VISUAL_RUNTIME_HASH__: JSON.stringify(runtime ? createHash('sha256').update(runtime).digest('base64') : ''),
      __WISNIP_VISUAL_RUNTIME_URL__: JSON.stringify(asset ? '/' + asset : '/runtime/visual-runtime.js') },
    plugins: [tailwindcss(), reactRouter(), {
      name: 'wisnip-visual-runtime-asset',
      generateBundle() {
        if (runtime && asset && this.environment.name === 'client') {
          this.emitFile({ type: 'asset', fileName: asset, source: runtime });
        }
      },
    }],
  };
});
