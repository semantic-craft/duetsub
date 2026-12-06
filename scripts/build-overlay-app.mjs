import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const overlayDir = resolve(root, 'macos-overlay');
const appName = 'DuetSubOverlay';
const bundleId = 'com.duetsub.overlay';
const bundleVersion = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')).version;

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

const appDir = resolve(overlayDir, '.build', 'release', `${appName}.app`);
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
execFileSync('codesign', ['--verify', '--strict', '--verbose=2', appDir], {
  stdio: 'inherit',
});

console.log(`Built and verified signed app bundle: ${appDir}`);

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
