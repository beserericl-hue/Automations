import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useState, useMemo, useEffect, useRef } from 'react';
import { supabase } from '../../config/supabase';
import { plainText } from '../../lib/plainText';
import { driftQuotes } from '../../lib/driftQuotes';
import { diffArrays } from 'diff';
import ShowInChapter, { type Reveal } from './ShowInChapter';
import { useUser } from '../../contexts/UserContext';
import { apiFetch, type ApiEnvelope } from '../../lib/api';
import RichTextEditor, { type RichTextEditorHandle } from '../editor/RichTextEditor';
import ConfirmDialog from '../shared/ConfirmDialog';
import VersionHistory from './VersionHistory';
import ImageGallery from '../images/ImageGallery';
import { contentToHtml } from '../../lib/content-utils';
import { rememberChapter } from '../../lib/last-chapter';
import QAReportPanel from './QAReportPanel';
import AnnotationsPanel from './AnnotationsPanel';
import ListenBar, { type ListenBarHandle } from './ListenBar';
import { useChapterAudio } from '../../hooks/useChapterAudio';
import ProvenancePanel from './ProvenancePanel';
import CharactersPanel from './CharactersPanel';
import HumanizerPanel, { type HumanizerSeed } from './HumanizerPanel';
import BlogWebPublish from './BlogWebPublish';
import SocialFromContent from './SocialFromContent';
import RewriteWithResearchModal from './RewriteWithResearchModal';
import { useToast } from '../../contexts/ToastContext';
import { ChapterBookBanner } from '../projects/BookDivisions';
import { useChapterRepair } from '../../hooks/useChapterRepair';
import { useImageGenerator } from '../../hooks/useImageGenerator';
import type { PublishedContent, GeneratedImage } from '../../types/database';

export default function ContentDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  // So the list this chapter came from can scroll back to it instead of opening at the top of a
  // hundred chapters (see lib/last-chapter).
  useEffect(() => { rememberChapter(id); }, [id]);
  const queryClient = useQueryClient();
  const { profile, isImpersonating } = useUser();
  const userId = profile?.user_id;
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error' | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [versionCount, setVersionCount] = useState(0);
  const [pendingStatus, setPendingStatus] = useState<string | null>(null);
  const [showSchedulePicker, setShowSchedulePicker] = useState(false);
  const [scheduleDate, setScheduleDate] = useState('');
  const [showImagePicker, setShowImagePicker] = useState(false);
  const [showRewriteModal, setShowRewriteModal] = useState(false);
  // Layout: the review panels (Q/A, drift, annotations, sources, versions) live in a tabbed side rail
  // so only one is on screen at a time and each scrolls on its own — instead of stacking vertically and
  // pushing the editor off-screen. `focusMode` pops the editor into a full-screen overlay.
  const [activeTab, setActiveTab] = useState<'qa' | 'annotations' | 'characters' | 'humanize' | 'sources' | 'versions'>('qa');
  const [humanizerSeed, setHumanizerSeed] = useState<HumanizerSeed | null>(null);
  const [focusMode, setFocusMode] = useState(false);
  const { addToast } = useToast();

  const { data: item, isLoading, isError, error } = useQuery({
    queryKey: ['content-detail', id, isImpersonating],
    queryFn: async () => {
      if (isImpersonating) {
        const res = await apiFetch<ApiEnvelope<PublishedContent>>(`/api/impersonate/data/content/${id}`);
        if (!res.data) throw new Error('Content not found');
        return res.data;
      }
      const { data, error } = await supabase
        .from('published_content_v2')
        .select('*')
        .eq('id', id!)
        .eq('user_id', userId!)
        .is('deleted_at', null)
        .maybeSingle();  // missing/deleted id -> null -> not-found state (no coerce crash)
      if (error) throw error;
      return (data as PublishedContent) ?? null;
    },
    enabled: !!id && !!userId,
  });

  // Save content mutation
  const saveMutation = useMutation({
    mutationFn: async (html: string) => {
      setSaveStatus('saving');

      if (isImpersonating) {
        await apiFetch(`/api/impersonate/write/content/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ content_text: html }),
        });
        await apiFetch('/api/impersonate/write/content-versions', {
          method: 'POST',
          body: JSON.stringify({
            content_id: id,
            content_text: html,
            changed_by: 'web_editor_impersonation',
            change_note: 'Auto-saved during superuser impersonation',
          }),
        });
        return;
      }

      const { error } = await supabase
        .from('published_content_v2')
        .update({
          content_text: html,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id!)
        .eq('user_id', userId!);
      if (error) throw error;

      // Create version snapshot
      const { data: versions } = await supabase
        .from('content_versions_v2')
        .select('version_number')
        .eq('content_id', id!)
        .order('version_number', { ascending: false })
        .limit(1);

      const nextVersion = (versions?.[0]?.version_number ?? 0) + 1;

      await supabase.from('content_versions_v2').insert({
        user_id: userId!,
        content_id: id!,
        version_number: nextVersion,
        content_text: html,
        changed_by: 'web_editor',
        change_note: 'Auto-saved from editor',
      });
    },
    onSuccess: () => {
      setSaveStatus('saved');
      queryClient.invalidateQueries({ queryKey: ['content-detail', id] });
      queryClient.invalidateQueries({ queryKey: ['sidebar-projects'] });
      // Each save snapshots a new content_versions_v2 row — refresh the Version History list too, else
      // the panel shows a stale (cached) version list until a full page reload.
      queryClient.invalidateQueries({ queryKey: ['content-versions', id] });
      // A passage rewritten by hand answers the review finding about it.
      queryClient.invalidateQueries({ queryKey: ['chapter-annotations', id] });
      // So the player can say the recording is behind the text, and marks on rewritten passages close.
      queryClient.invalidateQueries({ queryKey: ['chapter-audio', id] });
      setTimeout(() => setSaveStatus(null), 3000);
    },
    onError: () => {
      setSaveStatus('error');
    },
  });

  // Rename: fixes a misspelt title without touching the text.
  const [editingTitle, setEditingTitle] = useState(false);
  const [titleDraft, setTitleDraft] = useState('');
  const titleMutation = useMutation({
    mutationFn: async (title: string) => {
      if (isImpersonating) {
        await apiFetch(`/api/impersonate/write/content/${id}`, { method: 'PATCH', body: JSON.stringify({ title }) });
        return;
      }
      const { error } = await supabase
        .from('published_content_v2')
        .update({ title, updated_at: new Date().toISOString() })
        .eq('id', id!)
        .eq('user_id', userId!);
      if (error) throw error;
    },
    onSuccess: () => {
      setEditingTitle(false);
      queryClient.invalidateQueries({ queryKey: ['content-detail', id] });
      queryClient.invalidateQueries({ predicate: (q) => q.queryKey.some((k) => typeof k === 'string' && k.includes('chapters')) });
    },
  });

  // Status change mutation
  const statusMutation = useMutation({
    mutationFn: async (newStatus: string) => {
      const updates: Record<string, unknown> = {
        status: newStatus,
      };
      if (newStatus === 'published') {
        updates.published_at = new Date().toISOString();
      }
      // Clear schedule_date when unscheduling
      if (newStatus !== 'scheduled' && item?.status === 'scheduled') {
        const meta = { ...(item.metadata || {}) };
        delete meta.schedule_date;
        updates.metadata = meta;
      }

      if (isImpersonating) {
        await apiFetch(`/api/impersonate/write/content/${id}`, {
          method: 'PATCH',
          body: JSON.stringify(updates),
        });
        return;
      }
      // CR-010 B2: route lifecycle through the engine (library.lifecycle) so the auto-version
      // snapshot + approve/publish/reject/schedule notification email happen — the old direct
      // Supabase status write silently skipped both. Map the target status to a lifecycle action.
      const action =
        newStatus === 'approved' ? 'approve'
        : newStatus === 'published' ? 'publish'
        : newStatus === 'rejected' ? 'reject'
        : newStatus === 'scheduled' ? 'schedule'
        : newStatus === 'draft' && item?.status === 'scheduled' ? 'unschedule'
        : 'draft';
      await apiFetch(`/api/content/${id}/lifecycle`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['content-detail', id] });
      queryClient.invalidateQueries({ queryKey: ['content-list'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-counts'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-recent'] });
    },
  });

  // Schedule mutation
  const scheduleMutation = useMutation({
    mutationFn: async (dateStr: string) => {
      const meta = { ...(item?.metadata || {}), schedule_date: dateStr };
      if (isImpersonating) {
        await apiFetch(`/api/impersonate/write/content/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'scheduled', metadata: meta }),
        });
        return;
      }
      // CR-010 B2: schedule through the engine lifecycle op (snapshot is skipped for schedule, but it
      // sends the "scheduled" notification email and records schedule_date) instead of a direct write.
      await apiFetch(`/api/content/${id}/lifecycle`, {
        method: 'POST',
        body: JSON.stringify({ action: 'schedule', schedule_date: dateStr }),
      });
    },
    onSuccess: () => {
      setShowSchedulePicker(false);
      setScheduleDate('');
      queryClient.invalidateQueries({ queryKey: ['content-detail', id] });
      queryClient.invalidateQueries({ queryKey: ['content-list'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-counts'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-recent'] });
    },
  });

  // Soft delete mutation
  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (isImpersonating) {
        await apiFetch(`/api/impersonate/write/content/${id}`, { method: 'DELETE' });
        return;
      }
      const { error } = await supabase
        .from('published_content_v2')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', id!)
        .eq('user_id', userId!);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['content-list'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-counts'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-recent'] });
      navigate(-1);
    },
  });

  // Cover image mutation
  const coverImageMutation = useMutation({
    mutationFn: async (imagePath: string | null) => {
      if (isImpersonating) {
        await apiFetch(`/api/impersonate/write/content/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ cover_image_path: imagePath }),
        });
        return;
      }
      const { error } = await supabase
        .from('published_content_v2')
        .update({ cover_image_path: imagePath, updated_at: new Date().toISOString() })
        .eq('id', id!)
        .eq('user_id', userId!);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['content-detail', id] });
      setShowImagePicker(false);
    },
  });

  const handleSelectCoverImage = (image: GeneratedImage) => {
    coverImageMutation.mutate(image.storage_path);
  };

  // Cover-art generation — same flow as the book-outline "Generate Cover Art" (modal prompt →
  // image pipeline → generated_images_v2). Works for chapters, blog posts, and short stories.
  // After generating, the new cover_art image is set as THIS content's cover so it displays.
  const coverGen = useImageGenerator();
  const coverGenState = coverGen.stateOf('content-cover');
  const coverGenBusy = coverGenState === 'submitting' || coverGenState === 'polling' || coverGenState === 'saving';
  const [coverModalOpen, setCoverModalOpen] = useState(false);
  const [coverPrompt, setCoverPrompt] = useState('');
  const defaultCoverPrompt = () => {
    const kind = (item?.content_type || 'story').replace('_', ' ');
    const genre = item?.genre_slug ? `${item.genre_slug.replace(/-/g, ' ')} ` : '';
    return `A striking ${genre}cover image for the ${kind} "${item?.title ?? ''}". Editorial, high detail, no text.`;
  };
  const handleGenerateCover = async () => {
    const startIso = new Date(Date.now() - 5000).toISOString();
    const ok = await coverGen.generate('content-cover', {
      prompt: coverPrompt.trim(),
      projectId: item?.project_id ?? undefined,
      genreSlug: item?.genre_slug ?? undefined,
      title: item?.title,
      imageType: 'cover_art',
    });
    setCoverModalOpen(false);
    if (!ok) { addToast('Cover art generation failed — try again.', 'error'); return; }
    // The pipeline saved the image before resolving; find it and set it as this content's cover.
    try {
      let q = supabase
        .from('generated_images_v2')
        .select('storage_path')
        .eq('image_type', 'cover_art')
        .gte('created_at', startIso)
        .order('created_at', { ascending: false })
        .limit(1);
      q = item?.project_id ? q.eq('project_id', item.project_id) : q.eq('user_id', userId!);
      const { data } = await q;
      const path = (data?.[0] as { storage_path?: string } | undefined)?.storage_path;
      if (path) {
        coverImageMutation.mutate(path);
        addToast('Cover art generated and applied.', 'success');
      } else {
        addToast('Cover art generated — pick it from the gallery.', 'success');
      }
    } catch {
      addToast('Cover art generated — pick it from the gallery.', 'success');
    }
  };

  const handleDeleteClick = async () => {
    // Get cascade count (content versions)
    const { count } = await supabase
      .from('content_versions_v2')
      .select('id', { count: 'exact', head: true })
      .eq('content_id', id!);
    setVersionCount(count ?? 0);
    setShowDeleteConfirm(true);
  };

  const latestContentRef = useRef<string | null>(null);

  const handleSave = useCallback((html: string) => {
    latestContentRef.current = html;
    saveMutation.mutate(html);
  }, [saveMutation]);

  // Ctrl+S / Cmd+S to save immediately
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === 's') {
        e.preventDefault();
        if (latestContentRef.current) {
          saveMutation.mutate(latestContentRef.current);
        }
      }
    };
    document.addEventListener('keydown', handler);
    return () => document.removeEventListener('keydown', handler);
  }, [saveMutation]);

  // Convert markdown/plain text to HTML for TipTap on first load
  // Must be before early returns to maintain consistent hook order
  const editorContent = useMemo(() => contentToHtml(item?.content_text ?? null), [item?.content_text]);

  /**
   * Clicking a review finding scrolls the manuscript to the passage it is about and marks it.
   *
   * A suggested replacement cannot be judged on its own — the question is always whether it still
   * joins up with the sentences on either side of it, and those are in the editor pane. Reading the
   * quote out of the panel and then hunting for it in six hundred pages is the step this removes.
   *
   * Full-screen editing hides the review rail, so the reveal drops out of it first; otherwise the
   * panel scrolls a pane nobody can see.
   */
  const editorRef = useRef<RichTextEditorHandle>(null);
  const revealInEditor = useCallback((quote: string) => {
    setFocusMode(false);
    return editorRef.current?.reveal(quote) ?? 'missing';
  }, []);

  /**
   * A humanized passage replaces the old one on the server, and the chapter then reloads. Without a
   * mark, the author has to hunt for what changed. The new text waits here until the reloaded
   * chapter is in the editor — the editor's own effect loads it first, as a child — then is marked
   * the same way a review finding is.
   */
  const replacedRef = useRef<string | null>(null);
  useEffect(() => {
    const replaced = replacedRef.current;
    if (!replaced) return;
    if (revealInEditor(replaced) !== 'missing') replacedRef.current = null;
  }, [editorContent, revealInEditor]);

  // A numbered chapter of a project can be heard: that is what its audiobook recording belongs to.
  const canListen = item?.content_type === 'chapter' && !!item.project_id && item.chapter_number != null;
  const listenRef = useRef<ListenBarHandle>(null);
  const { data: chapterAudio } = useChapterAudio(id, canListen);

  if (isLoading) {
    return <div className="flex items-center justify-center h-64 text-sm text-gray-500">Loading...</div>;
  }

  if (isError) {
    return (
      <div className="flex items-center justify-center h-64 text-sm text-red-600 dark:text-red-400">
        Failed to load content: {error?.message || 'Unknown error'}
      </div>
    );
  }

  if (!item) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-2">
        <p className="text-sm text-gray-500">Content not found.</p>
        <button onClick={() => navigate(-1)} className="text-sm text-brand-600 hover:text-brand-700">Go back</button>
      </div>
    );
  }

  const statusActions = getStatusActions(item.status);

  // Review-rail tabs. Q/A + drift + annotations only apply to chapters; every content type has sources
  // and version history.
  const isChapter = item.content_type === 'chapter';
  const meta = (item.metadata || {}) as Record<string, unknown>;
  const qaReport = meta.qa_report as { checks?: { status?: string }[] } | undefined;
  const qaFlagged = qaReport?.checks?.filter((c) => c.status && c.status !== 'PASS').length ?? 0;
  const driftReport = meta.drift_report as { aligned?: boolean } | undefined;
  const hasDrift = driftReport?.aligned === false;
  // Badge the Review tab with the craft findings that carry an applicable span. Without a count the
  // suggestions sit behind an unmarked tab and nobody opens it — the Q/A tab says "5/8 passed" and
  // the actual line-level fixes for those three failures are one click away, unannounced. Only
  // findings with a quote are counted: those are the ones with something to accept. A quote no
  // longer in the chapter has been rewritten — fixed — and is not counted.
  const craftFindings = meta.craft_findings as { findings?: { quote?: string }[] } | undefined;
  const chapterWords = plainText(item.content_text ?? '');
  const craftAnchored = craftFindings?.findings?.filter((f) => f.quote && chapterWords.includes(plainText(f.quote))).length ?? 0;
  const driftedHere = chapterAudio?.marks.filter((m) => m.state === 'open').length ?? 0;
  const tabs: { id: 'qa' | 'annotations' | 'characters' | 'humanize' | 'sources' | 'versions'; label: string; badge?: number; warn?: boolean }[] = [
    ...(isChapter
      ? ([
          { id: 'qa', label: 'Q/A', badge: qaFlagged || undefined, warn: qaFlagged > 0 || hasDrift },
          { id: 'annotations', label: 'Review', badge: craftAnchored + driftedHere || undefined, warn: driftedHere > 0 },
        ] as const)
      : []),
    // Characters across the whole book, and the humanizer for a selected passage.
    { id: 'characters', label: 'Characters' },
    { id: 'humanize', label: 'Humanizer' },
    { id: 'sources', label: 'Sources' },
    { id: 'versions', label: 'Versions' },
  ];
  // Keep the active tab valid for this content type (non-chapters have no qa/annotations tab).
  const currentTab = tabs.some((t) => t.id === activeTab) ? activeTab : tabs[0].id;

  return (
    <div className="flex flex-col h-full gap-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <button onClick={() => navigate(-1)} className="text-xs text-gray-400 hover:text-gray-600 mb-1">&larr; Back</button>
          {editingTitle ? (
            <form
              className="flex items-center gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                const t = titleDraft.trim();
                if (!t || t === item.title) { setEditingTitle(false); return; }
                titleMutation.mutate(t);
              }}
            >
              <input
                autoFocus
                aria-label="Title"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onKeyDown={(e) => { if (e.key === 'Escape') setEditingTitle(false); }}
                className="min-w-0 flex-1 rounded-md border border-gray-300 bg-white px-2 py-1 text-xl font-bold text-gray-900 dark:border-gray-600 dark:bg-gray-800 dark:text-white"
              />
              <button type="submit" disabled={titleMutation.isPending} className="rounded-md bg-brand-600 px-3 py-1 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50">
                {titleMutation.isPending ? 'Saving…' : 'Save title'}
              </button>
              <button type="button" onClick={() => setEditingTitle(false)} className="text-sm text-gray-500 hover:text-gray-700">Cancel</button>
            </form>
          ) : (
            <div className="flex items-center gap-2 min-w-0">
              <h1 className="text-xl font-bold text-gray-900 dark:text-white truncate">{item.title}</h1>
              <button
                type="button"
                onClick={() => { setTitleDraft(item.title); setEditingTitle(true); }}
                className="shrink-0 rounded-md border border-gray-300 px-2 py-0.5 text-xs text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-800"
              >
                Edit title
              </button>
            </div>
          )}
          {titleMutation.isError && <p className="text-xs text-red-600">Could not save the title.</p>}
          <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-gray-400">
            <span className="capitalize">{item.content_type.replace('_', ' ')}</span>
            {item.genre_slug && <span>{item.genre_slug.replace(/-/g, ' ')}</span>}
            {item.chapter_number != null && <span>Chapter {item.chapter_number}</span>}
            <span>Created {new Date(item.created_at).toLocaleDateString()}</span>
            <span>Updated {new Date(item.updated_at).toLocaleString()}</span>
            <span className="rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] font-medium text-gray-500 dark:bg-gray-700 dark:text-gray-400">
              ID: {item.id.substring(0, 8)}
            </span>
          </div>
          {item.project_id && item.chapter_number != null && item.content_type === 'chapter' && (
            <div className="mt-2">
              <ChapterBookBanner projectId={item.project_id} chapterNumber={item.chapter_number} userId={userId} />
            </div>
          )}
        </div>

        {/* Status + actions */}
        {/* Save status lives on the editor bar, which is also visible in full-screen mode. It was
            shown here too, so every save announced itself twice. */}
        <div className="flex items-center gap-2 shrink-0">
          <StatusBadge status={item.status} />

          {statusActions.map((action) => (
            <button
              key={action.status}
              onClick={() => {
                if (action.needsConfirm) {
                  setPendingStatus(action.status);
                } else {
                  statusMutation.mutate(action.status);
                }
              }}
              disabled={statusMutation.isPending}
              className={`rounded-lg px-3 py-1.5 text-xs font-medium ${action.className}`}
            >
              {action.label}
            </button>
          ))}

          {/* Schedule button — available for draft and approved content */}
          {item.status !== 'scheduled' && item.status !== 'published' && (
            <button
              onClick={() => setShowSchedulePicker(!showSchedulePicker)}
              className="rounded-lg px-3 py-1.5 text-xs font-medium border border-yellow-300 text-yellow-700 hover:bg-yellow-50 dark:border-yellow-700 dark:text-yellow-400 dark:hover:bg-yellow-950"
            >
              Schedule
            </button>
          )}

          {item.content_type === 'chapter' && (
            <button
              onClick={() => setShowRewriteModal(true)}
              title="Rewrite this chapter grounded in real research (S12-6)"
              className="rounded-lg px-3 py-1.5 text-xs font-medium border border-purple-300 text-purple-700 hover:bg-purple-50 dark:border-purple-700 dark:text-purple-400 dark:hover:bg-purple-950"
            >
              Rewrite with research
            </button>
          )}

          {item.content_type === 'blog_post' && (
            <BlogWebPublish
              contentId={item.id}
              status={item.status ?? null}
              web={(item.metadata as { web?: { slug: string; published_at: string } } | null | undefined)?.web}
              onChange={() => void queryClient.invalidateQueries({ queryKey: ['content-detail', id] })}
            />
          )}

          {['chapter', 'blog_post', 'newsletter', 'short_story', 'article'].includes(String(item.content_type)) && (
            <SocialFromContent contentId={item.id} projectId={item.project_id} userId={userId} />
          )}

          <button
            onClick={handleDeleteClick}
            className="rounded-lg px-3 py-1.5 text-xs font-medium border border-red-300 text-red-600 hover:bg-red-50 dark:border-red-700 dark:text-red-400 dark:hover:bg-red-950"
          >
            Delete
          </button>
        </div>
      </div>

      {showRewriteModal && item.content_type === 'chapter' && (
        <RewriteWithResearchModal
          contentId={item.id}
          chapterLabel={
            item.chapter_number != null ? `Chapter ${item.chapter_number}` : item.title || 'Chapter'
          }
          hasQaReport={!!(item.metadata as Record<string, unknown> | null | undefined)?.['last_qa_report']}
          projectType={
            (item.metadata as Record<string, unknown> | null | undefined)?.['project_type'] as string | undefined
          }
          onEnqueued={() =>
            addToast(
              'Rewrite with research queued — it runs in the background (~2-4 min); the chapter refreshes when it finishes.',
              'success',
            )
          }
          onClose={() => setShowRewriteModal(false)}
        />
      )}

      {/* Cover image banner */}
      {item.cover_image_path ? (
        <div className="relative overflow-hidden rounded-lg">
          <img
            src={`${import.meta.env.VITE_SUPABASE_URL}/storage/v1/object/public/cover-images/${item.cover_image_path.split('/').map(s => encodeURIComponent(s)).join('/')}`}
            alt={`Cover for ${item.title}`}
            className="h-48 w-full object-cover"
          />
          <div className="absolute bottom-2 right-2 flex gap-1">
            <button
              onClick={() => { setCoverPrompt(defaultCoverPrompt()); setCoverModalOpen(true); }}
              disabled={coverGenBusy}
              className="rounded bg-black/60 px-2 py-1 text-xs text-white hover:bg-black/80 disabled:opacity-60"
            >
              {coverGenBusy ? 'Generating…' : 'Generate Cover Art'}
            </button>
            <button
              onClick={() => setShowImagePicker(true)}
              className="rounded bg-black/60 px-2 py-1 text-xs text-white hover:bg-black/80"
            >
              Change Cover
            </button>
            <button
              onClick={() => coverImageMutation.mutate(null)}
              className="rounded bg-black/60 px-2 py-1 text-xs text-white hover:bg-black/80"
            >
              Remove
            </button>
          </div>
        </div>
      ) : (
        <div className="flex items-center gap-2 rounded-lg border border-dashed border-gray-300 px-4 py-3 dark:border-gray-700">
          <svg className="h-5 w-5 text-gray-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M2.25 15.75l5.159-5.159a2.25 2.25 0 013.182 0l5.159 5.159m-1.5-1.5l1.409-1.409a2.25 2.25 0 013.182 0l2.909 2.909M3.75 21h16.5A2.25 2.25 0 0022.5 18.75V5.25A2.25 2.25 0 0020.25 3H3.75A2.25 2.25 0 001.5 5.25v13.5A2.25 2.25 0 003.75 21z" />
          </svg>
          <span className="text-sm text-gray-500">No cover image</span>
          <button
            onClick={() => { setCoverPrompt(defaultCoverPrompt()); setCoverModalOpen(true); }}
            disabled={coverGenBusy}
            className="ml-auto rounded bg-fuchsia-600 px-2 py-1 text-xs font-medium text-white hover:bg-fuchsia-700 disabled:opacity-60"
          >
            {coverGenBusy ? 'Generating…' : 'Generate Cover Art'}
          </button>
          <button
            onClick={() => setShowImagePicker(true)}
            className="rounded border border-gray-300 px-2 py-1 text-xs text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-400 dark:hover:bg-gray-800"
          >
            Choose from Gallery
          </button>
        </div>
      )}

      {/* Cover-art prompt modal — edit the prompt before generating (same as the book-outline flow). */}
      {coverModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setCoverModalOpen(false)}>
          <div className="w-full max-w-lg rounded-lg bg-white dark:bg-gray-900 p-5 shadow-xl" onClick={(e) => e.stopPropagation()}>
            <h3 className="text-base font-semibold text-gray-900 dark:text-white">Generate cover art</h3>
            <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
              Edit the image prompt, then generate. The result is added to the Art gallery and set as this cover.
            </p>
            <textarea
              value={coverPrompt}
              onChange={(e) => setCoverPrompt(e.target.value)}
              rows={5}
              className="mt-3 w-full rounded-lg border border-gray-300 dark:border-gray-700 dark:bg-gray-800 dark:text-white px-3 py-2 text-sm focus:border-brand-500 focus:outline-none"
              placeholder="Describe the cover art…"
            />
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setCoverModalOpen(false)}
                className="rounded-lg px-3 py-1.5 text-sm border border-gray-300 dark:border-gray-600 text-gray-700 dark:text-gray-300"
              >
                Cancel
              </button>
              <button
                disabled={coverGenBusy || !coverPrompt.trim()}
                onClick={handleGenerateCover}
                className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
              >
                {coverGenBusy ? 'Generating…' : 'Generate'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Image picker modal */}
      {showImagePicker && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setShowImagePicker(false)}>
          <div className="max-h-[80vh] w-full max-w-4xl overflow-y-auto rounded-lg bg-white p-6 shadow-2xl dark:bg-gray-900" onClick={e => e.stopPropagation()}>
            <div className="mb-4 flex items-center justify-between">
              <h3 className="text-lg font-semibold text-gray-900 dark:text-white">Select Cover Image</h3>
              <button onClick={() => setShowImagePicker(false)} className="rounded p-1 text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-800">
                <svg className="h-5 w-5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                  <path strokeLinecap="round" strokeLinejoin="round" d="M6 18L18 6M6 6l12 12" />
                </svg>
              </button>
            </div>
            <ImageGallery projectId={item.project_id ?? undefined} onSelectImage={handleSelectCoverImage} />
          </div>
        </div>
      )}

      {/* Scheduled date display */}
      {item.status === 'scheduled' && typeof item.metadata?.schedule_date === 'string' && (
        <div className="flex items-center gap-2 rounded-lg bg-yellow-50 border border-yellow-200 px-4 py-2 dark:bg-yellow-900/20 dark:border-yellow-800">
          <span className="text-xs text-yellow-700 dark:text-yellow-400">
            Scheduled for: {new Date(item.metadata.schedule_date).toLocaleString()}
          </span>
        </div>
      )}

      {/* Schedule date picker */}
      {showSchedulePicker && (
        <div className="flex items-center gap-3 rounded-lg border border-yellow-200 bg-yellow-50 px-4 py-3 dark:bg-yellow-900/20 dark:border-yellow-800">
          <label className="text-xs font-medium text-gray-700 dark:text-gray-300">Publish on:</label>
          <input
            type="datetime-local"
            value={scheduleDate}
            onChange={e => setScheduleDate(e.target.value)}
            min={new Date().toISOString().slice(0, 16)}
            className="rounded-lg border border-gray-300 px-3 py-1.5 text-sm focus:border-brand-500 focus:outline-none focus:ring-1 focus:ring-brand-500 dark:border-gray-700 dark:bg-gray-800 dark:text-white"
          />
          <button
            onClick={() => { if (scheduleDate) scheduleMutation.mutate(new Date(scheduleDate).toISOString()); }}
            disabled={!scheduleDate || scheduleMutation.isPending}
            className="rounded-lg bg-yellow-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-yellow-700 disabled:opacity-50"
          >
            {scheduleMutation.isPending ? 'Scheduling...' : 'Confirm Schedule'}
          </button>
          <button
            onClick={() => { setShowSchedulePicker(false); setScheduleDate(''); }}
            className="text-xs text-gray-500 hover:text-gray-700"
          >
            Cancel
          </button>
        </div>
      )}

      {/* Body: editor on the left, a tabbed review rail on the right. The editor container flips to a
          full-screen fixed overlay in focus mode (single editor instance — no remount, no lost keystrokes). */}
      <div className="flex flex-1 min-h-0 gap-4">
        <div
          className={
            focusMode
              ? 'fixed inset-0 z-40 flex flex-col gap-2 bg-white p-4 dark:bg-gray-950'
              : 'flex flex-1 min-w-0 flex-col min-h-0'
          }
        >
          <div className="flex shrink-0 items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <span className="text-sm font-semibold text-gray-900 dark:text-white">Editor</span>
              {focusMode && <span className="truncate text-xs text-gray-400">{item.title}</span>}
              {saveStatus === 'saving' && <span className="text-xs text-gray-400">Saving…</span>}
              {saveStatus === 'saved' && <span className="text-xs text-green-500">Saved</span>}
              {saveStatus === 'error' && <span className="text-xs text-red-500">Save failed</span>}
            </div>
            <button
              onClick={() => setFocusMode((f) => !f)}
              title={focusMode ? 'Exit full-screen editing' : 'Edit full screen — hides the review panels'}
              className="flex shrink-0 items-center gap-1 rounded-lg border border-gray-300 px-2.5 py-1 text-xs font-medium text-gray-600 hover:bg-gray-100 dark:border-gray-600 dark:text-gray-300 dark:hover:bg-gray-800"
            >
              {focusMode ? (
                <>
                  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M9 9V4.5M9 9H4.5M9 9L3.75 3.75M9 15v4.5M9 15H4.5M9 15l-5.25 5.25M15 9h4.5M15 9V4.5M15 9l5.25-5.25M15 15h4.5M15 15v4.5m0-4.5l5.25 5.25" />
                  </svg>
                  Exit full screen
                </>
              ) : (
                <>
                  <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                    <path strokeLinecap="round" strokeLinejoin="round" d="M3.75 3.75v4.5m0-4.5h4.5m-4.5 0L9 9M20.25 3.75v4.5m0-4.5h-4.5m4.5 0L15 9m5.25 11.25v-4.5m0 4.5h-4.5m4.5 0L15 15M3.75 20.25v-4.5m0 4.5h4.5m-4.5 0L9 15" />
                  </svg>
                  Full screen
                </>
              )}
            </button>
          </div>
          {canListen && <ListenBar key={id} ref={listenRef} contentId={id!} />}
          <div className="flex-1 min-h-0 overflow-hidden">
            <RichTextEditor ref={editorRef} content={editorContent} onChange={handleSave} />
          </div>
        </div>

        {/* Review rail — tabbed so panels don't stack and cut each other off; each tab body scrolls. */}
        {!focusMode && (
          <aside className="flex w-[440px] xl:w-[520px] shrink-0 flex-col min-h-0 rounded-lg border border-gray-200 dark:border-gray-700">
            <div className="flex shrink-0 overflow-x-auto border-b border-gray-200 dark:border-gray-700">
              {tabs.map((t) => {
                const active = t.id === currentTab;
                return (
                  <button
                    key={t.id}
                    onClick={() => setActiveTab(t.id)}
                    className={`flex items-center gap-1.5 whitespace-nowrap px-3 py-2 text-xs font-medium border-b-2 -mb-px transition ${
                      active
                        ? 'border-brand-600 text-brand-700 dark:text-brand-300'
                        : 'border-transparent text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200'
                    }`}
                  >
                    {t.label}
                    {t.badge != null && (
                      <span className={`rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                        t.warn
                          ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/50 dark:text-amber-300'
                          : 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300'
                      }`}>
                        {t.badge}
                      </span>
                    )}
                    {t.badge == null && t.warn && (
                      <span className="h-1.5 w-1.5 rounded-full bg-amber-500" />
                    )}
                  </button>
                );
              })}
            </div>
            <div className="flex-1 min-h-0 overflow-y-auto p-3 space-y-4">
              {currentTab === 'qa' && isChapter && (
                <>
                  <EngineQaPanel metadata={item.metadata} contentId={id!} onReveal={revealInEditor} />
                  <QAReportPanel
                    metadata={item.metadata}
                    contentId={id!}
                    contentTitle={item.title}
                    chapterNumber={item.chapter_number}
                    projectId={item.project_id}
                    userId={userId!}
                    contentText={item.content_text ?? ''}
                    onReveal={revealInEditor}
                  />
                </>
              )}
              {currentTab === 'annotations' && isChapter && (
                <AnnotationsPanel
                  contentId={id!}
                  onReveal={revealInEditor}
                  onPlay={(markId) => listenRef.current?.playMark(markId)}
                  onApplied={(text) => {
                    replacedRef.current = text;
                  }}
                  onHumanize={(text, passage) => {
                    setHumanizerSeed({ text, passage, nonce: Date.now() });
                    setActiveTab('humanize');
                  }}
                />
              )}
              {currentTab === 'characters' && <CharactersPanel contentId={id!} onReveal={revealInEditor} />}
              {currentTab === 'humanize' && (
                <HumanizerPanel
                  contentId={id!}
                  getSelection={() => editorRef.current?.getSelectedText() ?? ''}
                  seed={humanizerSeed}
                  onReplaced={(text) => {
                    replacedRef.current = text;
                  }}
                />
              )}
              {currentTab === 'sources' && <ProvenancePanel contentId={id!} />}
              {currentTab === 'versions' && (
                <VersionHistory
                  contentId={id!}
                  onRestore={() => {
                    queryClient.invalidateQueries({ queryKey: ['content-detail', id] });
                  }}
                />
              )}
            </div>
          </aside>
        )}
      </div>

      <ConfirmDialog
        open={!!pendingStatus}
        onClose={() => setPendingStatus(null)}
        onConfirm={() => {
          if (pendingStatus) statusMutation.mutate(pendingStatus);
          setPendingStatus(null);
        }}
        title="Change Status"
        message={`Are you sure you want to ${pendingStatus === 'rejected' ? 'reject' : pendingStatus === 'approved' ? 'unpublish' : 'unschedule'} "${item.title}"?`}
        confirmLabel="Confirm"
        variant="warning"
      />

      <ConfirmDialog
        open={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={() => deleteMutation.mutate()}
        title="Delete Content"
        message={`Are you sure you want to delete "${item.title}"?`}
        cascadeInfo={versionCount > 0 ? [`${versionCount} version history entries will be deleted`] : undefined}
        confirmLabel="Delete"
        variant="danger"
        loading={deleteMutation.isPending}
      />
    </div>
  );
}

// CR-008 B: surface the engine's per-chapter QA + drift (stored in published_content_v2.metadata by
// CR-005) on the chapter detail page — the old QAReportPanel only reads the n8n last_qa_report field.
// CR-008/009: a "Fix drift" action runs the engine repair op, which edits only the paragraphs the drift concerns.
export function EngineQaPanel({
  metadata,
  contentId,
  onReveal,
}: {
  metadata: Record<string, unknown> | null | undefined;
  contentId: string;
  onReveal?: Reveal;
}) {
  // CR-010 B2: non-blocking Fix Drift + Cancel, shared with the Chapters-table button via the hook —
  // the click queues the engine repair and returns immediately; a background poller refreshes this
  // panel when the new drift scan lands. (Was a blocking while/setTimeout loop.)
  const { state, jobId, queue, cancel, cancelling } = useChapterRepair(contentId, [['content-detail', contentId]]);
  const m = (metadata || {}) as Record<string, unknown>;
  const qa = m.craft_qa as Record<string, number> | null | undefined;
  const drift = m.drift_report as
    | { aligned?: boolean; story_drift?: string[]; character_drift?: string[]; research_gaps?: string[] }
    | null
    | undefined;
  // What the last Fix drift did. A repair is judged against the text it replaced and thrown away if it
  // fixed nothing or broke something, so "nothing changed" is an outcome the author needs to be told.
  const lastRepair = m.last_repair as LastRepairRecord | null | undefined;
  if (!qa && !drift) return null;
  const qaEntries = qa ? Object.entries(qa).filter(([, v]) => typeof v === 'number') : [];
  const qaAvg = qaEntries.length ? qaEntries.reduce((a, [, v]) => a + v, 0) / qaEntries.length : null;
  const story = drift?.story_drift ?? [];
  const chars = drift?.character_drift ?? [];

  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
      <div className="flex items-center gap-3">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white">Engine QA</h3>
        {drift?.aligned != null && (
          <span className={`rounded px-2 py-0.5 text-xs ${drift.aligned
            ? 'bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300'
            : 'bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300'}`}>
            {drift.aligned ? 'Aligned to outline ✓' : 'Drift detected'}
          </span>
        )}
        {qaAvg != null && <span className="text-xs text-gray-500">Craft QA {qaAvg.toFixed(2)}</span>}
        {drift?.aligned === false && (
          <span className="ml-auto inline-flex items-center gap-1">
            <button
              onClick={queue}
              disabled={state === 'queued'}
              title="Fix the drift by editing only the paragraphs it concerns; every other paragraph is left exactly as written. The fix is checked against the original and kept only if it fixes something and breaks nothing. Runs in the background — the panel refreshes when it's done."
              className="rounded border border-amber-400 px-2 py-0.5 text-xs font-medium text-amber-700 hover:bg-amber-50 disabled:opacity-50 dark:border-amber-600 dark:text-amber-300 dark:hover:bg-amber-950"
            >
              {state === 'queued' ? 'Queued — fixing…' : state === 'error' ? 'Retry fix' : 'Fix drift'}
            </button>
            {state === 'queued' && jobId && (
              <button
                onClick={cancel}
                disabled={cancelling}
                title="Cancel this repair job. A queued job is dropped before it runs; a running job stops at its next step. Saved versions are unchanged."
                className="rounded border border-rose-300 px-2 py-0.5 text-xs font-medium text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-700 dark:text-rose-300 dark:hover:bg-rose-950"
              >
                {cancelling ? 'Cancelling…' : 'Cancel'}
              </button>
            )}
          </span>
        )}
      </div>
      {qaEntries.length > 0 && (
        <div className="mt-3 grid grid-cols-2 gap-x-6 gap-y-1 sm:grid-cols-3">
          {qaEntries.map(([k, v]) => (
            <div key={k} className="flex justify-between text-xs">
              <span className="text-gray-500">{k.replace(/_/g, ' ')}</span>
              <span className="text-gray-900 dark:text-gray-200">{v.toFixed(2)}</span>
            </div>
          ))}
        </div>
      )}
      {(story.length > 0 || chars.length > 0) && (
        <div className="mt-3 border-t border-gray-100 pt-2 dark:border-gray-800">
          <p className="text-xs font-medium text-amber-700 dark:text-amber-400">Outstanding drift</p>
          <ul className="mt-1 list-disc pl-4 text-xs text-gray-600 dark:text-gray-400">
            {[...story, ...chars].slice(0, 8).map((d, i) => (
              <li key={i}>
                {d}
                {onReveal && <ShowInChapter quotes={driftQuotes(d)} onReveal={onReveal} />}
              </li>
            ))}
          </ul>
        </div>
      )}
      {lastRepair && state !== 'queued' && <LastRepair r={lastRepair} onReveal={onReveal} />}
    </div>
  );
}

type LastRepairRecord = {
  kept?: boolean;
  verdict?: string;
  at?: string;
  resolved?: string[];
  unresolved?: string[];
  introduced?: string[];
  // The paragraphs Fix drift edited (before is empty for an inserted paragraph), and the findings it
  // left alone because the chapter was already right or the finding could not be fixed locally.
  changes?: { paragraph: number; before: string; after: string }[];
  skipped?: string[];
  // Problems some edits would have caused; those edits were left out and the rest kept.
  dropped?: string[];
};

/**
 * A paragraph before and after a fix, word by word: what the fix took out and what it put in.
 * Words are split on whitespace only, so a hyphenated name ("Taka-Maka" → "Maka-Taka") reads as one
 * word out and one word in, not as three fragments shuffled.
 */
function WordDiff({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => {
    const words = (s: string) => s.split(/(\s+)/).filter((w) => w.length > 0);
    return diffArrays(words(before), words(after)).map((p) => ({ ...p, text: p.value.join('') }));
  }, [before, after]);
  return (
    <p data-testid="repair-diff" className="whitespace-pre-wrap">
      {parts.map((p, i) =>
        p.removed ? (
          <del key={i} className="rounded bg-rose-100 px-0.5 text-rose-800 line-through dark:bg-rose-900/50 dark:text-rose-200">{p.text}</del>
        ) : p.added ? (
          <ins key={i} className="rounded bg-green-100 px-0.5 font-medium text-green-900 no-underline dark:bg-green-900/50 dark:text-green-100">{p.text}</ins>
        ) : (
          <span key={i}>{p.text}</span>
        ),
      )}
    </p>
  );
}

function LastRepair({ r, onReveal }: { r: LastRepairRecord; onReveal?: Reveal }) {
  const when = r.at ? new Date(r.at).toLocaleString() : '';
  const list = (title: string, items?: string[]) =>
    items?.length ? (
      <>
        <p className="mt-1 font-medium">{title}</p>
        <ul className="list-disc pl-4">
          {items.slice(0, 6).map((x, i) => <li key={i}>{x}</li>)}
        </ul>
      </>
    ) : null;
  return (
    <div
      data-testid="last-repair"
      className={`mt-3 rounded border p-2 text-xs ${r.kept
        ? 'border-green-200 bg-green-50 text-green-900 dark:border-green-900 dark:bg-green-950/30 dark:text-green-200'
        : 'border-amber-200 bg-amber-50 text-amber-900 dark:border-amber-900 dark:bg-amber-950/30 dark:text-amber-200'}`}
    >
      <p className="font-medium">
        {r.kept ? 'Last Fix drift was kept' : 'Last Fix drift was not kept — the chapter is unchanged'}
        {when ? <span className="ml-1 font-normal opacity-70">· {when}</span> : null}
      </p>
      {!r.kept && r.verdict && !r.introduced?.length ? <p className="mt-1">{r.verdict.replace(/^ROLLED BACK — /, 'Why: ')}</p> : null}
      {list(r.kept ? 'Fixed' : 'It would have fixed (not applied)', r.resolved)}
      {list('Still open', r.unresolved)}
      {!r.kept ? list('What it would have broken', r.introduced) : null}
      {r.kept ? list('Edits left out (they would have broken something)', r.dropped) : null}
      {list('Left as written', r.skipped)}
      {r.changes?.length ? (
        <details data-testid="last-repair-changes" className="mt-1" open={r.kept}>
          <summary className="cursor-pointer font-medium">
            {r.kept ? 'Paragraphs changed' : 'Paragraphs it would have changed'} ({r.changes.length})
            <span className="ml-1 font-normal opacity-70">— removed words struck out, added words in green</span>
          </summary>
          {r.changes.map((c, i) => (
            <div key={i} className="mt-1 border-l-2 border-gray-300 pl-2 dark:border-gray-600">
              <p className="opacity-70">
                Paragraph {c.paragraph}{c.before ? '' : ' (new paragraph after it)'}
                {r.kept && onReveal && <ShowInChapter quotes={[c.after]} onReveal={onReveal} label="Show in chapter" />}
              </p>
              <WordDiff before={c.before} after={c.after} />
            </div>
          ))}
        </details>
      ) : null}
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const colors: Record<string, string> = {
    published: 'bg-green-100 text-green-700 dark:bg-green-900 dark:text-green-300',
    approved: 'bg-blue-100 text-blue-700 dark:bg-blue-900 dark:text-blue-300',
    draft: 'bg-gray-100 text-gray-600 dark:bg-gray-700 dark:text-gray-300',
    rejected: 'bg-red-100 text-red-700 dark:bg-red-900 dark:text-red-300',
    scheduled: 'bg-yellow-100 text-yellow-700 dark:bg-yellow-900 dark:text-yellow-300',
  };

  return (
    <span className={`rounded-full px-2.5 py-1 text-xs font-medium ${colors[status] || ''}`}>
      {status}
    </span>
  );
}

interface StatusAction {
  label: string;
  status: string;
  className: string;
  needsConfirm?: boolean;
}

function getStatusActions(currentStatus: string): StatusAction[] {
  switch (currentStatus) {
    case 'draft':
      return [
        { label: 'Approve', status: 'approved', className: 'bg-blue-600 text-white hover:bg-blue-700' },
        { label: 'Reject', status: 'rejected', className: 'border border-red-300 text-red-600 hover:bg-red-50 dark:border-red-700 dark:text-red-400', needsConfirm: true },
      ];
    case 'approved':
      return [
        { label: 'Publish', status: 'published', className: 'bg-green-600 text-white hover:bg-green-700' },
        { label: 'Back to Draft', status: 'draft', className: 'border border-gray-300 text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-400' },
      ];
    case 'published':
      return [
        { label: 'Unpublish', status: 'approved', className: 'border border-gray-300 text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-400', needsConfirm: true },
      ];
    case 'rejected':
      return [
        { label: 'Back to Draft', status: 'draft', className: 'border border-gray-300 text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-400' },
      ];
    case 'scheduled':
      return [
        { label: 'Unschedule', status: 'draft', className: 'border border-gray-300 text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-400', needsConfirm: true },
        { label: 'Publish Now', status: 'published', className: 'bg-green-600 text-white hover:bg-green-700' },
      ];
    default:
      return [];
  }
}
