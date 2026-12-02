import { describe, expect, it } from 'vitest';

import { readMaxContentIdentity } from '../src/adapters/max-location';

describe('readMaxContentIdentity', () => {
  it.each(['play.hbomax.com', 'www.hbomax.com'])('accepts the single-id watch path on %s', (host) => {
    const path = '/video/watch/41c7eddd-2eea-4ed3-a299-474d693063f4';

    expect(
      readMaxContentIdentity(`https://${host}${path}?source=resume`),
    ).toBe(path);
  });

  it.each([
    'https://hbomax.com',
    'https://cdn.hbomax.com',
    'https://www.hbomax.com.example.org',
    'http://www.hbomax.com',
    'https://www.hbomax.com:444',
  ])('rejects an unapproved playback origin %s', (origin) => {
    expect(readMaxContentIdentity(`${origin}/video/watch/current-id`)).toBeUndefined();
  });

  it('rejects obsolete or ambiguous Max watch paths', () => {
    expect(
      readMaxContentIdentity(
        'https://play.hbomax.com/video/watch/first-id/second-id',
      ),
    ).toBeUndefined();
    expect(
      readMaxContentIdentity(
        'https://play.hbomax.com/video/watch/current-id/forged-suffix',
      ),
    ).toBeUndefined();
  });
});
