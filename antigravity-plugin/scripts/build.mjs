import { access, chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const pluginRoot = path.resolve(scriptDir, '..');
const distDir = path.join(pluginRoot, 'dist');
const serverOnly = process.argv.includes('--server-only');

const CSS_PLACEHOLDER = '/*__INLINE_CSS__*/';
const JS_PLACEHOLDER = '/*__INLINE_JS__*/';

async function assertFilesExist(paths) {
  const missing = [];
  for (const filePath of paths) {
    try {
      await access(filePath);
    } catch {
      missing.push(path.relative(pluginRoot, filePath));
    }
  }
  if (missing.length > 0) {
    throw new Error(
      `Missing required UI source file(s): ${missing.join(', ')}`,
    );
  }
}

async function buildServer() {
  const entry = path.join(pluginRoot, 'server', 'index.ts');
  const outfile = path.join(distDir, 'server.cjs');
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    external: ['bufferutil', 'utf-8-validate'],
  });
  return outfile;
}

async function buildCli() {
  const entry = path.join(pluginRoot, 'cli', 'index.ts');
  const outfile = path.join(distDir, 'cli.cjs');
  await build({
    entryPoints: [entry],
    outfile,
    bundle: true,
    minify: true,
    platform: 'node',
    format: 'cjs',
    target: 'node20',
    banner: { js: '#!/usr/bin/env node' },
    external: ['bufferutil', 'utf-8-validate'],
  });
  await chmod(outfile, 0o755);
  return outfile;
}

async function buildPaneHtml() {
  const uiDir = path.join(pluginRoot, 'ui');
  const mainEntry = path.join(uiDir, 'entry.ts');
  const stylesPath = path.resolve(pluginRoot,'../companion-core/ui/styles.css');
  const templatePath = path.resolve(pluginRoot,'../companion-core/ui/template.html');

  await assertFilesExist([mainEntry, stylesPath, templatePath]);

  const [bundleResult, css, template] = await Promise.all([
    build({
      entryPoints: [mainEntry],
      bundle: true,
      minify: true,
      platform: 'browser',
      format: 'iife',
      target: ['es2022', 'chrome120'],
      write: false,
    }),
    Promise.all([stylesPath,path.resolve(pluginRoot,'../companion-core/ui/library.css')].map(p=>readFile(p,'utf8'))).then(styles=>styles.join('\n')),
    readFile(templatePath, 'utf8'),
  ]);

  const jsOutput = bundleResult.outputFiles?.[0];
  if (!jsOutput) {
    throw new Error('esbuild produced no JavaScript output for ui/main.ts');
  }

  if (!template.includes(CSS_PLACEHOLDER)) {
    throw new Error(
      `ui/template.html is missing required placeholder ${CSS_PLACEHOLDER}`,
    );
  }
  if (!template.includes(JS_PLACEHOLDER)) {
    throw new Error(
      `ui/template.html is missing required placeholder ${JS_PLACEHOLDER}`,
    );
  }

  const safeJs = jsOutput.text.replace(/<\/script/gi, '<\\/script');
  const html = template
    .replace(CSS_PLACEHOLDER, () => css)
    .replace(JS_PLACEHOLDER, () => safeJs);

  const outfile = path.join(distDir, 'pane.html');
  await writeFile(outfile, html, 'utf8');
  return outfile;
}

async function main() {
  await mkdir(distDir, { recursive: true });
  const serverOut = await buildServer();
  process.stdout.write(`Built ${path.relative(pluginRoot, serverOut)}\n`);

  const cliOut = await buildCli();
  process.stdout.write(`Built ${path.relative(pluginRoot, cliOut)}\n`);

  if (!serverOnly) {
    const paneOut = await buildPaneHtml();
    process.stdout.write(`Built ${path.relative(pluginRoot, paneOut)}\n`);
  }
}

await main().catch((err) => {
  const message = err instanceof Error ? err.message : String(err);
  process.stderr.write(`build failed: ${message}\n`);
  process.exit(1);
});
