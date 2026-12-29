/**
 * Audiobooks (migration 056): narrate a book — or one book of a series — one recording per chapter.
 *
 *   GET  /api/audiobook/options                        the voices, the styles, the price
 *   GET  /api/audiobook/project/:id?volume=1           the audiobook: settings, every recording and
 *                                                      where it stands, signed links, the cover
 *   PUT  /api/audiobook/project/:id/settings           voice, style, spoken credits
 *   POST /api/audiobook/project/:id/preview            hear the voice and style on your own opening
 *   POST /api/audiobook/project/:id/build              narrate what is missing, changed or failed
 *                                                      (engine jobs, one per recording, charged)
 *   POST /api/audiobook/project/:id/sample             cut the retail sample from the first chapter
 *   POST /api/audiobook/project/:id/cover              (re)make the square cover from the book cover
 *
 * Listening on the chapter's own page (migration 063). It is the SAME recording the audiobook uses, so
 * a chapter heard while drafting is not narrated, or paid for, a second time when the book is built:
 *
 *   GET    /api/audiobook/chapter/:contentId           the chapter's recording and its listening marks
 *   POST   /api/audiobook/chapter/:contentId/build     narrate this chapter (nothing if it is current)
 *   POST   /api/audiobook/chapter/:contentId/marks     "my attention drifted here", at a time
 *   PATCH  /api/audiobook/chapter/:contentId/marks/:m  the author's note on a mark
 *   DELETE /api/audiobook/chapter/:contentId/marks/:m  a mark made by mistake
 *
 * Every route resolves the project as the caller's own first (404 otherwise). A recording is an
 * `audiobook_chapters_v2` row the engine job fills in: the screen polls this GET, which reports a
 * recording whose job stopped answering as interrupted instead of building forever.
 */
import { Router, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { validateBody } from '../middleware/validate.js';
import { requireAuth } from '../middleware/auth.js';
import { getSupabaseAdmin } from '../services/supabase-admin.js';
import { callEngineWriteTool, callEngineWriteToolSync } from '../lib/engine-hub.js';
import { loadBookSource, type BookSource } from '../lib/book-source.js';
import { downloadCover, findCover } from '../lib/book-cover.js';
import { chargeable, creditsExempt, refuseIfInsufficient } from '../lib/credit-charge.js';
import { userSecret } from './integrations.js';
import { rateKey } from '../lib/rate-key.js';
import { getCreditCost } from '../services/credit-costs.js';
import { deductCredits } from '../services/credits.js';
import { logger } from '../lib/logger.js';
import { cleanTimeline, passageAt, roughTimeline, timeOfPassage, type TimelineEntry } from '../lib/listening.js';
import { plainText } from '../lib/plain-text.js';
import {
  BUCKET,
  CREDIT_WORDS,
  MAX_CUSTOM_STYLE,
  MAX_NARRATOR_CREDIT,
  MAX_PRONUNCIATIONS,
  SAMPLE_POSITION,
  STYLES,
  VOICES,
  DEFAULT_EXPORT_QUALITY,
  EXPORT_QUALITIES,
  exportFileName,
  exportFingerprint,
  filenameFor,
  hashItem,
  narrationUnits,
  normalizeQuality,
  styleHash,
  normalizeSettings,
  planAudiobook,
  squareCover,
  suggestNames,
  type AudioSettings,
  type PlannedItem,
} from '../lib/audiobook.js';

export const audiobookRouter = Router();
audiobookRouter.use(requireAuth);

/** A queued recording whose job never started, and a building one whose job stopped answering. */
const QUEUED_STALE_MS = 4 * 3600_000;
const BUILDING_STALE_MS = 40 * 60_000;
const SIGNED_URL_SECONDS = 3600;

const previewLimiter = rateLimit({
  windowMs: 5 * 60_000,
  max: 12,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => rateKey(req),
  validate: { xForwardedForHeader: false, keyGeneratorIpFallback: false },
  message: { success: false, error: { code: 'RATE_LIMITED', message: 'Too many previews — wait a few minutes.' } },
});

const UUID = z.string().uuid();
const VolumeQuery = z.coerce.number().int().min(1).max(12).default(1);

const SettingsBody = z.object({
  volume: z.number().int().min(1).max(12).default(1),
  provider: z.enum(['openai', 'elevenlabs']).optional(),
  voice: z.string().max(40).optional(),
  style: z.string().max(40).optional(),
  custom_style: z.string().max(MAX_CUSTOM_STYLE * 2).optional(),
  credits: z.boolean().optional(),
  narrator_credit_mode: z.enum(['auto', 'custom', 'none']).optional(),
  narrator_credit: z.string().max(MAX_NARRATOR_CREDIT * 2).optional(),
  pronunciations: z.array(z.object({ word: z.string().max(120), say: z.string().max(160) })).max(MAX_PRONUNCIATIONS * 2).optional(),
  /** Preview only: say this instead of the book's opening (one word or phrase of the guide). */
  say: z.string().max(120).optional(),
});
const BuildBody = z.object({
  volume: z.number().int().min(1).max(12).default(1),
  /** Only these recordings (by id), rebuilt even when nothing changed. Omit for "everything that needs it". */
  item_ids: z.array(z.string().uuid()).max(500).optional(),
});
const VolumeBody = z.object({ volume: z.number().int().min(1).max(12).default(1) });
const ExportBody = z.object({ volume: z.number().int().min(1).max(12).default(1), quality: z.string().max(20).optional() });

/** A signed link people paste into a player: long enough to be used from a phone later, not forever. */
const EXPORT_LINK_SECONDS = 7 * 24 * 3600;

/** The :projectId of the route (express types a param as string or string[]). */
function pid(req: Request): string {
  return String(req.params.projectId);
}

function bad(res: Response, status: number, code: string, message: string): void {
  res.status(status).json({ success: false, error: { code, message } });
}

interface BookRow {
  id: string;
  provider: string;
  voice: string;
  style: string;
  custom_style: string;
  credits: boolean;
  pronunciations: unknown;
  narrator_name: string | null;
  narrator_credit_mode: string | null;
  narrator_credit: string | null;
}

interface ItemRow {
  id: string;
  kind: PlannedItem['kind'];
  chapter_number: number;
  position: number;
  title: string;
  text_hash: string;
  voice: string;
  status: 'queued' | 'building' | 'ready' | 'failed';
  error: string | null;
  storage_path: string | null;
  size_bytes: number | null;
  duration_s: number | null;
  rms_db: number | null;
  peak_db: number | null;
  spec_ok: boolean | null;
  built_at: string | null;
  updated_at: string;
}

const ITEM_COLUMNS =
  'id, kind, chapter_number, position, title, text_hash, voice, status, error, storage_path, size_bytes, duration_s, rms_db, peak_db, spec_ok, built_at, updated_at';

async function findBook(userId: string, projectId: string, volume: number): Promise<BookRow | null> {
  const { data } = await getSupabaseAdmin()
    .from('audiobooks_v2')
    .select('id, provider, voice, style, custom_style, credits, pronunciations, narrator_name, narrator_credit_mode, narrator_credit')
    .eq('project_id', projectId)
    .eq('user_id', userId)
    .eq('volume_index', volume)
    .maybeSingle();
  return (data as BookRow | null) ?? null;
}

/** The audiobook row for this book, made with the given (or default) settings if it does not exist. */
async function ensureBook(userId: string, projectId: string, volume: number, settings?: AudioSettings): Promise<BookRow> {
  const sb = getSupabaseAdmin();
  const existing = await findBook(userId, projectId, volume);
  if (existing && !settings) return existing;
  const s = settings ?? normalizeSettings(null);
  if (existing) {
    const { error } = await sb.from('audiobooks_v2').update({ ...s, updated_at: new Date().toISOString() }).eq('id', existing.id);
    if (error) throw new Error(error.message);
    return { ...existing, ...s };
  }
  const { data, error } = await sb
    .from('audiobooks_v2')
    .insert({ user_id: userId, project_id: projectId, volume_index: volume, ...s })
    .select('id, provider, voice, style, custom_style, credits, pronunciations, narrator_name, narrator_credit_mode, narrator_credit')
    .single();
  if (error || !data) throw new Error(error?.message ?? 'audiobook not created');
  return data as BookRow;
}

function settingsOf(book: BookRow | null): AudioSettings {
  return normalizeSettings(book);
}

interface ExportRow {
  export_status: 'queued' | 'building' | 'ready' | 'failed' | null;
  export_error: string | null;
  export_path: string | null;
  export_bytes: number | null;
  export_duration_s: number | null;
  export_chapters: number | null;
  export_quality: string | null;
  export_hash: string | null;
  export_updated_at: string | null;
}

const EXPORT_COLUMNS =
  'export_status, export_error, export_path, export_bytes, export_duration_s, export_chapters, export_quality, export_hash, export_updated_at';

async function findExport(bookId: string): Promise<ExportRow | null> {
  const { data } = await getSupabaseAdmin().from('audiobooks_v2').select(EXPORT_COLUMNS).eq('id', bookId).maybeSingle();
  return (data as ExportRow | null) ?? null;
}

/** The row as the screen should read it: a job that stopped answering is interrupted, not "building". */
function effectiveStatus(row: ItemRow, now = Date.now()): { status: ItemRow['status']; error: string | null } {
  const age = now - new Date(row.updated_at).getTime();
  if (row.status === 'building' && age > BUILDING_STALE_MS) {
    return { status: 'failed', error: 'The build stopped before it finished — build it again.' };
  }
  if (row.status === 'queued' && age > QUEUED_STALE_MS) {
    return { status: 'failed', error: 'The build never started — build it again.' };
  }
  return { status: row.status, error: row.error };
}

async function ownedSource(req: Request, res: Response, projectId: string) {
  if (!UUID.safeParse(projectId).success) {
    bad(res, 404, 'NOT_FOUND', 'Project not found');
    return null;
  }
  let source;
  try {
    source = await loadBookSource(projectId, req.userId!, { withArt: false });
  } catch (err) {
    logger.error({ err, projectId }, 'audiobook: book unreadable');
    bad(res, 500, 'BOOK_UNREADABLE', 'Could not read the book.');
    return null;
  }
  if (!source) {
    bad(res, 404, 'NOT_FOUND', 'Project not found');
    return null;
  }
  return source;
}

async function signedUrls(paths: string[]): Promise<Map<string, string>> {
  const out = new Map<string, string>();
  if (!paths.length) return out;
  const { data } = await getSupabaseAdmin().storage.from(BUCKET).createSignedUrls(paths, SIGNED_URL_SECONDS);
  for (const r of data ?? []) if (r.signedUrl && r.path) out.set(r.path, r.signedUrl);
  return out;
}

/** The project's outline (where the chosen cover is recorded). */
async function outlineOf(userId: string, projectId: string): Promise<Record<string, unknown> | null> {
  const { data } = await getSupabaseAdmin().from('writing_projects_v2').select('outline').eq('id', projectId).eq('user_id', userId).maybeSingle();
  return (data?.outline as Record<string, unknown> | null) ?? null;
}

function coverPath(userId: string, bookId: string): string {
  return `${userId}/${bookId}/cover.jpg`;
}

// ---------------------------------------------------------------------------- reads

audiobookRouter.get('/options', async (_req: Request, res: Response) => {
  res.json({
    success: true,
    data: {
      voices: VOICES,
      styles: STYLES,
      max_custom_style: MAX_CUSTOM_STYLE,
      max_narrator_credit: MAX_NARRATOR_CREDIT,
      credits_per_unit: await getCreditCost('audiobook_narration'),
      unit_words: CREDIT_WORDS,
    },
  });
});

interface ElevenVoice {
  id: string;
  name: string;
  category: string;
  /** "Your voice" for a clone the author made; the library's own voices are "ElevenLabs". */
  yours: boolean;
  labels: Record<string, string>;
}

type VoiceLookup =
  | { ok: true; voices: ElevenVoice[] }
  | { ok: false; connected: boolean; rejected?: boolean; status: number; code: string; message: string };

/** The voices in the caller's own ElevenLabs account (their clones first). Needs their saved key. */
async function fetchElevenVoices(userId: string): Promise<VoiceLookup> {
  let key: string | null = null;
  try {
    key = await userSecret(userId, 'elevenlabs');
  } catch (err) {
    logger.error({ err: (err as Error).message }, 'audiobook: elevenlabs key unreadable');
    return { ok: false, connected: false, status: 500, code: 'KEY_UNREADABLE', message: 'Could not read your saved ElevenLabs key — reconnect it.' };
  }
  if (!key) return { ok: false, connected: false, status: 200, code: 'NOT_CONNECTED', message: 'ElevenLabs is not connected.' };
  const voices: ElevenVoice[] = [];
  let token = '';
  for (let page = 0; page < 5; page += 1) {
    let r: globalThis.Response;
    try {
      r = await fetch(`${(process.env.ELEVENLABS_BASE_URL || 'https://api.elevenlabs.io').replace(/\/+$/, '')}/v2/voices?page_size=100${token ? `&next_page_token=${encodeURIComponent(token)}` : ''}`, {
        headers: { 'xi-api-key': key },
        signal: AbortSignal.timeout(15_000),
      });
    } catch {
      return { ok: false, connected: true, status: 502, code: 'ELEVENLABS_UNREACHABLE', message: 'ElevenLabs could not be reached.' };
    }
    if (r.status === 401 || r.status === 403) {
      return { ok: false, connected: false, rejected: true, status: 200, code: 'REJECTED', message: 'ElevenLabs rejected the saved key.' };
    }
    if (!r.ok) return { ok: false, connected: true, status: 502, code: 'ELEVENLABS_ERROR', message: `ElevenLabs answered ${r.status}.` };
    const body = (await r.json()) as { voices?: Record<string, unknown>[]; has_more?: boolean; next_page_token?: string };
    for (const v of body.voices ?? []) {
      const category = String(v.category ?? '');
      voices.push({
        id: String(v.voice_id ?? ''),
        name: String(v.name ?? ''),
        category,
        yours: ['cloned', 'professional', 'generated'].includes(category),
        labels: Object.fromEntries(Object.entries((v.labels as Record<string, unknown>) ?? {}).map(([k, x]) => [k, String(x)])),
      });
    }
    if (!body.has_more || !body.next_page_token) break;
    token = body.next_page_token;
  }
  voices.sort((a, b) => Number(b.yours) - Number(a.yours) || a.name.localeCompare(b.name));
  return { ok: true, voices: voices.filter((v) => v.id) };
}

audiobookRouter.get('/elevenlabs/voices', async (req: Request, res: Response) => {
  const found = await fetchElevenVoices(req.userId!);
  if (found.ok) return res.json({ success: true, data: { connected: true, voices: found.voices } });
  if (found.status === 200) return res.json({ success: true, data: { connected: false, ...(found.rejected ? { rejected: true } : {}), voices: [] } });
  return bad(res, found.status, found.code, found.message);
});

/**
 * The spoken credit names the narrator for what it is. When the author reads in their OWN ElevenLabs voice
 * (a clone they made) the name comes from that voice in their account, so the opening says
 * "Narrated by <their name>", never "an A.I. voice". Any other voice (the built-in ones, an ElevenLabs
 * library voice) keeps the A.I. wording. If ElevenLabs cannot be asked and the voice is unchanged, the
 * name already saved stands.
 */
async function withNarrator(userId: string, s: AudioSettings, saved?: AudioSettings): Promise<AudioSettings> {
  if (s.provider !== 'elevenlabs') return { ...s, narrator_name: '' };
  const found = await fetchElevenVoices(userId);
  if (found.ok) {
    const mine = found.voices.find((v) => v.id === s.voice && v.yours);
    return { ...s, narrator_name: mine ? mine.name.trim().slice(0, 80) : '' };
  }
  const same = saved && saved.provider === 'elevenlabs' && saved.voice === s.voice;
  return { ...s, narrator_name: same ? saved.narrator_name : '' };
}

/** A stored book whose own-voice narrator name has not been looked up yet (made before 060): look it up and keep it. */
async function resolvedBook(userId: string, book: BookRow | null): Promise<BookRow | null> {
  if (!book || book.provider !== 'elevenlabs' || (book.narrator_name ?? '').trim()) return book;
  const s = await withNarrator(userId, settingsOf(book), settingsOf(book));
  if (!s.narrator_name) return book;
  await getSupabaseAdmin().from('audiobooks_v2').update({ narrator_name: s.narrator_name }).eq('id', book.id);
  return { ...book, narrator_name: s.narrator_name };
}

audiobookRouter.get('/project/:projectId', async (req: Request, res: Response) => {
  const volume = VolumeQuery.safeParse(req.query.volume);
  if (!volume.success) return bad(res, 400, 'VALIDATION', 'volume must be 1-12');
  const source = await ownedSource(req, res, pid(req));
  if (!source) return;

  const book = await resolvedBook(req.userId!, await findBook(req.userId!, pid(req), volume.data));
  const settings = settingsOf(book);
  const plan = planAudiobook(source, volume.data, settings);
  const ownAccount = settings.provider === 'elevenlabs';
  // Through the author's own ElevenLabs account the characters are billed by ElevenLabs, not us.
  const unitCost = ownAccount ? 0 : await getCreditCost('audiobook_narration');

  const rows: ItemRow[] = [];
  if (book) {
    const { data, error } = await getSupabaseAdmin().from('audiobook_chapters_v2').select(ITEM_COLUMNS).eq('audiobook_id', book.id);
    if (error) return bad(res, 500, 'DB_ERROR', error.message);
    rows.push(...((data ?? []) as unknown as ItemRow[]));
  }
  const rowOf = (kind: string, n: number) => rows.find((r) => r.kind === kind && Number(r.chapter_number) === n);

  const planned = plan?.items ?? [];
  const sampleRow = rowOf('sample', 0);
  const urls = await signedUrls(rows.filter((r) => r.status === 'ready' && r.storage_path).map((r) => r.storage_path!));
  const now = Date.now();

  let ordinal = 0;
  const items = planned.map((p) => {
    const row = rowOf(p.kind, p.chapter_number);
    const filename = filenameFor(p, ordinal);
    ordinal += 1;
    const eff = row ? effectiveStatus(row, now) : null;
    const url = row?.status === 'ready' && row.storage_path ? (urls.get(row.storage_path) ?? null) : null;
    return {
      id: row?.id ?? null,
      kind: p.kind,
      chapter_number: p.chapter_number,
      position: p.position,
      title: p.title,
      words: p.words,
      status: eff?.status ?? 'none',
      error: eff?.error ?? null,
      // Ready, but the words, the voice or the direction are not what it was recorded from.
      stale: Boolean(row && row.status === 'ready' && row.text_hash !== hashItem(p, settings)),
      duration_s: row?.duration_s != null ? Number(row.duration_s) : null,
      size_bytes: row?.size_bytes != null ? Number(row.size_bytes) : null,
      rms_db: row?.rms_db != null ? Number(row.rms_db) : null,
      peak_db: row?.peak_db != null ? Number(row.peak_db) : null,
      spec_ok: row?.spec_ok ?? null,
      url,
      download_url: url ? `${url}&download=${encodeURIComponent(filename)}` : null,
      filename,
    };
  });

  const firstChapter = items.find((i) => i.kind === 'chapter');
  const sampleUrl = sampleRow?.status === 'ready' && sampleRow.storage_path ? (urls.get(sampleRow.storage_path) ?? null) : null;
  const sampleEff = sampleRow ? effectiveStatus(sampleRow, now) : null;
  const sample = {
    id: sampleRow?.id ?? null,
    status: sampleEff?.status ?? 'none',
    error: sampleEff?.error ?? null,
    duration_s: sampleRow?.duration_s != null ? Number(sampleRow.duration_s) : null,
    size_bytes: sampleRow?.size_bytes != null ? Number(sampleRow.size_bytes) : null,
    spec_ok: sampleRow?.spec_ok ?? null,
    url: sampleUrl,
    download_url: sampleUrl ? `${sampleUrl}&download=${encodeURIComponent('Retail Sample.mp3')}` : null,
    can_build: firstChapter?.status === 'ready',
  };

  const needs = (i: (typeof items)[number]) => i.status === 'none' || i.status === 'failed' || i.stale;
  const toBuild = items.filter(needs);
  const summary = {
    total: items.length,
    ready: items.filter((i) => i.status === 'ready' && !i.stale).length,
    building: items.filter((i) => i.status === 'building' || i.status === 'queued').length,
    failed: items.filter((i) => i.status === 'failed').length,
    stale: items.filter((i) => i.stale).length,
    missing: items.filter((i) => i.status === 'none').length,
    duration_s: items.reduce((n, i) => n + (i.status === 'ready' ? (i.duration_s ?? 0) : 0), 0),
    size_bytes: items.reduce((n, i) => n + (i.status === 'ready' ? (i.size_bytes ?? 0) : 0), 0),
    out_of_spec: items.filter((i) => i.status === 'ready' && i.spec_ok === false).length,
  };

  // The single-file audiobook (.m4b): what it is, whether it still matches the recordings.
  const ex = book ? await findExport(book.id) : null;
  const exQuality = normalizeQuality(ex?.export_quality);
  const planKeys = new Set(planned.map((p) => `${p.kind}:${p.chapter_number}`));
  const forExport = rows.filter((r) => planKeys.has(`${r.kind}:${r.chapter_number}`) && r.status === 'ready' && r.kind !== 'sample');
  const allReady = planned.length > 0 && items.every((i) => i.status === 'ready' && !i.stale);
  const exAge = ex?.export_updated_at ? now - new Date(ex.export_updated_at).getTime() : 0;
  const exStatus =
    ex?.export_status === 'building' && exAge > BUILDING_STALE_MS ? 'failed'
      : ex?.export_status === 'queued' && exAge > QUEUED_STALE_MS ? 'failed'
        : (ex?.export_status ?? 'none');
  const singleFile = {
    status: exStatus,
    error: exStatus === 'failed' && ex?.export_status !== 'failed' ? 'The build stopped before it finished — make the file again.' : (ex?.export_error ?? null),
    bytes: ex?.export_bytes != null ? Number(ex.export_bytes) : null,
    duration_s: ex?.export_duration_s != null ? Number(ex.export_duration_s) : null,
    chapters: ex?.export_chapters ?? null,
    quality: exQuality,
    filename: exportFileName(plan?.title ?? source.title),
    // Made from recordings that have since been re-narrated (or a different size was asked for).
    stale: Boolean(ex?.export_status === 'ready' && ex.export_hash !== exportFingerprint(forExport, exQuality)),
    can_build: allReady,
    qualities: EXPORT_QUALITIES,
    default_quality: DEFAULT_EXPORT_QUALITY,
  };

  // The book's cover (chosen or newest) and the square one already made from it.
  const cover = await findCover(getSupabaseAdmin(), pid(req), await outlineOf(req.userId!, pid(req)), volume.data).catch(() => null);
  const coverSigned = book ? (await signedUrls([coverPath(req.userId!, book.id)])).get(coverPath(req.userId!, book.id)) : undefined;

  res.json({
    success: true,
    data: {
      volume: volume.data,
      volumes: plan?.volumes ?? 1,
      title: plan?.title ?? source.title,
      author: plan?.author ?? source.author,
      buildable: Boolean(plan),
      settings,
      items,
      sample,
      summary,
      single_file: singleFile,
      cost: {
        own_account: ownAccount,
        credits_per_unit: unitCost,
        unit_words: CREDIT_WORDS,
        to_build_credits: narrationUnits(planned.filter((p) => toBuild.some((i) => i.kind === p.kind && i.chapter_number === p.chapter_number))) * unitCost,
        total_credits: narrationUnits(planned) * unitCost,
      },
      cover: { available: Boolean(cover), url: coverSigned ?? null },
    },
  });
});

// ---------------------------------------------------------------------------- writes

audiobookRouter.put('/project/:projectId/settings', validateBody(SettingsBody), async (req: Request, res: Response) => {
  const source = await ownedSource(req, res, pid(req));
  if (!source) return;
  const body = req.body as z.infer<typeof SettingsBody>;
  const current = settingsOf(await findBook(req.userId!, pid(req), body.volume));
  const next = await withNarrator(req.userId!, normalizeSettings({ ...current, ...stripUndefined(body) }), current);
  const book = await ensureBook(req.userId!, pid(req), body.volume, next);
  res.json({ success: true, data: { id: book.id, settings: next } });
});

function stripUndefined<T extends Record<string, unknown>>(o: T): Partial<T> {
  return Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as Partial<T>;
}

audiobookRouter.post('/project/:projectId/preview', previewLimiter, validateBody(SettingsBody), async (req: Request, res: Response) => {
  const source = await ownedSource(req, res, pid(req));
  if (!source) return;
  const body = req.body as z.infer<typeof SettingsBody>;
  const book = await findBook(req.userId!, pid(req), body.volume);
  const s = normalizeSettings({ ...settingsOf(book), ...stripUndefined(body) });
  const plan = planAudiobook(source, body.volume, s);
  // The author hears their own book: the opening of the first chapter.
  const first = plan?.items.find((i) => i.kind === 'chapter');
  if (!first) return bad(res, 422, 'NO_CHAPTERS', 'This book has no chapter text to read yet.');
  try {
    const out = await callEngineWriteToolSync<{ audio_b64: string; content_type: string }>('media', {
      op: 'audiobook-preview',
      user_id: req.userId!,
      voice: s.voice,
      style: s.style,
      custom_style: s.custom_style,
      text: body.say?.trim() || first.source_text.slice(0, 1200),
      pronunciations: s.pronunciations,
      provider: s.provider,
    });
    res.json({ success: true, data: { audio_b64: out.audio_b64, content_type: out.content_type ?? 'audio/mpeg' } });
  } catch (err) {
    logger.error({ err }, 'audiobook: preview failed');
    bad(res, 502, 'PREVIEW_FAILED', err instanceof Error ? err.message : 'Could not make the preview.');
  }
});

/** Queue the engine job for one recording row. Returns false when the engine could not be reached. */
async function queueItem(userId: string, row: { id: string }, tags: Record<string, string>): Promise<boolean> {
  const sb = getSupabaseAdmin();
  try {
    const job = await callEngineWriteTool('media', { op: 'audiobook-chapter', item_id: row.id, user_id: userId, tags, async: true });
    await sb.from('audiobook_chapters_v2').update({ engine_job_id: job.job_id ?? null, updated_at: new Date().toISOString() }).eq('id', row.id);
    return true;
  } catch (err) {
    logger.error({ err, item: row.id }, 'audiobook: could not queue recording');
    await sb
      .from('audiobook_chapters_v2')
      .update({ status: 'failed', error: 'The narration service could not be reached — try again.', updated_at: new Date().toISOString() })
      .eq('id', row.id);
    return false;
  }
}

function tagsFor(plan: { title: string; author: string }, p: PlannedItem, ordinal: number): Record<string, string> {
  return { album: plan.title, artist: plan.author, album_artist: plan.author, track: String(ordinal + 1), title: p.title };
}

audiobookRouter.post('/project/:projectId/build', validateBody(BuildBody), async (req: Request, res: Response) => {
  const source = await ownedSource(req, res, pid(req));
  if (!source) return;
  const body = req.body as z.infer<typeof BuildBody>;
  await startBuild(req, res, source, pid(req), body.volume, { itemIds: body.item_ids });
});

/**
 * Queue the narration of a book's recordings and charge for what was started; answers the request.
 * By default everything missing, changed or failed; `itemIds` narrows it to those rows and rebuilds
 * them even when nothing changed; `chapter` to one chapter of the manuscript, only if it needs it.
 */
async function startBuild(
  req: Request,
  res: Response,
  source: BookSource,
  projectId: string,
  volume: number,
  only: { itemIds?: string[]; chapter?: number },
): Promise<unknown> {
  const userId = req.userId!;
  const book = (await resolvedBook(userId, await ensureBook(userId, projectId, volume)))!;
  const settings = settingsOf(book);
  const plan = planAudiobook(source, volume, settings);
  if (!plan) return bad(res, 422, 'NO_CHAPTERS', 'This book has no chapter text to narrate yet.');

  const sb = getSupabaseAdmin();
  const { data: existingRows, error: readErr } = await sb.from('audiobook_chapters_v2').select(ITEM_COLUMNS).eq('audiobook_id', book.id);
  if (readErr) return bad(res, 500, 'DB_ERROR', readErr.message);
  const rows = (existingRows ?? []) as unknown as ItemRow[];
  const now = Date.now();

  const picked = only.itemIds?.length ? new Set(only.itemIds) : null;
  const todo: { item: PlannedItem; ordinal: number; hash: string }[] = [];
  let skippedBusy = 0;
  plan.items.forEach((item, ordinal) => {
    if (only.chapter !== undefined && (item.kind !== 'chapter' || item.chapter_number !== only.chapter)) return;
    const row = rows.find((r) => r.kind === item.kind && Number(r.chapter_number) === item.chapter_number);
    const hash = hashItem(item, settings);
    if (picked && (!row || !picked.has(row.id))) return;
    // Already on its way: building it twice would be paid for twice.
    const state = row ? effectiveStatus(row, now).status : null;
    if (state === 'queued' || state === 'building') {
      skippedBusy += 1;
      return;
    }
    if (!picked && row && row.status === 'ready' && row.text_hash === hash) return;
    todo.push({ item, ordinal, hash });
  });

  if (!todo.length) {
    return res.json({ success: true, data: { queued: 0, skipped_in_progress: skippedBusy, credits_charged: 0 } });
  }

  const unitCost = settings.provider === 'elevenlabs' ? 0 : await getCreditCost('audiobook_narration');
  const cost = narrationUnits(todo.map((t) => t.item)) * unitCost;
  if (refuseIfInsufficient(req, res, cost)) return;

  // Square cover first (cheap, and the screen shows it), never a reason not to narrate.
  if (only.chapter === undefined) {
    await makeCover(req, projectId, book.id, volume).catch((err) => logger.warn({ err }, 'audiobook: cover not made'));
  }

  let queued = 0;
  let queuedUnits = 0;
  for (const { item, ordinal, hash } of todo) {
    const { data: saved, error } = await sb
      .from('audiobook_chapters_v2')
      .upsert(
        {
          audiobook_id: book.id,
          kind: item.kind,
          chapter_number: item.chapter_number,
          position: item.position,
          title: item.title,
          source_text: item.source_text,
          text_hash: hash,
          voice: settings.voice,
          style_hash: styleHash(settings),
          status: 'queued',
          error: null,
          chars: 0,
          timeline: null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'audiobook_id,kind,chapter_number' },
      )
      .select('id')
      .single();
    if (error || !saved) {
      logger.error({ err: error }, 'audiobook: could not write recording row');
      continue;
    }
    if (await queueItem(userId, saved as { id: string }, tagsFor(plan, item, ordinal))) {
      queued += 1;
      queuedUnits += narrationUnits([item]);
    }
  }

  // Charged for what was actually started: a recording the engine could not take costs nothing.
  const charged = chargeable(req) && queuedUnits > 0 ? queuedUnits * unitCost : 0;
  if (charged > 0) await deductCredits(userId, charged, `audiobook.narrate:${projectId}`);
  return res.status(202).json({ success: true, data: { queued, skipped_in_progress: skippedBusy, credits_charged: charged } });
}

// ---------------------------------------------------------------------------- listening to one chapter

const MARKS = 'chapter_listen_marks_v2';
/** A long chapter runs two hours and gets paused for lunch; an hour's link would die mid-sentence. */
const LISTEN_URL_SECONDS = 12 * 3600;
const MAX_NOTE = 2000;

interface MarkRow {
  id: string;
  at_s: number;
  quote: string;
  note: string;
  dismissed_at: string | null;
  created_at: string;
}
const MARK_COLUMNS = 'id, at_s, quote, note, dismissed_at, created_at';

const MarkBody = z.object({ at_s: z.number().min(0).max(100_000), note: z.string().max(MAX_NOTE).optional() });
const NoteBody = z.object({ note: z.string().max(MAX_NOTE) });

/** The caller's chapter with its place in its book, or null after answering why not. */
async function ownedChapter(req: Request, res: Response) {
  const contentId = String(req.params.contentId);
  if (!UUID.safeParse(contentId).success) {
    bad(res, 404, 'NOT_FOUND', 'Chapter not found');
    return null;
  }
  const { data } = await getSupabaseAdmin()
    .from('published_content_v2')
    .select('id, project_id, chapter_number, content_type, content_text')
    .eq('id', contentId)
    .eq('user_id', req.userId!)
    .is('deleted_at', null)
    .maybeSingle();
  if (!data) {
    bad(res, 404, 'NOT_FOUND', 'Chapter not found');
    return null;
  }
  if (data.content_type !== 'chapter' || !data.project_id || data.chapter_number == null) {
    bad(res, 422, 'NOT_A_CHAPTER', 'Only a numbered chapter of a project can be converted to audio.');
    return null;
  }
  const projectId = String(data.project_id);
  const source = await ownedSource(req, res, projectId);
  if (!source) return null;
  const number = Number(data.chapter_number);
  // Which book of the project it is in (1 unless the project is split into a series).
  const last = Math.max(1, ...(source.volumes ?? []).map((v) => v.index));
  for (let volume = 1; volume <= last; volume += 1) {
    const item = planAudiobook(source, volume, normalizeSettings(null))?.items.find((i) => i.kind === 'chapter' && i.chapter_number === number);
    if (item) return { contentId, projectId, source, volume, number, item, text: String(data.content_text ?? '') };
  }
  bad(res, 422, 'NO_CHAPTERS', 'This chapter has no text to read yet.');
  return null;
}

/** The chapter's recording row, and when its words are heard. `rough` when that had to be estimated. */
async function chapterRecording(bookId: string | undefined, number: number) {
  if (!bookId) return null;
  const { data, error } = await getSupabaseAdmin()
    .from('audiobook_chapters_v2')
    .select(`${ITEM_COLUMNS}, timeline, source_text`)
    .eq('audiobook_id', bookId)
    .eq('kind', 'chapter')
    .eq('chapter_number', number)
    .maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) return null;
  const row = data as unknown as ItemRow & { timeline: unknown; source_text: string };
  const exact = cleanTimeline(row.timeline);
  const timeline: TimelineEntry[] = exact ?? roughTimeline(String(row.source_text ?? ''), Number(row.duration_s ?? 0)) ?? [];
  return { row, timeline, rough: !exact };
}

function markOut(m: MarkRow, timeline: TimelineEntry[], chapterWords: string) {
  return {
    id: m.id,
    // Where the passage is in the recording there is now, which may not be the one it was marked in.
    at_s: timeOfPassage(timeline, m.quote) ?? Number(m.at_s),
    quote: m.quote,
    note: m.note,
    state: m.dismissed_at ? 'kept' : chapterWords.includes(plainText(m.quote)) ? 'open' : 'rewritten',
    created_at: m.created_at,
  };
}

audiobookRouter.get('/chapter/:contentId', async (req: Request, res: Response) => {
  const ch = await ownedChapter(req, res);
  if (!ch) return;
  try {
    const sb = getSupabaseAdmin();
    const book = await findBook(req.userId!, ch.projectId, ch.volume);
    const settings = settingsOf(book);
    const rec = await chapterRecording(book?.id, ch.number);
    const eff = rec ? effectiveStatus(rec.row) : null;
    let url: string | null = null;
    if (rec && eff?.status === 'ready' && rec.row.storage_path) {
      const { data } = await sb.storage.from(BUCKET).createSignedUrl(rec.row.storage_path, LISTEN_URL_SECONDS);
      url = data?.signedUrl ?? null;
    }
    const { data: marks, error } = await sb.from(MARKS).select(MARK_COLUMNS).eq('content_id', ch.contentId).eq('user_id', req.userId!).order('at_s');
    if (error) throw new Error(error.message);
    const free = settings.provider === 'elevenlabs' || creditsExempt(req);
    const chapterWords = plainText(ch.text);
    res.json({
      success: true,
      data: {
        project_id: ch.projectId,
        status: eff?.status ?? 'none',
        error: eff?.error ?? null,
        stale: Boolean(rec && eff?.status === 'ready' && rec.row.text_hash !== hashItem(ch.item, settings)),
        rough: rec?.rough ?? false,
        url,
        built_at: rec?.row.built_at ?? null,
        duration_s: rec?.row.duration_s != null ? Number(rec.row.duration_s) : null,
        words: ch.item.words,
        voice:
          settings.provider === 'elevenlabs'
            ? settings.narrator_name || 'your ElevenLabs voice'
            : (VOICES.find((v) => v.id === settings.voice)?.label ?? settings.voice),
        credits: free ? 0 : narrationUnits([ch.item]) * (await getCreditCost('audiobook_narration')),
        marks: ((marks ?? []) as unknown as MarkRow[]).map((m) => markOut(m, rec?.timeline ?? [], chapterWords)),
      },
    });
  } catch (err) {
    logger.error({ err, contentId: ch.contentId }, 'audiobook: chapter recording unreadable');
    bad(res, 500, 'DB_ERROR', 'Could not read this chapter’s audio.');
  }
});

audiobookRouter.post('/chapter/:contentId/build', async (req: Request, res: Response) => {
  const ch = await ownedChapter(req, res);
  if (!ch) return;
  await startBuild(req, res, ch.source, ch.projectId, ch.volume, { chapter: ch.number });
});

audiobookRouter.post('/chapter/:contentId/marks', validateBody(MarkBody), async (req: Request, res: Response) => {
  const ch = await ownedChapter(req, res);
  if (!ch) return;
  const body = req.body as z.infer<typeof MarkBody>;
  try {
    const book = await findBook(req.userId!, ch.projectId, ch.volume);
    const rec = await chapterRecording(book?.id, ch.number);
    const quote = rec?.row.status === 'ready' ? passageAt(rec.timeline, body.at_s) : null;
    if (!rec || !quote) return bad(res, 422, 'NOT_RECORDED', 'Convert the chapter to audio first.');
    const { data, error } = await getSupabaseAdmin()
      .from(MARKS)
      .insert({ user_id: req.userId!, content_id: ch.contentId, at_s: Math.round(body.at_s * 100) / 100, quote, note: (body.note ?? '').trim() })
      .select(MARK_COLUMNS)
      .single();
    if (error || !data) throw new Error(error?.message ?? 'mark not saved');
    return res.status(201).json({ success: true, data: markOut(data as unknown as MarkRow, rec.timeline, plainText(ch.text)) });
  } catch (err) {
    logger.error({ err, contentId: ch.contentId }, 'audiobook: mark not saved');
    return bad(res, 500, 'MARK_NOT_SAVED', 'Could not save that mark. Try again.');
  }
});

/** One mark of the caller's, on this chapter. Answers 404 and returns false when there is none. */
async function changeMark(req: Request, res: Response, change: (q: string, content: string) => PromiseLike<{ data: unknown; error: { message: string } | null }>): Promise<boolean> {
  const [mark, content] = [String(req.params.markId), String(req.params.contentId)];
  if (!UUID.safeParse(mark).success || !UUID.safeParse(content).success) {
    bad(res, 404, 'NOT_FOUND', 'Mark not found');
    return false;
  }
  const { data, error } = await change(mark, content);
  if (error) {
    bad(res, 500, 'DB_ERROR', error.message);
    return false;
  }
  if (!Array.isArray(data) || !data.length) {
    bad(res, 404, 'NOT_FOUND', 'Mark not found');
    return false;
  }
  return true;
}

audiobookRouter.patch('/chapter/:contentId/marks/:markId', validateBody(NoteBody), async (req: Request, res: Response) => {
  const note = (req.body as z.infer<typeof NoteBody>).note.trim();
  const ok = await changeMark(req, res, (mark, content) =>
    getSupabaseAdmin().from(MARKS).update({ note, updated_at: new Date().toISOString() }).eq('id', mark).eq('content_id', content).eq('user_id', req.userId!).select('id'),
  );
  if (ok) res.json({ success: true, data: { note } });
});

audiobookRouter.delete('/chapter/:contentId/marks/:markId', async (req: Request, res: Response) => {
  const ok = await changeMark(req, res, (mark, content) =>
    getSupabaseAdmin().from(MARKS).delete().eq('id', mark).eq('content_id', content).eq('user_id', req.userId!).select('id'),
  );
  if (ok) res.json({ success: true, data: { removed: true } });
});

/** Names that appear often in the chapters and are not in the guide yet — where mispronunciations hide. */
audiobookRouter.get('/project/:projectId/names', async (req: Request, res: Response) => {
  const volume = VolumeQuery.safeParse(req.query.volume);
  if (!volume.success) return bad(res, 400, 'VALIDATION', 'volume must be 1-12');
  const source = await ownedSource(req, res, pid(req));
  if (!source) return;
  const book = await findBook(req.userId!, pid(req), volume.data);
  const s = settingsOf(book);
  const plan = planAudiobook(source, volume.data, s);
  const names = suggestNames(
    (plan?.items ?? []).filter((i) => i.kind === 'chapter').map((i) => `${i.title}.\n${i.source_text}`),
    s.pronunciations.map((p) => p.word),
  );
  res.json({ success: true, data: { names } });
});

/** Join the finished recordings into ONE .m4b (chapters, cover and title inside) for a player's link import. */
audiobookRouter.post('/project/:projectId/export', validateBody(ExportBody), async (req: Request, res: Response) => {
  const source = await ownedSource(req, res, pid(req));
  if (!source) return;
  const body = req.body as z.infer<typeof ExportBody>;
  const book = await resolvedBook(req.userId!, await findBook(req.userId!, pid(req), body.volume));
  if (!book) return bad(res, 422, 'NOT_BUILT', 'Build the audiobook first.');
  const settings = settingsOf(book);
  const plan = planAudiobook(source, body.volume, settings);
  if (!plan) return bad(res, 422, 'NO_CHAPTERS', 'This book has no chapter text to narrate yet.');
  const sb = getSupabaseAdmin();
  const { data: rowData, error } = await sb.from('audiobook_chapters_v2').select(ITEM_COLUMNS).eq('audiobook_id', book.id);
  if (error) return bad(res, 500, 'DB_ERROR', error.message);
  const rows = (rowData ?? []) as unknown as ItemRow[];
  const used: ItemRow[] = [];
  for (const item of plan.items) {
    const row = rows.find((r) => r.kind === item.kind && Number(r.chapter_number) === item.chapter_number);
    if (!row || row.status !== 'ready' || row.text_hash !== hashItem(item, settings)) {
      return bad(res, 422, 'NOT_READY', `“${item.title}” is not built (or has changed since it was recorded). Build every recording first.`);
    }
    used.push(row);
  }
  const cur = await findExport(book.id);
  if (cur && (cur.export_status === 'queued' || cur.export_status === 'building')) {
    const age = Date.now() - new Date(cur.export_updated_at ?? 0).getTime();
    if (age < (cur.export_status === 'building' ? BUILDING_STALE_MS : QUEUED_STALE_MS)) {
      return res.json({ success: true, data: { queued: false, already_running: true } });
    }
  }
  const quality = normalizeQuality(body.quality);
  const fingerprint = exportFingerprint(used, quality);
  await sb.from('audiobooks_v2').update({ export_status: 'queued', export_error: null, export_quality: quality, export_updated_at: new Date().toISOString() }).eq('id', book.id);
  try {
    await callEngineWriteTool('media', {
      op: 'audiobook-export', audiobook_id: book.id, user_id: req.userId!, fingerprint, quality,
      tags: { album: plan.title, artist: plan.author }, async: true,
    });
  } catch (err) {
    logger.error({ err }, 'audiobook: could not queue export');
    await sb.from('audiobooks_v2').update({ export_status: 'failed', export_error: 'The narration service could not be reached — try again.', export_updated_at: new Date().toISOString() }).eq('id', book.id);
    return bad(res, 502, 'ENGINE_UNREACHABLE', 'The narration service could not be reached — try again.');
  }
  res.status(202).json({ success: true, data: { queued: true, quality } });
});

/** A fresh link to the stored .m4b, valid for a week, that a player can import from. */
audiobookRouter.post('/project/:projectId/export/link', validateBody(VolumeBody), async (req: Request, res: Response) => {
  const source = await ownedSource(req, res, pid(req));
  if (!source) return;
  const { volume } = req.body as z.infer<typeof VolumeBody>;
  const book = await findBook(req.userId!, pid(req), volume);
  const ex = book ? await findExport(book.id) : null;
  if (!book || !ex || ex.export_status !== 'ready' || !ex.export_path) {
    return bad(res, 422, 'NO_EXPORT', 'Make the single-file audiobook first.');
  }
  const filename = ex.export_path.split('/').pop() ?? exportFileName(source.title);
  const { data, error } = await getSupabaseAdmin().storage.from(BUCKET).createSignedUrl(ex.export_path, EXPORT_LINK_SECONDS, { download: filename });
  if (error || !data?.signedUrl) return bad(res, 500, 'LINK_FAILED', 'Could not make the link.');
  res.json({ success: true, data: { url: data.signedUrl, filename, expires_at: new Date(Date.now() + EXPORT_LINK_SECONDS * 1000).toISOString() } });
});

audiobookRouter.post('/project/:projectId/sample', validateBody(VolumeBody), async (req: Request, res: Response) => {
  const source = await ownedSource(req, res, pid(req));
  if (!source) return;
  const { volume } = req.body as z.infer<typeof VolumeBody>;
  const book = await findBook(req.userId!, pid(req), volume);
  if (!book) return bad(res, 422, 'NOT_BUILT', 'Build the first chapter before the retail sample.');
  const plan = planAudiobook(source, volume, settingsOf(book));
  if (!plan) return bad(res, 422, 'NO_CHAPTERS', 'This book has no chapter text to narrate yet.');
  const sb = getSupabaseAdmin();
  const { data: first } = await sb
    .from('audiobook_chapters_v2')
    .select('id')
    .eq('audiobook_id', book.id)
    .eq('kind', 'chapter')
    .eq('status', 'ready')
    .order('position')
    .limit(1)
    .maybeSingle();
  if (!first) return bad(res, 422, 'NOT_BUILT', 'Build the first chapter before the retail sample.');
  const { data: saved, error } = await sb
    .from('audiobook_chapters_v2')
    .upsert(
      {
        audiobook_id: book.id,
        kind: 'sample',
        chapter_number: 0,
        position: SAMPLE_POSITION,
        title: 'Retail sample',
        source_text: '',
        text_hash: '',
        voice: book.voice,
        status: 'queued',
        error: null,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'audiobook_id,kind,chapter_number' },
    )
    .select('id')
    .single();
  if (error || !saved) return bad(res, 500, 'DB_ERROR', error?.message ?? 'Could not queue the sample.');
  const ok = await queueItem(req.userId!, saved as { id: string }, { album: plan.title, artist: plan.author, album_artist: plan.author, title: 'Retail sample' });
  if (!ok) return bad(res, 502, 'ENGINE_UNREACHABLE', 'The narration service could not be reached — try again.');
  res.status(202).json({ success: true, data: { queued: 1 } });
});

/** Make the square cover from the book's chosen cover and store it. Returns false when there is no cover. */
async function makeCover(req: Request, projectId: string, bookId: string, volume: number): Promise<boolean> {
  const sb = getSupabaseAdmin();
  const row = await findCover(sb, projectId, await outlineOf(req.userId!, projectId), volume);
  const art = await downloadCover(sb, row);
  if (!art?.length) return false;
  const jpeg = await squareCover(art);
  const { error } = await sb.storage.from(BUCKET).upload(coverPath(req.userId!, bookId), jpeg, { contentType: 'image/jpeg', upsert: true });
  if (error) throw new Error(error.message);
  return true;
}

audiobookRouter.post('/project/:projectId/cover', validateBody(VolumeBody), async (req: Request, res: Response) => {
  const source = await ownedSource(req, res, pid(req));
  if (!source) return;
  const { volume } = req.body as z.infer<typeof VolumeBody>;
  const book = await ensureBook(req.userId!, pid(req), volume);
  try {
    if (!(await makeCover(req, pid(req), book.id, volume))) {
      return bad(res, 422, 'NO_COVER_ART', 'Choose cover art for the project first — the audiobook cover is made from it.');
    }
  } catch (err) {
    logger.error({ err }, 'audiobook: cover failed');
    return bad(res, 500, 'COVER_FAILED', 'Could not make the cover.');
  }
  const url = (await signedUrls([coverPath(req.userId!, book.id)])).get(coverPath(req.userId!, book.id)) ?? null;
  res.json({ success: true, data: { url } });
});
