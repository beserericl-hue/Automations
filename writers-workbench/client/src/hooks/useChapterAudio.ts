import { useQuery } from '@tanstack/react-query';
import { apiFetch, type ApiEnvelope } from '../lib/api';

/** Where the author's attention drifted while listening. */
export interface ListenMark {
  id: string;
  /** Seconds into the recording where the passage starts. */
  at_s: number;
  quote: string;
  note: string;
  /** open: needs a look. rewritten: the passage is no longer in the chapter. kept: left as it is. */
  state: 'open' | 'rewritten' | 'kept';
}

export interface ChapterAudio {
  project_id: string;
  status: 'none' | 'queued' | 'building' | 'ready' | 'failed';
  error: string | null;
  /** The chapter (or the narrator's voice) has changed since this was recorded. */
  stale: boolean;
  /** An older recording with no time map: marks land near the passage, not on it. */
  rough: boolean;
  url: string | null;
  built_at: string | null;
  duration_s: number | null;
  words: number;
  voice: string;
  credits: number;
  marks: ListenMark[];
}

export const chapterAudioKey = (contentId: string) => ['chapter-audio', contentId];

/** The chapter's recording and its listening marks; asks again while a recording is being made. */
export function useChapterAudio(contentId: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: chapterAudioKey(contentId ?? ''),
    enabled: enabled && !!contentId,
    queryFn: async () => (await apiFetch<ApiEnvelope<ChapterAudio>>(`/api/audiobook/chapter/${contentId}`)).data ?? null,
    refetchInterval: (q) => (q.state.data && ['queued', 'building'].includes(q.state.data.status) ? 6000 : false),
  });
}
