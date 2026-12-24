import { createHash, randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { lstat, mkdir, open, readdir, rename, unlink } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import {
  COMPANION_SITE_IDS,
  type PairedSubtitleLine,
  type SessionSnapshotMessage,
} from '../../src/companion/protocol';
import {
  DEFAULT_QUERY_LIMIT,
  MAX_QUERY_LIMIT,
  MAX_SUBTITLE_TEXT_LENGTH,
  MAX_TITLE_LENGTH,
  matchesSubtitle,
  sanitizeUntrustedText,
} from './agent-domain';

export const MAX_EXCERPT_BYTES = 64 * 1024;
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/u;
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
const language = z.string().max(64).regex(/^[\w-]*$/u);
const privateData = /(?:https?|wss?):\/\/|\b(?:sessionToken|apiKey|token|authorization|signature)\s*[:=]/iu;

export function isExcerptId(value: unknown): value is string {
  return typeof value === 'string' && idPattern.test(value);
}

export function excerptDirectory(home = homedir()): string {
  return join(home, 'Library', 'Application Support', 'DuetSub', 'excerpts');
}

function normalized(text: string): string {
  return text.replace(/\r\n?/gu, '\n').normalize('NFC');
}

const quote = z.string().refine((value) =>
  !privateData.test(value) && value === normalized(value) &&
  !/[\u0000-\u0008\u000b-\u001f\u007f\u200e\u200f\u202a-\u202e\u2066-\u2069]/u.test(value),
);
const lineSchema = z.strictObject({
  id: z.string().max(MAX_TITLE_LENGTH).regex(/^[\w.:-]+$/u),
  startMs: z.int().nonnegative(),
  endMs: z.int().positive(),
  topText: quote,
  bottomText: quote,
  machineTranslated: z.boolean(),
}).refine((line) => line.endMs > line.startMs);
const excerptSchema = z.strictObject({
  version: z.literal(1),
  id: z.string().regex(idPattern),
  createdAtMs: z.int().nonnegative(),
  siteId: z.enum(COMPANION_SITE_IDS),
  title: quote.pipe(z.string().max(MAX_TITLE_LENGTH)),
  topLang: language,
  bottomLang: language,
  episodeDigest: digest.nullable(),
  cueFingerprint: digest,
  lines: z.array(lineSchema).min(1).max(MAX_QUERY_LIMIT),
}).refine(({ lines, cueFingerprint }) =>
  new Set(lines.map((line) => line.id)).size === lines.length &&
  lines.every((line, i) => i === 0 || line.startMs >= lines[i - 1].startMs) &&
  fingerprint(lines) === cueFingerprint,
);

export type Excerpt = Readonly<z.infer<typeof excerptSchema>>;
// A citation can only address the blocks supplied to the conversation.
// Bind each opaque reference to both the immutable local record and its cue.
export function cite(record:Excerpt) {
  return {...record,refs:record.lines.map(line=>hash(record.id+'|'+fingerprint([line])).slice(0,32))}
}
export async function readCitation(id:string,refs:readonly string[],dir?:string){
  const original=await readExcerpt(id,undefined,dir)
  if(!original||!refs.length||refs.length>MAX_QUERY_LIMIT)return null
  const available=cite(original).refs
  const ids=refs.map(ref=>available.indexOf(ref))
  if(ids.some((index,i)=>index<0||(i>0&&index<=ids[i-1])))return null
  const lines=ids.map(index=>original.lines[index])
  return cite({...original,lines,cueFingerprint:fingerprint(lines)})
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function episodeDigest(snapshot: SessionSnapshotMessage): string | null {
  return snapshot.episodeVerified === true && snapshot.episodeKey.trim()
    ? hash(snapshot.episodeKey) : null;
}

// Hash a fixed field order, independent of JSON key order and per-view display preferences.
export function fingerprint(lines: readonly PairedSubtitleLine[]): string {
  return hash(JSON.stringify(lines.map((cue) => [
    cue.id, cue.startMs, cue.endMs, normalized(cue.topText), normalized(cue.bottomText),
    cue.machineTranslated,
  ])));
}

export function selectedLines(
  lines: readonly PairedSubtitleLine[],
  ids: readonly string[],
): PairedSubtitleLine[] | null {
  if (!Array.isArray(ids) || !ids.length || ids.length > MAX_QUERY_LIMIT) return null;
  const wanted = new Set(ids);
  if (wanted.size !== ids.length) return null;
  const selected = lines.filter((cue) => wanted.has(cue.id));
  if (selected.length !== ids.length || new Set(selected.map((cue) => cue.id)).size !== ids.length) {
    return null;
  }
  return selected.map((cue) => ({
    id: cue.id,
    startMs: Math.round(cue.startMs),
    endMs: Math.round(cue.endMs),
    topText: normalized(cue.topText),
    bottomText: normalized(cue.bottomText),
    machineTranslated: cue.machineTranslated,
  }));
}

function hasCode(error: unknown, code: string): boolean {
  return error instanceof Error && 'code' in error && error.code === code;
}

async function privateDirectory(dir: string): Promise<boolean> {
  try {
    const stat = await lstat(dir);
    if (!stat.isDirectory() || (stat.mode & 0o077) || stat.uid !== process.getuid?.()) {
      throw new Error('A private excerpt directory is required.');
    }
    return true;
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return false;
    throw error;
  }
}

async function publish(record: Excerpt, dir: string): Promise<Excerpt> {
  const bytes = JSON.stringify(record);
  if (Buffer.byteLength(bytes) > MAX_EXCERPT_BYTES) {
    throw new Error('Excerpt exceeds 64 KiB. Select fewer lines.');
  }
  if (!excerptSchema.safeParse(record).success) {
    throw new Error('Excerpt contains invalid or private data.');
  }

  const temporary = join(dir, `.${randomUUID()}.tmp`);
  try {
    await mkdir(dir, { recursive: true, mode: 0o700 });
    await privateDirectory(dir);
    const file = await open(temporary, 'wx', 0o600);
    try {
      try {
        await file.writeFile(bytes);
      } finally {
        await file.close();
      }
      await rename(temporary, join(dir, `${record.id}.json`));
    } catch (error) {
      await unlink(temporary).catch(() => {});
      throw error;
    }
  } catch {
    throw new Error('Could not save the excerpt in local storage.');
  }
  return record;
}

export async function saveExcerpt(snapshot: SessionSnapshotMessage,lineIds: readonly string[],dir=excerptDirectory()):Promise<Excerpt>{
  return publish(previewExcerpt(snapshot,lineIds),dir)
}
export function previewExcerpt(
  snapshot: SessionSnapshotMessage,
  lineIds: readonly string[],
 ): Excerpt {
  const lines = selectedLines(snapshot.lines, lineIds);
  if (!lines || lines.length === snapshot.lines.length) {
    throw new Error('Select 1–50 distinct, current lines and less than a whole episode.');
  }
  const label = normalized(snapshot.title);
  const title = privateData.test(label) || (snapshot.episodeKey && label.includes(snapshot.episodeKey))
    ? snapshot.siteId : sanitizeUntrustedText(label, MAX_TITLE_LENGTH);
  const parsed=excerptSchema.safeParse({
    version: 1, id: randomUUID(), createdAtMs: Date.now(),
    siteId: snapshot.siteId, title, topLang: snapshot.topLang, bottomLang: snapshot.bottomLang,
    episodeDigest: episodeDigest(snapshot), cueFingerprint: fingerprint(lines), lines,
  });
  if(!parsed.success)throw Error("Excerpt contains invalid or private data.")
  const record=parsed.data
  if(Buffer.byteLength(JSON.stringify(record))>MAX_EXCERPT_BYTES)throw Error("Excerpt exceeds 64 KiB.")
  return record
}

async function readRecord(dir: string, id: string): Promise<Excerpt | null> {
  const path = join(dir, `${id}.json`);
  try {
    const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const stat = await file.stat();
      if (!stat.isFile() || stat.nlink !== 1 || stat.uid !== process.getuid?.() ||
          (stat.mode & 0o077) || stat.size > MAX_EXCERPT_BYTES) return null;
      const buffer = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await file.read(buffer);
      if (bytesRead !== stat.size) return null;
      const text = new TextDecoder('utf-8', { fatal: true }).decode(buffer.subarray(0, bytesRead));
      const parsed = excerptSchema.safeParse(JSON.parse(text));
      return parsed.success && parsed.data.id === id ? parsed.data : null;
    } finally {
      await file.close();
    }
  } catch (error) {
    if (error instanceof SyntaxError || hasCode(error, 'ERR_ENCODING_INVALID_ENCODED_DATA') ||
        hasCode(error, 'ENOENT') || hasCode(error, 'ELOOP')) return null;
    throw error;
  }
}

export async function readExcerpt(
  id: string,
  lineIds?: readonly string[],
  dir = excerptDirectory(),
): Promise<Excerpt | null> {
  if (!isExcerptId(id) || !await privateDirectory(dir)) return null;
  const record = await readRecord(dir, id);
  if (!record || lineIds === undefined) return record;
  const lines = selectedLines(record.lines, lineIds);
  return lines ? { ...record, lines, cueFingerprint: fingerprint(lines) } : null;
}

// A citation after a composer edit needs its own opaque ID. Never mutate the original.
export async function saveExcerptSubset(
  id: string,
  lineIds: readonly string[],
  dir = excerptDirectory(),
): Promise<Excerpt> {
  const subset = await readExcerpt(id, lineIds, dir);
  if (!subset || !lineIds) throw new Error('The selected lines are no longer available.');
  return publish({ ...subset, id: randomUUID(), createdAtMs: Date.now() }, dir);
}

export async function deleteExcerpt(id: string, dir = excerptDirectory()): Promise<boolean> {
  if (!isExcerptId(id) || !await privateDirectory(dir)) return false;
  try {
    await unlink(join(dir, `${id}.json`));
    return true;
  } catch (error) {
    if (hasCode(error, 'ENOENT')) return false;
    throw error;
  }
}

async function listIds(dir: string): Promise<string[]> {
  if (!await privateDirectory(dir)) return [];
  return (await readdir(dir, { withFileTypes: true }))
    .filter((entry) => entry.isFile() && entry.name.endsWith('.json'))
    .map((entry) => entry.name.slice(0, -5)).filter(isExcerptId);
}

export async function clearExcerpts(confirmed: boolean, dir = excerptDirectory()): Promise<number> {
  if (confirmed !== true) throw new Error('Confirm clearing the local excerpt library.');
  let count = 0;
  for (const id of await listIds(dir)) {
    if (await deleteExcerpt(id, dir)) count++;
  }
  return count;
}

const pageSchema = {
  offset: z.int().nonnegative().optional(),
  limit: z.int().min(1).max(MAX_QUERY_LIMIT).optional(),
};
const savedQuerySchema = z.discriminatedUnion('mode', [
  z.strictObject({
    mode: z.literal('saved-search'),
    text: z.string().max(MAX_SUBTITLE_TEXT_LENGTH).optional(),
    ...pageSchema,
  }),
  z.strictObject({
    mode: z.literal('saved-get'),
    id: z.string().regex(idPattern),
    ...pageSchema,
  }),
]);

export type SavedQuery = z.infer<typeof savedQuerySchema>;

function summary({ id, createdAtMs, siteId, title, topLang, bottomLang, lines }: Excerpt) {
  return { id, createdAtMs, siteId, title, topLang, bottomLang, lineCount: lines.length };
}

export type SavedSearchItem = ReturnType<typeof summary> & { preview: PairedSubtitleLine };
export type SavedQueryData = {
  offset: number;
  limit: number;
  matchedCount: number;
  truncated: boolean;
  untrustedExternalData: true;
} & (
  | { mode: 'saved-search'; items: SavedSearchItem[] }
  | ({ mode: 'saved-get'; items: PairedSubtitleLine[] } & ReturnType<typeof summary>)
);

export type SavedQueryResult =
  | { ok: true; code: 'OK'; data: SavedQueryData; error: null }
  | { ok: false; code: 'NOT_FOUND' | 'INVALID_ARGS' | 'COMMAND_FAILED'; data: null; error: string };

function page(data: SavedQueryData): SavedQueryResult {
  const result = { ok: true, code: 'OK', data, error: null } as const;
  // Fit the actual UTF-8 envelope. Drop only entire items, with the next offset discoverable.
  data.truncated = data.offset + data.items.length < data.matchedCount;
  while (Buffer.byteLength(JSON.stringify(result)) > MAX_EXCERPT_BYTES) {
    if (data.items.length <= 1) {
      return { ok: false, code: 'COMMAND_FAILED', data: null, error: 'Cue exceeds the response limit.' };
    }
    data.items.pop();
    data.truncated = true;
  }
  return result;
}

async function search(dir: string, needle: string, signal?: AbortSignal): Promise<SavedSearchItem[]> {
  const ids = await listIds(dir);
  const matches: SavedSearchItem[] = [];
  // Limit simultaneous open files and keep only small previews between batches.
  const batchSize = 16;
  for (let start = 0; start < ids.length; start += batchSize) {
    signal?.throwIfAborted();
    await Promise.all(ids.slice(start, start + batchSize).map(async (id) => {
      const record = await readRecord(dir, id);
      if (!record) return;
      const line = record.lines.find((cue) => !needle || matchesSubtitle({
        topText: sanitizeUntrustedText(cue.topText, MAX_EXCERPT_BYTES),
        bottomText: sanitizeUntrustedText(cue.bottomText, MAX_EXCERPT_BYTES),
      }, needle));
      if (!line) return;
      matches.push({
        ...summary(record),
        preview: {
          ...line,
          topText: sanitizeUntrustedText(line.topText, 160),
          bottomText: sanitizeUntrustedText(line.bottomText, 160),
        },
      });
    }));
  }
  signal?.throwIfAborted();
  return matches.sort((a, b) => b.createdAtMs - a.createdAtMs || a.id.localeCompare(b.id));
}

export async function querySaved(
  query: SavedQuery,
  dir = excerptDirectory(),
  signal?: AbortSignal,
): Promise<SavedQueryResult> {
  const parsed = savedQuerySchema.safeParse(query);
  const invalid = { ok: false, code: 'INVALID_ARGS', data: null, error: 'Invalid saved query.' } as const;
  if (!parsed.success) return invalid;
  const { offset = 0, limit = DEFAULT_QUERY_LIMIT, mode } = parsed.data;
  const base = { offset, limit, untrustedExternalData: true, truncated: false } as const;
  try {
    signal?.throwIfAborted();
    if (mode === 'saved-get') {
      const record = await readExcerpt(parsed.data.id, undefined, dir);
      if (!record) {
        return { ok: false, code: 'NOT_FOUND', data: null, error: 'Saved excerpt not found.' };
      }
      return page({
        ...base, ...summary(record), mode,
        matchedCount: record.lines.length, items: record.lines.slice(offset, offset + limit),
      });
    }
    const needle = sanitizeUntrustedText(normalized(parsed.data.text ?? ''), MAX_SUBTITLE_TEXT_LENGTH)
      .toLowerCase();
    if (parsed.data.text !== undefined && !needle) return invalid;
    const matches = await search(dir, needle, signal);
    return page({ ...base, mode, matchedCount: matches.length, items: matches.slice(offset, offset + limit) });
  } catch {
    return {
      ok: false, code: 'COMMAND_FAILED', data: null,
      error: signal?.aborted ? 'Saved query cancelled.' : 'Local excerpt library unavailable.',
    };
  }
}
