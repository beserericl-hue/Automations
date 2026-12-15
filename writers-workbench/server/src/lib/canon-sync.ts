/**
 * Bringing the outline and the story bible into line with a chapter the author has settled.
 *
 * After a human edit is imported, the manuscript is the source of truth. The engine reads a chapter
 * and proposes the edits to its outline entry, the outline cast and the story bible entries; this
 * module is the part that does not trust that proposal. `resolveProposal` checks every item against
 * what is stored now (an update must name an entry that exists, a rename must not collide with
 * another entry) and records the value being replaced; `applyToOutline` makes the outline edits.
 * The same function runs for the preview and for the apply, so what the author confirmed is what is
 * checked again before it is written.
 */

export const BIBLE_TYPES = ['character', 'place', 'object', 'concept', 'event'] as const;
type BibleType = (typeof BIBLE_TYPES)[number];

export interface ProposalInput {
  summary?: string;
  outline?: { title?: string; beat?: string; pov_character?: string; reason?: string } | null;
  characters?: { name: string; new_name?: string; description?: string; reason?: string }[];
  bible?: { action?: string; entry_type?: string; name: string; new_name?: string; description?: string; reason?: string }[];
}

export interface Change {
  from: string;
  to: string;
}

export interface ResolvedProposal {
  summary: string;
  outline: { title?: Change; beat?: Change; pov_character?: Change; reason: string } | null;
  characters: { name: string; new_name?: string; description?: Change; reason: string }[];
  bible: {
    id?: string;
    action: 'update' | 'add';
    entry_type: BibleType;
    name: string;
    new_name?: string;
    description?: Change;
    reason: string;
  }[];
  /** Items the engine proposed that could not be checked against the stored records, and why. */
  skipped: string[];
}

export interface BibleRow {
  id: string;
  name: string;
  entry_type: string;
  description: string | null;
}

type Outline = Record<string, unknown>;
type OutlineChapter = Record<string, unknown>;
interface OutlineCharacter {
  name?: string;
  description?: string;
  [k: string]: unknown;
}

const norm = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
const clip = (s: unknown, n: number) => (typeof s === 'string' ? s.trim().slice(0, n) : '');

export function chapterEntry(outline: Outline | null, chapterNumber: number | null): OutlineChapter | null {
  const chapters = (outline?.chapters as OutlineChapter[] | undefined) ?? [];
  if (chapterNumber == null) return null;
  return chapters.find((c) => c.chapter_number === chapterNumber) ?? null;
}

/**
 * The bible entries worth showing the engine: those the chapter, its outline beat or the finding
 * mention by name. All 2,700 entries of a long book would drown the one fact that is wrong.
 */
export function bibleCandidates(rows: BibleRow[], ...haystacks: string[]): BibleRow[] {
  const hay = norm(haystacks.join(' \n '));
  return rows
    .filter((r) => r.name.trim().length >= 3 && hay.includes(norm(r.name)))
    .slice(0, 80);
}

/** The engine answers in a flat shape (`outline_beat`, `outline_characters`); the rest of this file works in the nested one. */
export function fromEngine(raw: Record<string, unknown>): ProposalInput {
  const str = (v: unknown) => (typeof v === 'string' ? v : '');
  const hasOutline = ['outline_title', 'outline_beat', 'outline_pov_character'].some((k) => str(raw[k]).trim());
  return {
    summary: str(raw.summary),
    outline: hasOutline
      ? { title: str(raw.outline_title), beat: str(raw.outline_beat), pov_character: str(raw.outline_pov_character), reason: str(raw.outline_reason) }
      : null,
    characters: (Array.isArray(raw.outline_characters) ? raw.outline_characters : []) as ProposalInput['characters'],
    bible: (Array.isArray(raw.bible) ? raw.bible : []) as ProposalInput['bible'],
  };
}

export function resolveProposal(
  input: ProposalInput,
  ctx: { outline: Outline | null; chapterNumber: number | null; bible: BibleRow[] },
): ResolvedProposal {
  const skipped: string[] = [];
  const entry = chapterEntry(ctx.outline, ctx.chapterNumber);

  let outline: ResolvedProposal['outline'] = null;
  if (input.outline && entry) {
    const o: NonNullable<ResolvedProposal['outline']> = { reason: clip(input.outline.reason, 400) };
    for (const k of ['title', 'beat', 'pov_character'] as const) {
      const to = clip(input.outline[k], k === 'beat' ? 4000 : 300);
      const from = typeof entry[k] === 'string' ? (entry[k] as string) : '';
      if (to && to !== from) o[k] = { from, to };
    }
    if (o.title || o.beat || o.pov_character) outline = o;
  } else if (input.outline && !entry) {
    skipped.push(`The outline has no entry for chapter ${ctx.chapterNumber}, so its beat was left alone.`);
  }

  const cast = ((ctx.outline?.characters as OutlineCharacter[] | undefined) ?? []).filter((c) => c && typeof c === 'object');
  const characters: ResolvedProposal['characters'] = [];
  for (const c of input.characters ?? []) {
    const existing = cast.find((x) => norm(String(x.name ?? '')) === norm(c.name ?? ''));
    if (!existing) {
      skipped.push(`Outline cast has no "${c.name}", so that change was left alone.`);
      continue;
    }
    const newName = clip(c.new_name, 120);
    const to = clip(c.description, 2000);
    const from = String(existing.description ?? '');
    const item: ResolvedProposal['characters'][number] = { name: String(existing.name), reason: clip(c.reason, 400) };
    if (newName && newName !== existing.name) {
      if (cast.some((x) => x !== existing && norm(String(x.name ?? '')) === norm(newName))) {
        skipped.push(`Outline cast already has a "${newName}"; "${existing.name}" was not renamed.`);
      } else item.new_name = newName;
    }
    if (to && to !== from) item.description = { from, to };
    if (item.new_name || item.description) characters.push(item);
  }

  const bible: ResolvedProposal['bible'] = [];
  for (const b of input.bible ?? []) {
    const type = (BIBLE_TYPES as readonly string[]).includes(String(b.entry_type)) ? (b.entry_type as BibleType) : null;
    const name = clip(b.name, 200);
    if (!type || !name) {
      skipped.push(`A story bible change for "${name || '(no name)'}" had no valid type and was left alone.`);
      continue;
    }
    const live = ctx.bible.filter((r) => r.entry_type === type);
    const existing = live.find((r) => norm(r.name) === norm(name));
    const description = clip(b.description, 3000);
    const reason = clip(b.reason, 400);
    if (existing) {
      const item: ResolvedProposal['bible'][number] = { id: existing.id, action: 'update', entry_type: type, name: existing.name, reason };
      const newName = clip(b.new_name, 200);
      if (newName && newName !== existing.name) {
        if (live.some((r) => r.id !== existing.id && norm(r.name) === norm(newName))) {
          skipped.push(`The story bible already has a ${type} called "${newName}"; "${existing.name}" was not renamed.`);
        } else item.new_name = newName;
      }
      const from = existing.description ?? '';
      if (description && description !== from) item.description = { from, to: description };
      if (item.new_name || item.description) bible.push(item);
    } else if (b.action === 'add' && description) {
      bible.push({ action: 'add', entry_type: type, name, description: { from: '', to: description }, reason });
    } else {
      skipped.push(`The story bible has no ${type} called "${name}", so that change was left alone.`);
    }
  }

  return { summary: clip(input.summary, 600), outline, characters, bible, skipped };
}

/** The outline with the resolved edits made. Throws nothing: the caller validates the result. */
export function applyToOutline(outline: Outline, chapterNumber: number | null, r: ResolvedProposal): Outline {
  const next: Outline = { ...outline };
  if (r.outline && chapterNumber != null) {
    next.chapters = ((outline.chapters as OutlineChapter[] | undefined) ?? []).map((c) => {
      if (c.chapter_number !== chapterNumber) return c;
      const out = { ...c };
      for (const k of ['title', 'beat', 'pov_character'] as const) if (r.outline?.[k]) out[k] = r.outline[k]!.to;
      return out;
    });
  }
  if (r.characters.length) {
    next.characters = ((outline.characters as OutlineCharacter[] | undefined) ?? []).map((c) => {
      const hit = r.characters.find((x) => norm(x.name) === norm(String(c.name ?? '')));
      if (!hit) return c;
      return { ...c, ...(hit.new_name ? { name: hit.new_name } : {}), ...(hit.description ? { description: hit.description.to } : {}) };
    });
  }
  return next;
}

/** What was replaced, kept on the outline so a wrong sync can be put back by hand. */
export function syncLogEntry(chapterNumber: number | null, r: ResolvedProposal, at: string) {
  return {
    at,
    chapter_number: chapterNumber,
    summary: r.summary,
    outline: r.outline,
    characters: r.characters,
    bible: r.bible.map((b) => ({ ...b })),
  };
}
