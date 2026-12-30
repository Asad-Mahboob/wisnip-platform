import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';
import { reactRouter } from '@react-router/dev/vite';
import tailwindcss from '@tailwindcss/vite';

export default defineConfig(({ command }) => {
  const runtime = command === 'build' ? readFileSync('public/runtime/visual-runtime.js') : undefined;
  const asset = runtime && 'assets/visual-runtime-' +
    createHash('sha256').update(runtime).digest('hex').slice(0, 20) + '.js';
  // The character runtime is fetched by the host (not loaded by URL inside the sandbox), so an
  // immutable content-addressed asset is all it needs.
  const characters = command === 'build' ? readFileSync('public/runtime/character-runtime.js') : undefined;
  const characterAsset = characters && 'assets/character-runtime-' +
    createHash('sha256').update(characters).digest('hex').slice(0, 20) + '.js';
  return {
    define: {
      __WISNIP_VISUAL_RUNTIME_HASH__: JSON.stringify(runtime ? createHash('sha256').update(runtime).digest('base64') : ''),
      __WISNIP_VISUAL_RUNTIME_URL__: JSON.stringify(asset ? '/' + asset : '/runtime/visual-runtime.js'),
      __WISNIP_CHARACTER_RUNTIME_URL__: JSON.stringify(characterAsset ? '/' + characterAsset : '/runtime/character-runtime.js') },
    test: {
      // The MCP server under mcp-servers/ has its own node:test suite, run with `npm run test:mcp`.
      exclude: ['**/node_modules/**', '**/dist/**', 'build/**', 'mcp-servers/**'],
    },
    // Bundled into the server build instead of loaded from node_modules at boot: Rollup keeps only
    // the icons and code the server uses, and a cold start reads one chunk instead of thousands of
    // files (lucide-react alone is ~1,600 icon modules, ~150 ms to load).
    ssr: { noExternal: ["lucide-react", "zod", "@supabase/ssr", "@supabase/supabase-js", "@supabase/auth-js", "@supabase/postgrest-js", "@supabase/realtime-js", "@supabase/storage-js", "@supabase/functions-js", "cookie"] },
    plugins: [tailwindcss(), reactRouter(), {
      name: 'wisnip-visual-runtime-asset',
      generateBundle() {
        if (runtime && asset && this.environment.name === 'client') {
          this.emitFile({ type: 'asset', fileName: asset, source: runtime });
        }
        if (characters && characterAsset && this.environment.name === 'client') {
          this.emitFile({ type: 'asset', fileName: characterAsset, source: characters });
        }
      },
    }],
  };
});
