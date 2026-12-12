import { defineConfig } from 'vite';
import path from 'node:path';
import zlib from 'node:zlib';
import fs from 'node:fs';

// Pre-compress text assets so the Node server can hand out .gz files without compressing per request.
function gzipAssets() {
  return {
    name: 'gzip-assets',
    apply: 'build',
    closeBundle() {
      const dist = path.resolve(__dirname, 'dist');
      const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
      for (const f of walk(dist)) {
        if (!/\.(js|css|html|svg|wasm|json)$/.test(f)) continue;
        const data = fs.readFileSync(f);
        fs.writeFileSync(f + '.gz', zlib.gzipSync(data, { level: 9 }));
        fs.writeFileSync(f + '.br', zlib.brotliCompressSync(data, { params: { [zlib.constants.BROTLI_PARAM_QUALITY]: 11, [zlib.constants.BROTLI_PARAM_SIZE_HINT]: data.length } }));
      }
    },
  };
}

export default defineConfig({
  root: path.resolve(__dirname),
  publicDir: path.resolve(__dirname, 'public'),
  build: { outDir: path.resolve(__dirname, 'dist'), emptyOutDir: true, target: 'es2022', chunkSizeWarningLimit: 4000 },
  server: { port: 38318, proxy: { '/api': 'http://127.0.0.1:38308' } },
  plugins: [gzipAssets()],
});
