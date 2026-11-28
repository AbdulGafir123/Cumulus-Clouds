import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {inlineWorkerPlugin} from './inline-worker-plugin.mjs';
import {packNoiseRGB} from '../src/volume-payload.js';
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const result = await build({
  entryPoints: [resolve(root, 'src/main.js')], bundle: true, minify: true,
  format: 'iife', target: 'es2022', write: false,
  outfile: resolve(root, 'standalone-bundle.js'), external: ['/fonts/*'],
  legalComments: 'inline',plugins:[inlineWorkerPlugin],
});
let js = result.outputFiles.find(f => f.path.endsWith('.js')).text;
let css = result.outputFiles.find(f => f.path.endsWith('.css')).text;
const fontURLs = [...new Set([...css.matchAll(/url\(["']?(\/fonts\/[^)"']+)["']?\)/g)].map(m => m[1]))];
for (const url of fontURLs) {
  const base64 = (await readFile(resolve(root, 'public' + url))).toString('base64');
  css = css.replaceAll(url, `data:font/ttf;base64,${base64}`);
}
const volumeSize = process.argv.includes('--full') ? 128 : process.argv.includes('--battery') ? 64 : 96;
const volumes = {
  size: volumeSize,
  shapeChannels: 2,
  noiseChannels: 3,
  noise: Buffer.from(packNoiseRGB(await readFile(resolve(root, `public/volumes/noise-${volumeSize}.bin`)))).toString('base64'),
  shape: (await readFile(resolve(root, `public/volumes/shape-${volumeSize}.bin`))).toString('base64'),
};
js = js.replaceAll('</script', '<\\/script');
let html = await readFile(resolve(root, 'index.html'), 'utf8');
const licenses = await Promise.all([
  readFile(resolve(root, 'node_modules/three/LICENSE'), 'utf8'),
  readFile(resolve(root, 'public/fonts/Manrope-OFL.txt'), 'utf8'),
  readFile(resolve(root, 'public/fonts/InstrumentSerif-OFL.txt'), 'utf8'),
]);
html = html.replace('</head>', () => `<!-- Bundled open-source component and font licenses:\n${licenses.join('\n\n')}\n-->\n<style>${css}</style>\n</head>`);
// Callback replacements are essential: bundled libraries can contain literal
// "$&" / "$`" strings which String.replace otherwise expands as HTML matches.
html = html.replace('<script type="module" src="/src/main.js"></script>',
  () => `<script>globalThis.__CUMULUS_VOLUMES__=${JSON.stringify(volumes)};</script>\n<script>${js}</script>`);
const outputArgument = process.argv.slice(2).find(arg => !arg.startsWith('--'));
const destination = outputArgument ? resolve(outputArgument) : resolve(root, 'standalone/Cumulus.html');
await mkdir(dirname(destination),{recursive:true});
await writeFile(destination, html);
console.log(`Created ${destination} (${(Buffer.byteLength(html) / 1024 / 1024).toFixed(1)} MB). No network or server required.`);
