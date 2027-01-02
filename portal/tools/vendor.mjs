// Rebuilds public/vendor from npm packages. Run `npm run vendor` after changing their versions.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync } from 'node:fs';
mkdirSync('public/vendor', { recursive: true });
await build({
  stdin: {
    contents: `export { PDFDocument, rgb } from 'pdf-lib'; export { default as fontkit } from '@pdf-lib/fontkit';`,
    resolveDir: process.cwd(),
  },
  bundle: true, minify: true, format: 'esm', target: 'es2020', legalComments: 'none',
  outfile: 'public/vendor/pdf.js',
});
await build({ entryPoints: ['node_modules/qrcode-generator/dist/qrcode.mjs'], bundle: true, minify: true, format: 'esm', legalComments: 'none', outfile: 'public/vendor/qrcode.js' });
