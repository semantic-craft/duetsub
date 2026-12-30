import { build } from 'esbuild';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
const root = resolve(import.meta.dirname, '..');
const dist = resolve(root, 'dist');
await mkdir(dist, { recursive: true });
await build({
  entryPoints: [resolve(root, 'server/index.ts')],
  bundle: true,
  minify: true,
  platform: 'node',
  target: 'node20',
  format: 'cjs',
  external: ['bufferutil', 'utf-8-validate'],
  outfile: resolve(dist, 'server.cjs'),
});
for (const file of ['main', 'card']) {
  const { outputFiles } = await build({
    entryPoints: [resolve(root, 'ui', file + '.ts')],
    bundle: true,
    platform: 'browser',
    target: 'chrome120',
    minify: true,
    write: false,
  });
  const css = await Promise.all(
    [
      ...(file === 'main' ? ['../companion-core/ui/styles.css'] : []),
      '../companion-core/ui/library.css',
      'ui/styles.css',
    ].map((p) => readFile(resolve(root, p), 'utf8')),
  );
  const template = await readFile(resolve(root, '../companion-core/ui/template.html'), 'utf8');
  const html = template
    .replace('/*__INLINE_CSS__*/', () => css.join('\n'))
    .replace('/*__INLINE_JS__*/', () => outputFiles[0].text.replace(/<\/script/gi, '<\\/script'));
  await writeFile(resolve(dist, file === 'main' ? 'pane.html' : 'card.html'), html);
}

await import('./build-stdio.mjs');
