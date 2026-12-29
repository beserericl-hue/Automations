/** From a moment in the recording to the words being read, and back. */
import { describe, it, expect } from 'vitest';
import { cleanTimeline, passageAt, roughTimeline, timeOfPassage } from '../lib/listening.js';

const para = (tag: string, n: number) => Array.from({ length: n }, (_, i) => `The ${tag} sentence number ${i + 1} goes along at an even pace here.`).join(' ');
const A = `${para('first', 10)}\n\n${para('second', 10)}`;
const B = para('third', 10);
const TIMELINE = [{ s: 3, e: 103, text: A }, { s: 103.4, e: 153.4, text: B }];

describe('passageAt', () => {
  it('is the few sentences read just before the button was pressed, word for word from the chapter', () => {
    const q = passageAt(TIMELINE, 53)!;
    expect(A).toContain(q);
    // 20 sentences over 100 seconds: the press at 50 s in is at the end of the first paragraph.
    expect(q).toContain('first sentence number 9');
    expect(q).not.toContain('first sentence number 5');
    expect(q).not.toContain('second sentence number 3');
  });

  it('uses the stretch that is playing, the one just heard in a pause, and the opening before any text', () => {
    expect(passageAt(TIMELINE, 130)).toContain('third');
    expect(passageAt(TIMELINE, 103.2)).toContain('second sentence number 10');
    expect(passageAt(TIMELINE, 0)).toContain('first sentence number 1');
    expect(passageAt(TIMELINE, 9999)).toContain('third sentence number 10');
  });

  it('takes in neighbours when the sentences are too short to be found again', () => {
    const q = passageAt([{ s: 0, e: 400, text: '“No.” “Yes.” “Why?” She looked at the door for a long while. “Go.”' }], 395)!;
    expect(q.split(/\s+/).length).toBeGreaterThanOrEqual(8);
  });

  it('keeps a closing quotation mark with its sentence', () => {
    expect(passageAt([{ s: 0, e: 10, text: '“Come in out of the rain, both of you.” He stood aside.' }], 1)).toMatch(/^“Come in/);
    expect(passageAt([{ s: 0, e: 10, text: 'He said to them, “Come in out of the rain, both of you.”' }], 9)).toMatch(/you\.”$/);
  });

  it('has nothing to say about an empty timeline', () => {
    expect(passageAt([], 5)).toBeNull();
  });
});

describe('timeOfPassage', () => {
  it('finds a marked passage again, across a line break, at the time it starts', () => {
    const q = passageAt(TIMELINE, 53)!;
    const at = timeOfPassage(TIMELINE, q.replace(/\s+/g, '\n'))!;
    expect(at).toBeGreaterThan(53 - 20);
    expect(at).toBeLessThan(53);
    expect(passageAt(TIMELINE, at + 0.5)).toContain(q.split('.')[0]);
  });
  it('is null for words the recording does not have', () => {
    expect(timeOfPassage(TIMELINE, 'Nobody ever read this line aloud.')).toBeNull();
    expect(timeOfPassage(TIMELINE, ' ')).toBeNull();
  });
});

describe('timelines', () => {
  it('drops malformed entries and sorts; none is null', () => {
    expect(cleanTimeline(null)).toBeNull();
    expect(cleanTimeline([{ s: 5, e: 4, text: 'x' }, { s: 'a', e: 9, text: 'x' }])).toBeNull();
    expect(cleanTimeline([{ s: 5, e: 9, text: 'b' }, { s: 1, e: 4, text: 'a' }])!.map((t) => t.text)).toEqual(['a', 'b']);
  });
  it('an older recording is estimated from the whole chapter, without its scene breaks', () => {
    const [t] = roughTimeline('One.\n\n---\n\nTwo.', 100)!;
    expect(t).toEqual({ s: 5, e: 97, text: 'One.\n\nTwo.' });
    expect(roughTimeline('', 100)).toBeNull();
  });
});
