/**
 * Back from a chapter returns to that chapter's row.
 *
 * A project runs to a hundred chapters. Opening chapter 39, editing it and pressing Back landed the
 * author at the top of the list with chapter 39 far below (Eric, 2026-12-24).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderWithProviders, screen, waitFor } from '../test/test-utils';
import {
  chapterRowProps,
  forgetChapter,
  lastChapter,
  rememberChapter,
  useRestoreChapterScroll,
} from './last-chapter';

function List({ ids, ready = true }: { ids: string[]; ready?: boolean }) {
  useRestoreChapterScroll(ready);
  return (
    <table>
      <tbody>
        {ids.map((id) => (
          <tr key={id} {...chapterRowProps(id)} data-testid={`row-${id}`}>
            <td>{id}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const scrolled: string[] = [];

beforeEach(() => {
  scrolled.length = 0;
  sessionStorage.clear();
  // jsdom has no layout, so scrollIntoView is not implemented.
  Element.prototype.scrollIntoView = function scrollIntoView(this: Element) {
    scrolled.push(this.getAttribute('data-chapter-row') ?? '');
  };
  vi.useFakeTimers({ shouldAdvanceTime: true });
});

afterEach(() => {
  vi.useRealTimers();
});

describe('remembering the open chapter', () => {
  it('keeps the last chapter, and ignores an empty id', () => {
    rememberChapter('ch-39');
    expect(lastChapter()).toBe('ch-39');
    rememberChapter(undefined);
    expect(lastChapter()).toBe('ch-39'); // not wiped by a route that has no id yet
    forgetChapter();
    expect(lastChapter()).toBeNull();
  });

  it('survives storage being unavailable', () => {
    const spy = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('private mode');
    });
    expect(() => rememberChapter('ch-39')).not.toThrow(); // a convenience, never a failure
    spy.mockRestore();
  });
});

describe('returning to the list', () => {
  it('scrolls the chapter you came back from into view and marks it', async () => {
    rememberChapter('ch-39');
    renderWithProviders(<List ids={['ch-1', 'ch-39', 'ch-80']} />);
    await vi.advanceTimersByTimeAsync(200);
    await waitFor(() => expect(scrolled).toEqual(['ch-39']));
    expect(screen.getByTestId('row-ch-39').className).toContain('chapter-row-returned');

    // The mark clears itself: it catches the eye, it does not leave a selection to dismiss.
    await vi.advanceTimersByTimeAsync(2700);
    await waitFor(() =>
      expect(screen.getByTestId('row-ch-39').className).not.toContain('chapter-row-returned'),
    );
  });

  it('is used once, so a later visit opens at the top as before', async () => {
    rememberChapter('ch-39');
    const first = renderWithProviders(<List ids={['ch-1', 'ch-39']} />);
    await vi.advanceTimersByTimeAsync(200);
    await waitFor(() => expect(scrolled).toEqual(['ch-39']));
    expect(lastChapter()).toBeNull();

    first.unmount();
    scrolled.length = 0;
    renderWithProviders(<List ids={['ch-1', 'ch-39']} />);
    await vi.advanceTimersByTimeAsync(200);
    expect(scrolled).toEqual([]);
  });

  it('leaves the page alone when the chapter is not on this list', async () => {
    rememberChapter('ch-39');
    renderWithProviders(<List ids={['ch-1', 'ch-2']} />);
    await vi.advanceTimersByTimeAsync(200);
    expect(scrolled).toEqual([]);
    expect(lastChapter()).toBe('ch-39'); // kept, for the list that does hold it
  });

  it('waits for the rows instead of firing at an empty table', async () => {
    rememberChapter('ch-39');
    const view = renderWithProviders(<List ids={[]} ready={false} />);
    await vi.advanceTimersByTimeAsync(200);
    expect(scrolled).toEqual([]);

    view.rerender(<List ids={['ch-39']} ready />);
    await vi.advanceTimersByTimeAsync(200);
    await waitFor(() => expect(scrolled).toEqual(['ch-39']));
  });

  it('does nothing when no chapter was opened', async () => {
    renderWithProviders(<List ids={['ch-1', 'ch-39']} />);
    await vi.advanceTimersByTimeAsync(200);
    expect(scrolled).toEqual([]);
  });
});
