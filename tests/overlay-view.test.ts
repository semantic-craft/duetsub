import { describe, expect, it } from 'vitest';

import {
  OVERLAY_CSS,
  OVERLAY_FONT_SIZE,
  reanchorOverlayHost,
} from '../src/content/overlay-view';

describe('overlay typography', () => {
  it('keeps the frozen rem bounds independent of the host page root size', () => {
    expect(OVERLAY_FONT_SIZE).toBe('clamp(13.76px, 6.2cqh, 40px)');
  });

  it('uses position roles, bidi isolation, and language-specific CJK fallbacks', () => {
    expect(OVERLAY_CSS).toContain('unicode-bidi: plaintext');
    expect(OVERLAY_CSS).toContain(':lang(ja)');
    expect(OVERLAY_CSS).toContain(':lang(zh-Hans)');
    expect(OVERLAY_CSS).toContain(':lang(zh-Hant)');
    expect(OVERLAY_CSS).toContain(':lang(ko)');
    expect(OVERLAY_CSS).not.toContain('.english');
    expect(OVERLAY_CSS).not.toContain('.chinese');
  });

  it('declares an explicit numeric line-height and preserves stacked line spacing', () => {
    const lineRule = OVERLAY_CSS.match(/\.line\s*\{([^}]*)\}/u)?.[1];
    expect(lineRule, '.line rule must exist').toBeTruthy();
    const lineHeight = lineRule!.match(/line-height\s*:\s*([^;]+);/u)?.[1]?.trim();
    expect(lineHeight).toBeTruthy();
    expect(lineHeight).not.toBe('normal');
    expect(lineHeight).toMatch(/^\d+(?:\.\d+)?$/u);
    expect(Number(lineHeight)).toBeGreaterThan(0);

    const stackRule = OVERLAY_CSS.match(
      /\.top:not\(\[hidden\]\)\s*\+\s*\.bottom:not\(\[hidden\]\)\s*\{([^}]*)\}/u,
    )?.[1];
    expect(stackRule, 'stacked line spacing rule must exist').toBeTruthy();
    expect(stackRule).toMatch(/margin-top\s*:\s*0\.10em\s*;/u);
  });

  it('maintains WCAG AA contrast (>= 4.5:1) for .board even against a pure white video frame', () => {
    const boardRule = OVERLAY_CSS.match(/\.board\s*\{([^}]*)\}/u)?.[1];
    expect(boardRule, '.board rule must exist').toBeTruthy();

    const colorValue = boardRule!.match(/\bcolor\s*:\s*([^;]+);/u)?.[1]?.trim();
    const backgroundValue = boardRule!.match(/\bbackground\s*:\s*([^;]+);/u)?.[1]?.trim();
    expect(colorValue).toBe('#fff');
    expect(backgroundValue).toBe('rgb(0 0 0 / 70%)');

    const fg = parseHexColor(colorValue!);
    const bg = parseRgbAlphaColor(backgroundValue!);
    const whiteFrame: readonly [number, number, number] = [255, 255, 255];
    const composited: readonly [number, number, number] = [
      bg.alpha * bg.rgb[0] + (1 - bg.alpha) * whiteFrame[0],
      bg.alpha * bg.rgb[1] + (1 - bg.alpha) * whiteFrame[1],
      bg.alpha * bg.rgb[2] + (1 - bg.alpha) * whiteFrame[2],
    ];

    expect(contrastRatio(fg, composited)).toBeGreaterThanOrEqual(4.5);
  });

  it('reconnects a detached overlay to the current player', () => {
    let parent: HTMLElement | null = null;
    const host = {
      get parentElement() {
        return parent;
      },
    } as unknown as HTMLElement;
    const player = {
      append(node: HTMLElement) {
        expect(node).toBe(host);
        parent = player as unknown as HTMLElement;
      },
    } as unknown as HTMLElement;

    reanchorOverlayHost(host, player);

    expect(parent).toBe(player);
  });
});

function parseHexColor(value: string): readonly [number, number, number] {
  const hex = value.replace(/^#/u, '');
  if (hex.length === 3) {
    return [
      Number.parseInt(hex[0]! + hex[0]!, 16),
      Number.parseInt(hex[1]! + hex[1]!, 16),
      Number.parseInt(hex[2]! + hex[2]!, 16),
    ];
  }
  return [
    Number.parseInt(hex.slice(0, 2), 16),
    Number.parseInt(hex.slice(2, 4), 16),
    Number.parseInt(hex.slice(4, 6), 16),
  ];
}

function parseRgbAlphaColor(value: string): {
  readonly rgb: readonly [number, number, number];
  readonly alpha: number;
} {
  const match = value.match(
    /^rgb\(\s*(\d+)\s+(\d+)\s+(\d+)\s*\/\s*(\d+(?:\.\d+)?)%\s*\)$/u,
  );
  if (!match) {
    throw new Error(`Unsupported rgb() color: ${value}`);
  }
  return {
    rgb: [Number(match[1]), Number(match[2]), Number(match[3])],
    alpha: Number(match[4]) / 100,
  };
}

function relativeLuminance(rgb: readonly [number, number, number]): number {
  const [r, g, b] = rgb.map((channel) => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(
  foreground: readonly [number, number, number],
  background: readonly [number, number, number],
): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}
