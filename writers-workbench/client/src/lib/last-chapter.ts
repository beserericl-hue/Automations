/**
 * "Back" should put you where you were.
 *
 * A project can run to a hundred chapters. Opening chapter 39, editing it and pressing Back landed
 * the author at the top of that list, with the chapter they had just left somewhere far below, so
 * every edit cost a scroll to find their place again (Eric, 2026-12-24).
 *
 * The chapter page records which chapter is open; a list that shows chapter rows scrolls that row
 * back into view and marks it for a moment so it is findable at a glance. Kept in sessionStorage,
 * not in the URL or in React state: it has to survive `navigate(-1)`, a full reload and arriving at
 * the list from somewhere else entirely, and it is per tab, which is what "where I was" means.
 */
import { useEffect } from 'react';

const KEY = 'ww:last-chapter';

/** The attribute a list row carries so it can be found again. */
export const CHAPTER_ROW_ATTR = 'data-chapter-row';

export function rememberChapter(id: string | null | undefined): void {
  if (!id) return;
  try {
    sessionStorage.setItem(KEY, id);
  } catch {
    /* private mode / storage disabled: the scroll is a convenience, never a failure */
  }
}

export function lastChapter(): string | null {
  try {
    return sessionStorage.getItem(KEY);
  } catch {
    return null;
  }
}

export function forgetChapter(): void {
  try {
    sessionStorage.removeItem(KEY);
  } catch {
    /* as above */
  }
}

/** Props for a chapter row, so every list marks its rows the same way. */
export function chapterRowProps(id: string): Record<string, string> {
  return { [CHAPTER_ROW_ATTR]: id };
}

/**
 * Scroll the chapter the author last had open back into view, once the rows are on the page.
 *
 * `ready` says the list has rendered (chapters loaded); the effect waits for it rather than firing
 * against an empty table. The id is cleared once used, so a later visit to the list that did not
 * come from a chapter opens at the top as it always has.
 */
export function useRestoreChapterScroll(ready: boolean): void {
  useEffect(() => {
    if (!ready) return;
    const id = lastChapter();
    if (!id) return;
    // One frame after paint: the row exists in the DOM but may not have its final height yet.
    const timer = window.setTimeout(() => {
      const row = document.querySelector<HTMLElement>(`[${CHAPTER_ROW_ATTR}="${CSS.escape(id)}"]`);
      if (!row) return; // a different list, or the chapter is filtered out: leave the page alone
      forgetChapter();
      row.scrollIntoView({ block: 'center', behavior: 'smooth' });
      row.classList.add('chapter-row-returned');
      window.setTimeout(() => row.classList.remove('chapter-row-returned'), 2600);
    }, 120);
    return () => window.clearTimeout(timer);
  }, [ready]);
}
