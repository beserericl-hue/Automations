/**
 * Hear the chapter, and mark where it lost you.
 *
 * It sits above the editor rather than in a side tab so that it keeps playing while the author changes
 * tabs, and stays in reach in full screen. The one thing to do while listening is the large button: it
 * saves the passage being read and does not stop the reading. The marks then wait in the Review tab,
 * where each can be rewritten or left alone.
 */
import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { apiFetch, type ApiEnvelope } from '../../lib/api';
import { chapterAudioKey, useChapterAudio, type ListenMark } from '../../hooks/useChapterAudio';

export interface ListenBarHandle {
  /** Play from the start of a marked passage. False when there is no recording to play. */
  playMark: (markId: string) => boolean;
}

const SPEEDS = [0.8, 1, 1.15, 1.3, 1.5, 1.75, 2];
/** Words a minute, read aloud and made: measured on a 19,000-word chapter (94 minutes, made in under 6). */
const SPOKEN_WPM = 200;
const MADE_WPM = 3400;

export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h ? `${h}:${String(m).padStart(2, '0')}` : m}:${String(s % 60).padStart(2, '0')}`;
}

function spoken(minutes: number): string {
  const m = Math.max(1, Math.round(minutes));
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

const placeKey = (contentId: string) => `ww:listen:${contentId}`;

function savedPlace(contentId: string, builtAt: string | null): number {
  try {
    const p = JSON.parse(localStorage.getItem(placeKey(contentId)) ?? 'null') as { b: string | null; t: number } | null;
    return p && p.b === builtAt && p.t > 0 ? p.t : 0;
  } catch {
    return 0;
  }
}

const ListenBar = forwardRef<ListenBarHandle, { contentId: string }>(function ListenBar({ contentId }, ref) {
  const queryClient = useQueryClient();
  const { data, error, refetch } = useChapterAudio(contentId, true);
  const audio = useRef<HTMLAudioElement>(null);
  // Every read of the chapter signs a new link to the same file. Handing each one to the player would
  // restart it mid-sentence, so the link in use is kept until there is a new recording (or it fails).
  const [source, setSource] = useState<{ url: string; builtAt: string | null } | null>(null);
  const [playing, setPlaying] = useState(false);
  const [now, setNow] = useState(0);
  const [length, setLength] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [playError, setPlayError] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const resumeAt = useRef(0);
  const lastRetry = useRef(0);

  useEffect(() => {
    if (!data?.url) {
      if (data) setSource(null);
      return;
    }
    if (source && source.builtAt === data.built_at) return;
    resumeAt.current = savedPlace(contentId, data.built_at);
    setNow(resumeAt.current);
    setSource({ url: data.url, builtAt: data.built_at });
  }, [data, source, contentId]);

  const refresh = useCallback(() => {
    void queryClient.invalidateQueries({ queryKey: chapterAudioKey(contentId) });
    void queryClient.invalidateQueries({ queryKey: ['chapter-annotations', contentId] });
  }, [queryClient, contentId]);

  const build = useMutation({
    mutationFn: () => apiFetch(`/api/audiobook/chapter/${contentId}/build`, { method: 'POST' }),
    onSuccess: () => refetch(),
  });

  const mark = useMutation({
    mutationFn: async (at_s: number) =>
      (await apiFetch<ApiEnvelope<ListenMark>>(`/api/audiobook/chapter/${contentId}/marks`, { method: 'POST', body: JSON.stringify({ at_s }) })).data!,
    onSuccess: (m) => {
      queryClient.setQueryData(chapterAudioKey(contentId), (d: typeof data) => (d ? { ...d, marks: [...d.marks, m] } : d));
      setSelected(m.id);
      refresh();
    },
  });

  const remove = useMutation({
    mutationFn: (id: string) => apiFetch(`/api/audiobook/chapter/${contentId}/marks/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      setSelected(null);
      refresh();
    },
  });

  const play = useCallback(() => {
    setPlayError('');
    audio.current?.play().catch((e: Error) => {
      // A pause pressed while it was still loading is not a failure.
      if (e.name !== 'AbortError') setPlayError('The audio could not be played. Press play to try again.');
    });
  }, []);

  const goTo = useCallback((t: number) => {
    const el = audio.current;
    if (!el) return;
    const to = Math.max(0, Math.min(t, el.duration || t));
    // Before the file's length is known the seek waits for it, like the saved place does.
    if (el.readyState < 1) resumeAt.current = to;
    else el.currentTime = to;
    setNow(to);
  }, []);

  useImperativeHandle(
    ref,
    () => ({
      playMark: (id) => {
        const m = data?.marks.find((x) => x.id === id);
        if (!m || !source) return false;
        setSelected(id);
        goTo(m.at_s);
        play();
        return true;
      },
    }),
    [data, source, goTo, play],
  );

  /** A link that has run out, or a dropped connection: fetch a new link and carry on from the same place. */
  const recover = async () => {
    if (Date.now() - lastRetry.current < 30_000) {
      setPlaying(false);
      setPlayError('The audio could not be loaded. Reload the page to try again.');
      return;
    }
    lastRetry.current = Date.now();
    resumeAt.current = now;
    const wasPlaying = playing;
    const fresh = (await refetch()).data;
    if (!fresh?.url) return;
    setSource({ url: fresh.url, builtAt: fresh.built_at });
    if (wasPlaying) setTimeout(play, 0);
  };

  if (!data) {
    return error ? <div className="mt-2 text-xs text-gray-400">Chapter audio is not available: {(error as Error).message}</div> : null;
  }

  const cost = data.credits > 0 ? ` (${data.credits} credits)` : '';
  const failure = (build.error as Error | null)?.message;
  const box = 'mt-2 shrink-0 rounded-lg border border-gray-200 bg-gray-50 px-3 py-2 dark:border-gray-700 dark:bg-gray-800/50';

  if (!source) {
    const making = data.status === 'queued' || data.status === 'building' || build.isPending;
    return (
      <div className={box} data-testid="listen-bar">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <button
            type="button"
            onClick={() => build.mutate()}
            disabled={making}
            className="rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700 disabled:opacity-60"
          >
            {making ? 'Making the audio…' : data.status === 'failed' ? `Try again${cost}` : `Convert to audio${cost}`}
          </button>
          <span className="text-xs text-gray-500 dark:text-gray-400">
            {making
              ? `Usually about ${spoken(data.words / MADE_WPM + 1)}. You can keep working, or leave and come back.`
              : `About ${spoken(data.words / SPOKEN_WPM)} of listening, read by ${data.voice}.`}{' '}
            {!making && <VoiceLink projectId={data.project_id} />}
          </span>
        </div>
        {(failure || (data.status === 'failed' && !making)) && (
          <p className="mt-1 text-xs text-red-600 dark:text-red-400">{failure || data.error || 'The audio could not be made.'}</p>
        )}
      </div>
    );
  }

  const total = length || data.duration_s || 0;
  const current = data.marks.find((m) => m.id === selected) ?? null;
  const step = 'rounded-lg border border-gray-300 px-2 py-1.5 text-xs text-gray-700 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-700';

  return (
    <div className={box} data-testid="listen-bar">
      <audio
        ref={audio}
        src={source.url}
        preload="metadata"
        onLoadedMetadata={(e) => {
          const el = e.currentTarget;
          if (Number.isFinite(el.duration)) setLength(el.duration);
          el.playbackRate = speed;
          if (resumeAt.current > 0 && resumeAt.current < el.duration - 2) el.currentTime = resumeAt.current;
          resumeAt.current = 0;
        }}
        onTimeUpdate={(e) => {
          const t = e.currentTarget.currentTime;
          if (resumeAt.current) return;
          setNow(t);
          try {
            localStorage.setItem(placeKey(contentId), JSON.stringify({ b: source.builtAt, t: Math.floor(t) }));
          } catch {
            /* storage off: it starts from the beginning next time */
          }
        }}
        onPlay={() => setPlaying(true)}
        onPause={() => setPlaying(false)}
        onEnded={() => setPlaying(false)}
        onError={() => void recover()}
      />
      <div className="flex flex-wrap items-center gap-2">
        <button
          type="button"
          onClick={() => (playing ? audio.current?.pause() : play())}
          className="w-20 rounded-lg bg-brand-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-brand-700"
        >
          {playing ? 'Pause' : now > 0 ? 'Resume' : 'Listen'}
        </button>
        <button type="button" className={step} onClick={() => goTo(now - 15)} aria-label="Back 15 seconds">−15s</button>
        <button type="button" className={step} onClick={() => goTo(now + 15)} aria-label="Forward 15 seconds">+15s</button>
        <div className="relative min-w-[8rem] flex-1">
          <input
            type="range"
            min={0}
            max={Math.max(1, Math.floor(total))}
            value={Math.floor(now)}
            onChange={(e) => goTo(Number(e.target.value))}
            aria-label="Place in the chapter"
            aria-valuetext={`${clock(now)} of ${clock(total)}`}
            className="block w-full accent-brand-600"
          />
          {total > 0 &&
            data.marks
              .filter((m) => m.state === 'open')
              .map((m) => (
                <button
                  key={m.id}
                  type="button"
                  onClick={() => { setSelected(m.id); goTo(m.at_s); }}
                  title={`Drifted at ${clock(m.at_s)}${m.note ? `: ${m.note}` : ''}`}
                  aria-label={`Go to the mark at ${clock(m.at_s)}`}
                  // The slider's thumb travels its own width short of each end; the ticks do the same.
                  style={{ left: `calc(8px + (100% - 16px) * ${Math.min(1, m.at_s / total)})` }}
                  className={`absolute -top-1.5 h-2.5 w-2.5 -translate-x-1/2 rounded-full border border-white dark:border-gray-800 ${m.id === selected ? 'bg-amber-600 ring-2 ring-amber-300' : 'bg-amber-500'}`}
                />
              ))}
        </div>
        <span className="whitespace-nowrap text-xs tabular-nums text-gray-500 dark:text-gray-400">{clock(now)} / {clock(total)}</span>
        <select
          value={speed}
          aria-label="Reading speed"
          onChange={(e) => {
            const v = Number(e.target.value);
            setSpeed(v);
            if (audio.current) audio.current.playbackRate = v;
          }}
          className="rounded-lg border border-gray-300 bg-white py-1 pl-2 pr-6 text-xs dark:border-gray-600 dark:bg-gray-800 dark:text-gray-200"
        >
          {SPEEDS.map((s) => <option key={s} value={s}>{s}×</option>)}
        </select>
        <button
          type="button"
          onClick={() => mark.mutate(audio.current?.currentTime || now)}
          disabled={mark.isPending || (!playing && now === 0)}
          title="Marks the passage you just heard. The reading keeps going."
          className="rounded-lg bg-amber-500 px-4 py-1.5 text-xs font-semibold text-gray-950 hover:bg-amber-400 disabled:opacity-50"
        >
          My attention drifted
        </button>
      </div>
      {current && (
        <SelectedMark
          key={current.id}
          contentId={contentId}
          mark={current}
          onSaved={refresh}
          onRemove={() => remove.mutate(current.id)}
          onClose={() => setSelected(null)}
        />
      )}
      {data.stale && (
        <p className="mt-2 text-xs text-amber-700 dark:text-amber-400">
          The chapter or its voice has changed since this was recorded.{' '}
          <button type="button" onClick={() => build.mutate()} disabled={build.isPending} className="font-medium underline">
            Record it again{cost}
          </button>
        </p>
      )}
      {data.rough && <p className="mt-1 text-xs text-gray-500">This is an older recording, so a mark can land a little away from the passage. Building it again fixes that.</p>}
      {(playError || failure || mark.isError || remove.isError) && (
        <p className="mt-1 text-xs text-red-600 dark:text-red-400">
          {playError || failure || (mark.error as Error | null)?.message || (remove.error as Error | null)?.message}
        </p>
      )}
    </div>
  );
});

export default ListenBar;

function VoiceLink({ projectId }: { projectId: string }) {
  return <Link to={`/projects/${projectId}/publish`} className="underline hover:text-gray-700 dark:hover:text-gray-200">Change the voice</Link>;
}

/** The mark just made (or picked on the slider): what was being read, and room to say why. */
function SelectedMark({ contentId, mark, onSaved, onRemove, onClose }: {
  contentId: string;
  mark: ListenMark;
  onSaved: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  const [note, setNote] = useState(mark.note);
  const save = useMutation({
    mutationFn: (text: string) => apiFetch(`/api/audiobook/chapter/${contentId}/marks/${mark.id}`, { method: 'PATCH', body: JSON.stringify({ note: text }) }),
    onSuccess: onSaved,
  });
  const dirty = note.trim() !== mark.note;
  return (
    <form
      data-testid="listen-mark"
      onSubmit={(e) => { e.preventDefault(); if (dirty) save.mutate(note); }}
      className="mt-2 rounded border border-amber-300 bg-amber-50 px-3 py-2 text-xs dark:border-amber-800 dark:bg-amber-950/30"
    >
      <p className="text-gray-700 dark:text-gray-300">
        <span className="font-medium">Marked at {clock(mark.at_s)}.</span>{' '}
        <span className="line-clamp-2 italic">{mark.quote}</span>
        {mark.state === 'rewritten' && <span className="block text-amber-800 dark:text-amber-300">This passage has already changed in the chapter.</span>}
      </p>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <input
          value={note}
          onChange={(e) => setNote(e.target.value)}
          onBlur={() => dirty && save.mutate(note)}
          maxLength={2000}
          aria-label="Why it lost you"
          placeholder="Why it lost you (optional)"
          className="min-w-[10rem] flex-1 rounded border border-gray-300 bg-white px-2 py-1 dark:border-gray-600 dark:bg-gray-800 dark:text-white"
        />
        <span className="w-10 text-gray-500">{save.isPending ? 'Saving' : save.isSuccess && !dirty ? 'Saved' : ''}</span>
        <button type="button" onClick={onRemove} className="text-gray-600 underline dark:text-gray-400">Remove mark</button>
        <button type="button" onClick={onClose} className="text-gray-600 underline dark:text-gray-400">Close</button>
      </div>
      {save.isError && <p className="mt-1 text-red-600">{(save.error as Error).message}</p>}
    </form>
  );
}
