import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { expect, it, vi } from 'vitest';
import { resolveOverlayAppPath } from '../../companion-core/server/overlay-launcher';

vi.mock('node:fs', () => ({ existsSync: vi.fn(), realpathSync: vi.fn() }));

it('prefers the override, user install, system install, then both resolved development paths', () => {
  vi.mocked(realpathSync).mockReturnValue('/repo/plugin/dist');
  const candidates = [
    '/override.app',
    `${homedir()}/Applications/DuetSubOverlay.app`,
    '/Applications/DuetSubOverlay.app',
    '/repo/macos-overlay/.build/release/DuetSubOverlay.app',
    '/repo/plugin/macos-overlay/.build/release/DuetSubOverlay.app',
  ];
  const available = new Set(candidates);
  vi.mocked(existsSync).mockImplementation((file) => available.has(String(file)));
  const resolve = () => resolveOverlayAppPath('/plugin-link/dist', {
    DUETSUB_OVERLAY_APP: ' /override.app ',
  });

  for (const candidate of candidates) {
    expect(resolve()).toBe(candidate);
    available.delete(candidate);
  }
  expect(resolve()).toBeNull();
});
