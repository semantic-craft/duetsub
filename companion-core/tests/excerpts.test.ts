import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, readFile, readdir, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  MAX_EXCERPT_BYTES, clearExcerpts, deleteExcerpt, isExcerptId, querySaved,
  readExcerpt, saveExcerpt, saveExcerptSubset,
} from '../server/excerpts';
import { episode, temporaryLibrary } from './excerpt-fixture';

describe('private excerpt records', () => {
  it('does not create storage on passive lookup, atomically publishes separate private files for two writers', async () => {
    const dir = await temporaryLibrary();
    const missing = randomUUID();
    expect(await readExcerpt(missing, undefined, dir)).toBeNull();
    expect(await querySaved({ mode: 'saved-search' }, dir)).toMatchObject({ data: { items: [] } });
    await expect(lstat(dir)).rejects.toMatchObject({ code: 'ENOENT' });

    const [a, b] = await Promise.all([
      saveExcerpt(episode, ['cue-2', 'cue-0'], dir),
      saveExcerpt(episode, ['cue-4'], dir),
    ]);
    expect(a.id).not.toBe(b.id);
    expect([a.id, b.id].every(isExcerptId)).toBe(true);
    expect((await lstat(dir)).mode & 0o777).toBe(0o700);
    expect((await readdir(dir)).sort()).toEqual([`${a.id}.json`, `${b.id}.json`].sort());
    for (const record of [a, b]) {
      const path = join(dir, record.id + '.json');
      expect((await lstat(path)).mode & 0o777).toBe(0o600);
      expect(await readFile(path, 'utf8')).not.toMatch(/signature|episodeKey|未选字幕|tabId|generation/);
      expect(await readExcerpt(record.id, undefined, dir)).toEqual(record);
    }
    expect(a).toMatchObject({ version: 1, topLang: 'en', bottomLang: 'zh-Hans' });
    expect(a.lines.map((cue) => cue.id)).toEqual(['cue-0', 'cue-2']);
    expect(a.lines[0].topText).toBe('Café\nby the sea');
  });

  it('fails closed on unknown or partial selections and keeps the original after composer edits', async () => {
    const dir = await temporaryLibrary();
    const ids = ['cue-0', 'cue-1', 'cue-2', 'cue-3'];
    const record = await saveExcerpt(episode, ids, dir);
    for (const subset of [[], ['cue-0', 'missing'], ['cue-1', 'cue-1']]) {
      expect(await readExcerpt(record.id, subset, dir)).toBeNull();
      await expect(saveExcerptSubset(record.id, subset, dir)).rejects.toThrow();
    }
    const subset = await saveExcerptSubset(record.id, ['cue-3', 'cue-0', 'cue-2'], dir);
    expect(subset.id).not.toBe(record.id);
    expect(subset.lines.map((line) => line.id)).toEqual(['cue-0', 'cue-2', 'cue-3']);
    expect(await readExcerpt(subset.id, ['cue-1'], dir)).toBeNull();
    expect(await readExcerpt(record.id, undefined, dir)).toEqual(record);
    expect(await deleteExcerpt(subset.id, dir)).toBe(true);
    expect(await deleteExcerpt(subset.id, dir)).toBe(false);
    expect(await readExcerpt(subset.id, undefined, dir)).toBeNull();
    await expect(clearExcerpts(false, dir)).rejects.toThrow(/Confirm/);
    expect(await readExcerpt(record.id, undefined, dir)).toEqual(record);
    await writeFile(join(dir, '.in-progress.tmp'), 'temporary');
    expect(await clearExcerpts(true, dir)).toBe(1);
    expect(await readdir(dir)).toEqual(['.in-progress.tmp']);
    expect(await readExcerpt(record.id, undefined, dir)).toBeNull();
  });

  it('rejects ambiguous, empty and entire episodes before writing, with a 50-cue ceiling', async () => {
    const dir = await temporaryLibrary();
    const ids = episode.lines.map((line) => line.id);
    for (const selection of [[], ['bad-id'], ['cue-0', 'cue-0'], ids.slice(0, 51)]) {
      await expect(saveExcerpt(episode, selection, dir)).rejects.toThrow();
    }
    const small = { ...episode, lines: episode.lines.slice(0, 2) };
    await expect(saveExcerpt(small, ids.slice(0, 2), dir)).rejects.toThrow(/whole episode/);
    await expect(saveExcerpt({ ...small, lines: [...small.lines, small.lines[0]] }, ['cue-0'], dir))
      .rejects.toThrow();
    await expect(lstat(dir)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await saveExcerpt(episode, ids.slice(0, 50), dir)).lines).toHaveLength(50);
  });

  it('measures serialized UTF-8 bytes, preserving every character at 64 KiB', async () => {
    const dir = await temporaryLibrary();
    const save = (topText: string) => saveExcerpt({
      ...episode, lines: [{ ...episode.lines[0], topText }, episode.lines[1]],
    }, ['cue-0'], dir);
    const empty = await save('');
    const available = MAX_EXCERPT_BYTES - Buffer.byteLength(JSON.stringify(empty));
    const text = '海'.repeat(Math.floor(available / 3)) + 'A'.repeat(available % 3);
    const full = await save(text);
    expect((await lstat(join(dir, full.id + '.json'))).size).toBe(MAX_EXCERPT_BYTES);
    const response = await querySaved({ mode: 'saved-get', id: full.id }, dir);
    expect(response).toMatchObject({ ok: true, data: { items: [{ topText: text }] } });
    expect(Buffer.byteLength(JSON.stringify(response))).toBeLessThanOrEqual(MAX_EXCERPT_BYTES);
    await expect(save(text + 'A')).rejects.toThrow(/64 KiB/);
    expect(await readdir(dir)).toHaveLength(2);
  });

  it('refuses insecure storage, invalid records, symlinks and traversal', async () => {
    const dir = await temporaryLibrary();
    await mkdir(dir, { mode: 0o700 });
    await chmod(dir, 0o755);
    await expect(saveExcerpt(episode, ['cue-0'], dir)).rejects.toThrow(/local storage/);
    expect(await querySaved({ mode: 'saved-search' }, dir)).toMatchObject({ code: 'COMMAND_FAILED' });
    await chmod(dir, 0o700);
    const record = await saveExcerpt(episode, ['cue-0'], dir);
    const path = join(dir, record.id + '.json');
    for (const id of ['../' + record.id, record.id + '/..', 'file:///example', record.id + '\n']) {
      expect(await readExcerpt(id, undefined, dir)).toBeNull();
      expect(await deleteExcerpt(id, dir)).toBe(false);
    }
    const link = join(dir, '..', 'link');
    await symlink(dir, link);
    await expect(saveExcerpt(episode, ['cue-2'], link)).rejects.toThrow();
    await expect(readExcerpt(record.id, undefined, link)).rejects.toThrow();
    for (const raw of [
      '{bad', ' '.repeat(MAX_EXCERPT_BYTES + 1), JSON.stringify({ ...record, version: 2 }),
      JSON.stringify({ ...record, id: randomUUID() }), JSON.stringify({ ...record, tabId: 42 }),
      JSON.stringify({ ...record, cueFingerprint: 'a'.repeat(64) }),
      JSON.stringify({ ...record, lines: [episode.lines[1]] }),
      JSON.stringify({ ...record, title: 'https://example.invalid/?token=private' }),
    ]) {
      await writeFile(path, raw);
      expect(await readExcerpt(record.id, undefined, dir)).toBeNull();
      expect(await querySaved({ mode: 'saved-search' }, dir)).toMatchObject({ data: { items: [] } });
    }
    await deleteExcerpt(record.id, dir);
    const target = join(dir, '..', 'original');
    await writeFile(target, JSON.stringify(record), { mode: 0o600 });
    await symlink(target, path);
    expect(await readExcerpt(record.id, undefined, dir)).toBeNull();
    expect(await clearExcerpts(true, dir)).toBe(0);
    expect(await readFile(target, 'utf8')).toBe(JSON.stringify(record));
  });

  it('does not persist a signed URL in a display label or a selected quote', async () => {
    const dir = await temporaryLibrary();
    const title = 'https://example.invalid/?signature=private';
    const record = await saveExcerpt({ ...episode, title }, ['cue-0'], dir);
    expect(record.title).toBe(episode.siteId);
    const lines = [{ ...episode.lines[0], topText: title }, episode.lines[1]];
    await expect(saveExcerpt({ ...episode, lines }, ['cue-0'], dir)).rejects.toThrow(/private/);
    expect(await readdir(dir)).toHaveLength(1);
  });
});
