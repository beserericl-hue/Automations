import { describe, it, expect } from 'vitest';
import { applyToOutline, bibleCandidates, fromEngine, resolveProposal, type BibleRow } from '../lib/canon-sync.js';

const outline = {
  characters: [{ name: 'Maka-Roan', description: 'bone-tender' }, { name: 'Soan' }],
  chapters: [{ chapter_number: 17, title: 'T', beat: 'Maka-Roan meets a trader', pov_character: 'Maka-Roan' }],
};
const bible: BibleRow[] = [
  { id: 'b1', name: 'Maka-Roan', entry_type: 'character', description: 'bone-tender' },
  { id: 'b2', name: 'Yaowana', entry_type: 'character', description: 'x' },
];

describe('canon sync', () => {
  it("reads the engine's flat answer", () => {
    const p = fromEngine({ summary: 's', outline_beat: 'b', outline_pov_character: 'Yaowana', outline_characters: [{ name: 'Soan' }], bible: [] });
    expect(p.outline).toMatchObject({ beat: 'b', pov_character: 'Yaowana' });
    expect(p.characters).toHaveLength(1);
    expect(fromEngine({ summary: 'nothing' }).outline).toBeNull();
  });

  it('resolves outline and bible edits with the value each replaces', () => {
    const r = resolveProposal(
      {
        outline: { beat: 'Yaowana meets Soan', pov_character: 'Yaowana' },
        bible: [{ action: 'update', entry_type: 'character', name: 'maka-roan', description: 'bone-tender, called Yaowana' }],
      },
      { outline, chapterNumber: 17, bible },
    );
    expect(r.outline?.beat).toEqual({ from: 'Maka-Roan meets a trader', to: 'Yaowana meets Soan' });
    expect(r.bible[0]).toMatchObject({ id: 'b1', action: 'update', name: 'Maka-Roan' });
    expect(r.bible[0].description?.from).toBe('bone-tender');
  });

  it('refuses a rename onto an entry that already exists, and an update to one that does not', () => {
    const r = resolveProposal(
      {
        bible: [
          { entry_type: 'character', name: 'Maka-Roan', new_name: 'Yaowana' },
          { action: 'update', entry_type: 'place', name: 'Nowhere', description: 'd' },
        ],
      },
      { outline, chapterNumber: 17, bible },
    );
    expect(r.bible).toHaveLength(0);
    expect(r.skipped).toHaveLength(2);
  });

  it('adds an entry only when asked to and given a description', () => {
    const r = resolveProposal(
      { bible: [{ action: 'add', entry_type: 'character', name: 'Soan', description: 'a trader from the north' }] },
      { outline, chapterNumber: 17, bible },
    );
    expect(r.bible[0]).toMatchObject({ action: 'add', name: 'Soan' });
  });

  it('writes the chapter entry and cast, leaving other chapters alone', () => {
    const r = resolveProposal(
      { outline: { pov_character: 'Yaowana' }, characters: [{ name: 'Maka-Roan', new_name: 'Yaowana' }] },
      { outline, chapterNumber: 17, bible },
    );
    const next = applyToOutline({ ...outline, chapters: [...outline.chapters, { chapter_number: 18, beat: 'b', pov_character: 'Maka-Roan' }] }, 17, r) as typeof outline;
    expect(next.chapters[0].pov_character).toBe('Yaowana');
    expect(next.chapters[1].pov_character).toBe('Maka-Roan');
    expect(next.characters[0].name).toBe('Yaowana');
  });

  it('shows the engine only the bible entries the chapter or finding mentions', () => {
    expect(bibleCandidates(bible, 'Yaowana stood', '', '').map((b) => b.id)).toEqual(['b2']);
  });
});
