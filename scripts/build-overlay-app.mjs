import { execFileSync } from 'node:child_process';
import {
  chmodSync, copyFileSync, cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync,
  readFileSync, rmSync, writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { resolve } from 'node:path';
import { publishStaged } from './publish-staged.mjs';

const root = resolve(import.meta.dirname, '..');
const overlayDir = resolve(root, 'macos-overlay');
const appName = 'DuetSubOverlay';
const bundleId = 'com.duetsub.overlay';
const bundleVersion = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;

const appDir = resolve(overlayDir, '.build', 'release', `${appName}.app`);
const installOnly=process.argv.includes('--install-only');
if(!installOnly){
console.log(`Building ${appName} (release)...`);
execFileSync('swift', ['build', '-c', 'release'], {
  cwd: overlayDir,
  stdio: 'inherit',
});

const binDir = execFileSync('swift', ['build', '-c', 'release', '--show-bin-path'], {
  cwd: overlayDir,
  encoding: 'utf8',
}).trim();
const binaryPath = resolve(binDir, appName);
if (!existsSync(binaryPath)) {
  throw new Error(`Compiled binary not found at ${binaryPath}`);
}


const contentsDir = resolve(appDir, 'Contents');
const macosDir = resolve(contentsDir, 'MacOS');
const destBinary = resolve(macosDir, appName);
const infoPlistPath = resolve(contentsDir, 'Info.plist');

rmSync(appDir, { recursive: true, force: true });
mkdirSync(macosDir, { recursive: true });
copyFileSync(binaryPath, destBinary);
chmodSync(destBinary, 0o755);

const infoPlist = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>CFBundleDevelopmentRegion</key>
  <string>zh_CN</string>
  <key>CFBundleDisplayName</key>
  <string>${appName}</string>
  <key>CFBundleExecutable</key>
  <string>${appName}</string>
  <key>CFBundleIdentifier</key>
  <string>${bundleId}</string>
  <key>CFBundleInfoDictionaryVersion</key>
  <string>6.0</string>
  <key>CFBundleName</key>
  <string>${appName}</string>
  <key>CFBundlePackageType</key>
  <string>APPL</string>
  <key>CFBundleShortVersionString</key>
  <string>${bundleVersion}</string>
  <key>CFBundleVersion</key>
  <string>${bundleVersion}</string>
  <key>LSMinimumSystemVersion</key>
  <string>13.0</string>
  <key>LSUIElement</key>
  <true/>
  <key>MacOSPermDefaultService</key>
  <string>ax-target</string>
  <key>MacOSPermProbeSupported</key>
  <true/>
  <key>MacOSPermTargetBundles</key>
  <array>
    <string>com.google.Chrome</string>
    <string>com.google.antigravity</string>
    <string>com.openai.codex</string>
  </array>
  <key>NSHighResolutionCapable</key>
  <true/>
</dict>
</plist>
`;
writeFileSync(infoPlistPath, infoPlist, 'utf8');

const identity = detectSigningIdentity();
const signArgs = identity === '-'
  ? ['--force', '--sign', '-', appDir]
  : ['--force', '--sign', identity.hash, '--options', 'runtime', appDir];

console.log(
  identity === '-'
    ? `Signing ${appDir} with ad-hoc identity (-)...`
    : `Signing ${appDir} with "${identity.name}" (${identity.hash})...`,
);
execFileSync('codesign', signArgs, { stdio: 'inherit' });
verifyBundle(appDir);

console.log(`Built and verified signed app bundle: ${appDir}`);

} else {verifyBundle(appDir)}
if (installOnly || process.argv.includes('--install')) {
  const userApps = resolve(homedir(), 'Applications');
  const installDir = resolve(process.env.DUETSUB_OVERLAY_INSTALL_DIR?.trim() || userApps);
  const target = resolve(installDir, `${appName}.app`);
  mkdirSync(installDir, { recursive: true });
  assertManagedOverlayTarget(target);
  const temp = mkdtempSync(resolve(installDir, '.duetsub-'));
  try {
    const staged = resolve(temp, `${appName}.app`);
    cpSync(appDir, staged, { recursive: true });
    verifyBundle(staged);
    publishStaged(staged, target);
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
  console.log(`Installed ${target}`);
  if (installDir === userApps || installDir === '/Applications') {
    const lsregister = '/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister';
    execFileSync(lsregister, ['-f', target], { stdio: 'inherit' });
  }
}

function assertManagedOverlayTarget(target) {
  const existing = lstatSync(target, { throwIfNoEntry: false });
  if (!existing || existing.isSymbolicLink() || process.argv.includes('--force')) {
    return;
  }
  const plist = resolve(target, 'Contents/Info.plist');
  let bundleId = '';
  try {
    bundleId = execFileSync('plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-', plist], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    bundleId = '';
  }
  if (bundleId !== 'com.duetsub.overlay') {
    throw new Error(`Refusing to overwrite unmanaged target ${target}; pass --force to replace it.`);
  }
}

function verifyBundle(bundle) {
  execFileSync('codesign', ['--verify', '--strict', '--verbose=2', bundle], {
    stdio: 'inherit',
  });
}

function detectSigningIdentity() {
  const override = process.env.DUETSUB_CODESIGN_IDENTITY?.trim();
  if (override) {
    return override === '-' ? '-' : { hash: override, name: override };
  }

  let output = '';
  try {
    output = execFileSync('security', ['find-identity', '-v', '-p', 'codesigning'], {
      encoding: 'utf8',
    });
  } catch {
    return '-';
  }

  const identities = [];
  const pattern = /^\s*\d+\)\s+([0-9A-F]{40})\s+"([^"]+)"/gmu;
  for (const match of output.matchAll(pattern)) {
    identities.push({ hash: match[1], name: match[2] });
  }

  const developerId = identities.find((item) =>
    item.name.startsWith('Developer ID Application:'),
  );
  if (developerId) return developerId;

  const appleDev = identities.find((item) =>
    item.name.startsWith('Apple Development:'),
  );
  if (appleDev) return appleDev;

  return '-';
}
