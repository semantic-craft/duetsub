import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const dist = resolve(root, 'dist');
if (process.platform === 'darwin') {
  const output = resolve(dist, 'duetsub-stdio');
  // Keep the same executable usable when the install is moved between Macs.
  execFileSync('cc', [
    '-arch',
    'arm64',
    '-arch',
    'x86_64',
    '-Os',
    '-Wall',
    '-Wextra',
    '-Werror',
    resolve(root, 'server/stdio.c'),
    '-o',
    output,
  ]);
  execFileSync('codesign', ['--force', '--sign', '-', output], { stdio: 'pipe' });
}
