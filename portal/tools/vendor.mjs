// Rebuilds public/vendor from npm packages. Run `npm run vendor` after changing their versions.
import { build } from 'esbuild';
import { copyFileSync, mkdirSync, readdirSync } from 'node:fs';
mkdirSync('public/vendor', { recursive: true });
await build({
  stdin: {
    contents: `export { PDFDocument, rgb, pushGraphicsState, popGraphicsState, concatTransformationMatrix, LineCapStyle } from 'pdf-lib'; export { default as fontkit } from '@pdf-lib/fontkit';`,
    resolveDir: process.cwd(),
  },
  bundle: true, minify: true, format: 'esm', target: 'es2020', legalComments: 'none',
  outfile: 'public/vendor/pdf.js',
});
await build({ entryPoints: ['node_modules/qrcode-generator/dist/qrcode.mjs'], bundle: true, minify: true, format: 'esm', legalComments: 'none', outfile: 'public/vendor/qrcode.js' });

// Shows a PDF on screen. The fallbacks read scanned pages without WebAssembly, which the security policy blocks.
mkdirSync('public/vendor/pdfjs/fonts', { recursive: true });
const from = 'node_modules/pdfjs-dist/', to = 'public/vendor/pdfjs/';
copyFileSync(from + 'legacy/build/pdf.min.mjs', to + 'view.js');
copyFileSync(from + 'legacy/build/pdf.worker.min.mjs', to + 'worker.js');
for (const f of readdirSync(from + 'wasm')) if (f.endsWith('_nowasm_fallback.js')) copyFileSync(from + 'wasm/' + f, to + f);
for (const f of readdirSync(from + 'standard_fonts')) copyFileSync(from + 'standard_fonts/' + f, to + 'fonts/' + f);
copyFileSync(from + 'LICENSE', to + 'LICENSE');
