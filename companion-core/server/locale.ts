// Tool registration is process-wide. Per-call metadata must never change another view.
function language(value: unknown) {
  if (typeof value !== 'string') return;
  switch (value.toLowerCase().split(/[-_.]/, 1)[0]) {
    case 'ja': return 'ja';
    case 'ko': return 'ko';
    case 'zh': return 'zh';
  }
}
const system = language(Intl.DateTimeFormat().resolvedOptions().locale) ?? 'zh';

export function localize(meta?: Record<string, unknown>) {
  const locale = language(meta?.['openai/locale']) ?? language(meta?.locale) ?? system;
  return (zh: string, ja: string, ko: string) => locale === 'ja' ? ja : locale === 'ko' ? ko : zh;
}

export const label = localize();
