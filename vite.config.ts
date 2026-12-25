import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { defineConfig, type Plugin } from 'vite';

/** Fonts, character maps and image decoders that pdf.js fetches only when a file needs them. */
const PDFJS = 'node_modules/pdfjs-dist';
const data = ['standard_fonts', 'wasm'];
const skip = /quickjs|LICENSE/;

/** All character maps in one file: easier to host, and only fetched for files that use one. */
const cmaps = () => JSON.stringify(Object.fromEntries(readdirSync(join(PDFJS, 'cmaps')).filter(f => f.endsWith('.bcmap'))
  .map(f => [f.replace('.bcmap', ''), readFileSync(join(PDFJS, 'cmaps', f)).toString('base64')])));

function pdfjsData(): Plugin {
  return {
    name: 'pdfjs-data',
    configureServer(server) {
      server.middlewares.use('/pdfjs', (req, res, next) => {
        if (req.url?.startsWith('/cmaps.json')) { res.end(cmaps()); return; }
        const f = join(PDFJS, decodeURIComponent((req.url ?? '').split('?')[0]));
        if (!data.some(d => f.startsWith(join(PDFJS, d))) || !existsSync(f)) return next();
        res.end(readFileSync(f));
      });
    },
    writeBundle(o) {
      for (const d of data) {
        const to = join(o.dir!, 'pdfjs', d);
        mkdirSync(to, { recursive: true });
        for (const f of readdirSync(join(PDFJS, d))) if (!skip.test(f)) cpSync(join(PDFJS, d, f), join(to, f));
      }
      writeFileSync(join(o.dir!, 'pdfjs', 'cmaps.json'), cmaps());
      // The service worker keeps the app itself available offline.
      const sw = join(o.dir!, 'sw.js');
      if (existsSync(sw)) {
        const files = readdirSync(join(o.dir!, 'assets')).filter(f => !/\.woff$/.test(f)).map(f => 'assets/' + f);
        writeFileSync(sw, readFileSync(sw, 'utf8').replace('/*FILES*/[]', JSON.stringify(['./', ...files])).replace('VERSION', String(files.join().length) + '-' + Date.now().toString(36)));
      }
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [pdfjsData()],
  worker: { format: 'es' },
  build: {
    target: 'es2022',
    assetsInlineLimit: 0,
    modulePreload: { polyfill: false },
    rollupOptions: {
      // Some hosts serve .mjs with the wrong type, which breaks workers.
      output: { assetFileNames: i => (i.names?.[0]?.endsWith('.mjs') ? 'assets/[name]-[hash].js' : 'assets/[name]-[hash][extname]') },
    },
  },
});
