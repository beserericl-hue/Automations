/**
 * Listening to a chapter: from a moment in the recording to the words being read, and back.
 *
 * The engine stores when each stretch of text is spoken (audiobook_chapters_v2.timeline). A stretch is
 * up to a couple of minutes long, so inside one the place is estimated from how much text has gone by,
 * with a little time allowed for the breath after a sentence and the longer one after a paragraph.
 * That is good to a few seconds, and a mark takes in the sentences just before the button was pressed
 * anyway: a person notices their mind has wandered after it has.
 */

export interface TimelineEntry {
  s: number;
  e: number;
  text: string;
}

/** How far before the button press the passage starts, and how long it may get. */
export const LOOK_BACK_S = 12;
const LOOK_AHEAD_S = 1;
const MAX_WORDS = 130;
const MIN_WORDS = 8;
/** A passage is widened to whole paragraphs unless that makes it longer than this. */
const MAX_WHOLE_WORDS = 220;
/** ...or, for one long speech that would otherwise be cut open, than a suggested rewrite can take. */
const MAX_SPEECH_WORDS = 600;

/** The pause after a sentence and after a paragraph, as a number of characters of speech. */
const SENTENCE_PAUSE = 8;
const PARAGRAPH_PAUSE = 16;

interface Sentence {
  from: number;
  to: number;
  s: number;
  e: number;
}

const wordsIn = (t: string): number => t.split(/\s+/).filter(Boolean).length;

/** A timeline from a stored row: well-formed entries only, in order. Null when there is none. */
export function cleanTimeline(raw: unknown): TimelineEntry[] | null {
  if (!Array.isArray(raw)) return null;
  const out = raw
    .map((r) => ({ s: Number(r?.s), e: Number(r?.e), text: String(r?.text ?? '') }))
    .filter((r) => Number.isFinite(r.s) && r.e > r.s && r.text.trim())
    .sort((a, b) => a.s - b.s);
  return out.length ? out : null;
}

/** For a recording made before timelines were kept: the whole chapter as one stretch. A rough guide. */
export function roughTimeline(sourceText: string, durationS: number): TimelineEntry[] | null {
  const text = sourceText
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => /\w/.test(p))
    .join('\n\n');
  // Room tone and the spoken title before the text; room tone after it.
  return text && durationS > 12 ? [{ s: 5, e: durationS - 3, text }] : null;
}

/** Each sentence of a stretch, where it sits in the text and when it is heard. */
function sentencesOf(entry: TimelineEntry): Sentence[] {
  const spans: { from: number; to: number; weight: number }[] = [];
  let paraAt = 0;
  for (const para of entry.text.split(/(\n\s*\n)/)) {
    if (para.trim()) {
      for (const m of para.matchAll(/[^.!?…]+(?:[.!?…]+["'”’)\]]*|$)|[.!?…]+["'”’)\]]*/g)) {
        const lead = m[0].length - m[0].trimStart().length;
        const body = m[0].trim();
        if (!body) continue;
        const from = paraAt + m.index + lead;
        spans.push({ from, to: from + body.length, weight: body.length + SENTENCE_PAUSE });
      }
      if (spans.length) spans[spans.length - 1].weight += PARAGRAPH_PAUSE;
    }
    paraAt += para.length;
  }
  const total = spans.reduce((n, x) => n + x.weight, 0) || 1;
  const perUnit = (entry.e - entry.s) / total;
  let at = entry.s;
  return spans.map(({ from, to, weight }) => {
    const s = at;
    at += weight * perUnit;
    return { from, to, s, e: at };
  });
}

/** The passage being read at `at` seconds, in the manuscript's own words. Null for an empty timeline. */
export function passageAt(timeline: TimelineEntry[], at: number): string | null {
  if (!timeline.length) return null;
  // The stretch playing now; in the gap after one, the one just heard; before the first, the first.
  const entry = [...timeline].reverse().find((t) => t.s <= at) ?? timeline[0];
  const sentences = sentencesOf(entry);
  if (!sentences.length) return null;
  const t = Math.min(Math.max(at, entry.s), entry.e);
  let last = sentences.length - 1;
  while (last > 0 && sentences[last].s > t + LOOK_AHEAD_S) last -= 1;
  let first = last;
  const text = () => entry.text.slice(sentences[first].from, sentences[last].to);
  while (first > 0 && sentences[first - 1].e > t - LOOK_BACK_S) {
    first -= 1;
    if (wordsIn(text()) > MAX_WORDS) {
      first += 1;
      break;
    }
  }
  // Long enough to be found again in the chapter, and only once.
  while (wordsIn(text()) < MIN_WORDS && (first > 0 || last < sentences.length - 1)) {
    if (first > 0) first -= 1;
    else last += 1;
  }
  // Whole paragraphs where they are not too long. A mark that starts halfway through a speech reads
  // oddly, and a rewrite of it opens a second quotation mark inside the first.
  const from = entry.text.lastIndexOf('\n\n', sentences[first].from);
  const to = entry.text.indexOf('\n\n', sentences[last].to);
  const whole = entry.text.slice(from < 0 ? 0 : from + 2, to < 0 ? undefined : to).trim();
  const part = text();
  const cutsSpeech = (part.match(/"/g) ?? []).length % 2 === 1 || (part.match(/“/g) ?? []).length !== (part.match(/”/g) ?? []).length;
  return wordsIn(whole) <= (cutsSpeech ? MAX_SPEECH_WORDS : MAX_WHOLE_WORDS) ? whole : part;
}

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** When a passage starts in this recording, or null when the recording does not have it. */
export function timeOfPassage(timeline: TimelineEntry[], quote: string): number | null {
  const needle = flat(quote);
  if (!needle) return null;
  for (const entry of timeline) {
    if (!flat(entry.text).includes(needle)) continue;
    const at = flat(entry.text).indexOf(needle);
    let seen = 0;
    for (const s of sentencesOf(entry)) {
      const len = flat(entry.text.slice(s.from, s.to)).length;
      if (seen + len > at) return Math.round(s.s * 100) / 100;
      seen += len + 1;
    }
  }
  return null;
}
