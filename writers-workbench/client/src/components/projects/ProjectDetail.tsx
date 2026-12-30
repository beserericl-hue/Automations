import { useState, useMemo, useRef, useEffect, Fragment } from 'react';
import { useParams, useNavigate, Link, useSearchParams } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { supabase } from '../../config/supabase';
import { useUser } from '../../contexts/UserContext';
import { apiFetch, type ApiEnvelope } from '../../lib/api';
import ExportDialog from '../export/ExportDialog';
import PublishingPanel from '../publishing/PublishingPanel';
import PromotionComposer from '../publishing/PromotionComposer';
import ProjectBlogPosts from '../publishing/ProjectBlogPosts';
import LandingPageComposer from '../publishing/LandingPageComposer';
import ArchiveImageSearch from '../publishing/ArchiveImageSearch';
import ConfirmDialog from '../shared/ConfirmDialog';
import ProjectEditForm from './ProjectEditForm';
import ImageGallery from '../images/ImageGallery';
import SocialMediaPanel from '../social/SocialMediaPanel';
import ResearchRunBox from '../research/ResearchRunBox';
import FormattedReport from '../research/FormattedReport';
import { reportPreview } from '../../lib/research-format';
import OutlineReviseBox from './OutlineReviseBox';
import SeriesBiblePanel, { isSeriesBibleEntry, pickSeriesBible } from './SeriesBiblePanel';
import CostDashboard from '../cost/CostDashboard';
import { startChapterAction, type ChapterAction } from '../../lib/chapterActions';
import { chapterRowProps, useRestoreChapterScroll } from '../../lib/last-chapter';
import { useEngineJobQueue } from '../../hooks/useEngineJobQueue';
import { useChapterRepair } from '../../hooks/useChapterRepair';
import { useImageGenerator } from '../../hooks/useImageGenerator';
import CommandDialog from '../shared/CommandDialog';
import RewriteWithResearchModal from '../content/RewriteWithResearchModal';
import { useToast } from '../../contexts/ToastContext';
import type { WritingProject, PublishedContent, StoryBibleEntry, ResearchReport, GenreConfig, StoryArc, OutlineCharacter, OutlineChapter, ChapterOutline, SubChapter } from '../../types/database';
import { normalizeOutlineChapter } from '../../types/database';
import { useBooks, bookOf, BookHeaderRow, BookEndControls } from './BookDivisions';
import ExportDraftButton from './ExportDraftButton';
import ImportDraftButton from './ImportDraftButton';

const TABS = ['overview', 'outline', 'chapters', 'qa', 'bible', 'art', 'social', 'research', 'cost', 'export', 'publish'] as const;
type Tab = typeof TABS[number];

const tabLabels: Record<Tab, string> = {
  overview: 'Overview',
  outline: 'Outline',
  chapters: 'Chapters',
  qa: 'Q/A',
  bible: 'Story Bible',
  art: 'Art',
  social: 'Promotion',
  research: 'Research',
  cost: 'Cost',
  export: 'Export',
  // Distinct from Export: Export hands you a manuscript to read, Publish hands you the files and
  // the copy Amazon asks for.
  publish: 'Publish',
};

export default function ProjectDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { profile, isImpersonating } = useUser();
  const [searchParams, setSearchParams] = useSearchParams();
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  const [cascadeInfo, setCascadeInfo] = useState<string[]>([]);
  const [exportOpen, setExportOpen] = useState(false);
  const [showEditForm, setShowEditForm] = useState(false);
  const userId = profile?.user_id;

  const activeTab = (searchParams.get('tab') as Tab) || 'overview';
  const setActiveTab = (tab: Tab) => {
    setSearchParams({ tab }, { replace: true });
  };

  // Project data (Sprint 8: routes through impersonation proxy when active)
  const { data: project, isLoading, isError, error } = useQuery({
    queryKey: ['project-detail', id, isImpersonating],
    queryFn: async () => {
      if (isImpersonating) {
        const res = await apiFetch<ApiEnvelope<WritingProject>>(`/api/impersonate/data/projects/${id}`);
        if (!res.data) throw new Error('Project not found');
        return res.data;
      }
      // maybeSingle (not single): a missing/deleted/stale project id returns null instead of throwing
      // "Cannot coerce the result to a single JSON object" — so it lands on the not-found state below.
      const { data, error } = await supabase
        .from('writing_projects_v2')
        .select('*')
        .eq('id', id!)
        .eq('user_id', userId!)
        .is('deleted_at', null)
        .maybeSingle();
      if (error) throw error;
      return (data as WritingProject) ?? null;
    },
    enabled: !!id && !!userId,
  });

  // Chapters
  type ChapterRow = Pick<PublishedContent, 'id' | 'title' | 'chapter_number' | 'status' | 'updated_at'> & { content_text: string | null; metadata?: Record<string, unknown> | null };
  const { data: chapters } = useQuery({
    queryKey: ['project-chapters', id, isImpersonating],
    queryFn: async () => {
      if (isImpersonating) {
        const res = await apiFetch<ApiEnvelope<PublishedContent[]>>(
          `/api/impersonate/data/content?project_id=${encodeURIComponent(id!)}&type=chapter&limit=500`,
        );
        return ((res.data ?? []) as PublishedContent[])
          .map((c) => ({
            id: c.id,
            title: c.title,
            chapter_number: c.chapter_number,
            status: c.status,
            updated_at: c.updated_at,
            content_text: c.content_text ?? null,
            metadata: (c as { metadata?: Record<string, unknown> | null }).metadata ?? null,
          }) as ChapterRow)
          .sort((a, b) => (a.chapter_number ?? 0) - (b.chapter_number ?? 0));
      }
      const { data, error } = await supabase
        .from('published_content_v2')
        .select('id, title, chapter_number, status, content_text, updated_at, metadata')
        .eq('project_id', id!)
        .eq('user_id', userId!)
        .eq('content_type', 'chapter')
        .is('deleted_at', null)
        .order('chapter_number', { ascending: true });
      if (error) throw error;
      return data as ChapterRow[];
    },
    enabled: !!id && !!userId,
  });

  // Per-chapter QA telemetry (CR-005): latest aligned + craft-QA per chapter, for the QA column.
  const { data: qaByChapter } = useQuery({
    queryKey: ['project-chapter-qa', id],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('chapter_qa_v2')
        .select('chapter_number, aligned, craft_qa, created_at')
        .eq('project_id', id!)
        .order('created_at', { ascending: false });
      if (error) throw error;
      const map: Record<number, { aligned: boolean | null; qaAvg: number | null }> = {};
      for (const row of (data ?? []) as Array<{ chapter_number: number; aligned: boolean | null; craft_qa: Record<string, number> | null }>) {
        if (row.chapter_number in map) continue; // ordered newest-first -> first seen is the latest run
        const vals = Object.values(row.craft_qa || {}).filter((v): v is number => typeof v === 'number');
        map[row.chapter_number] = {
          aligned: row.aligned,
          qaAvg: vals.length ? vals.reduce((a, b) => a + b, 0) / vals.length : null,
        };
      }
      return map;
    },
    enabled: !!id && !!userId && !isImpersonating && activeTab === 'chapters',
  });

  // Story Bible entries
  const { data: bibleEntries } = useQuery({
    queryKey: ['project-bible', id, isImpersonating],
    queryFn: async () => {
      if (isImpersonating) {
        const res = await apiFetch<ApiEnvelope<StoryBibleEntry[]>>(`/api/impersonate/data/story-bible/${id}`);
        return res.data ?? [];
      }
      const { data, error } = await supabase
        .from('story_bible_v2')
        .select('*')
        .eq('project_id', id!)
        .eq('user_id', userId!)
        .is('deleted_at', null)
        .order('entry_type')
        .order('name');
      if (error) throw error;
      return data as StoryBibleEntry[];
    },
    enabled: !!id && !!userId && (activeTab === 'bible' || activeTab === 'overview'),
  });

  // Research reports — scoped to THIS project via the research_report_projects_v2 link table (CR-006).
  // Previously this showed ALL of the user's research regardless of project; now each project's
  // Research tab shows only its own reports (unassigned reports live in no project's tab).
  const { data: researchReports } = useQuery({
    queryKey: ['project-research', id, isImpersonating],
    queryFn: async () => {
      if (isImpersonating) {
        const res = await apiFetch<ApiEnvelope<ResearchReport[]>>(
          `/api/impersonate/data/research?project_id=${encodeURIComponent(id!)}&limit=50`,
        );
        return res.data ?? [];
      }
      const { data, error } = await supabase
        .from('research_report_projects_v2')
        .select('research_reports_v2(*)')
        .eq('project_id', id!)
        .eq('user_id', userId!);
      if (error) throw error;
      // PostgREST embeds the many-to-one report as an object, but supabase-js types it as an array;
      // handle both shapes (cast through unknown).
      const linked = (data ?? [])
        .map((row) => {
          const v = (row as unknown as { research_reports_v2: ResearchReport | ResearchReport[] | null })
            .research_reports_v2;
          return Array.isArray(v) ? v[0] : v;
        })
        .filter((r): r is ResearchReport => !!r && !r.deleted_at)
        .sort((a, b) => (b.updated_at ?? '').localeCompare(a.updated_at ?? ''));
      return linked;
    },
    enabled: !!id && !!userId && activeTab === 'research',
  });

  // Genre config for overview tab
  const { data: genreConfig } = useQuery({
    queryKey: ['genre-config', project?.genre_slug],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('genre_config_v2')
        .select('*')
        .eq('genre_slug', project!.genre_slug!)
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data as GenreConfig | null;
    },
    enabled: !!project?.genre_slug && activeTab === 'overview',
  });

  // Story arc for outline tab
  const { data: storyArc } = useQuery({
    queryKey: ['story-arc', project?.outline?.story_arc_name],
    queryFn: async () => {
      const { data, error } = await supabase
        .from('story_arcs_v2')
        .select('*')
        .ilike('name', project!.outline!.story_arc_name!)
        .limit(1)
        .maybeSingle();
      if (error) throw error;
      return data as StoryArc | null;
    },
    enabled: !!project?.outline?.story_arc_name && activeTab === 'outline',
  });

  // Outline version info
  interface OutlineVersionInfo {
    totalVersions: number;
    latestVersion: { version_number: number; created_at: string; revision_note: string | null } | null;
  }
  const { data: outlineVersionInfo } = useQuery({
    queryKey: ['outline-versions-info', id, isImpersonating],
    queryFn: async (): Promise<OutlineVersionInfo> => {
      if (isImpersonating) {
        const res = await apiFetch<ApiEnvelope<OutlineVersionInfo>>(`/api/impersonate/data/outline-versions-info/${id}`);
        return res.data ?? { totalVersions: 0, latestVersion: null };
      }
      const { data, error, count } = await supabase
        .from('outline_versions_v2')
        .select('version_number, created_at, revision_note', { count: 'exact' })
        .eq('project_id', id!)
        .eq('user_id', userId!)
        .order('version_number', { ascending: false })
        .limit(1);
      if (error) throw error;
      return {
        totalVersions: count ?? 0,
        latestVersion: data?.[0] ?? null,
      };
    },
    enabled: !!id && !!userId,
  });

  // Soft delete — also soft-deletes all child content (no orphans).
  // During impersonation, the server proxy performs the same cascade atomically.
  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (isImpersonating) {
        await apiFetch(`/api/impersonate/write/projects/${id}`, { method: 'DELETE' });
        return;
      }
      const now = new Date().toISOString();

      // Soft-delete all child content first (chapters, short stories, etc.)
      await supabase
        .from('published_content_v2')
        .update({ deleted_at: now })
        .eq('project_id', id!)
        .eq('user_id', userId!)
        .is('deleted_at', null);

      // Soft-delete all story bible entries
      await supabase
        .from('story_bible_v2')
        .update({ deleted_at: now })
        .eq('project_id', id!)
        .eq('user_id', userId!)
        .is('deleted_at', null);

      // Soft-delete the project itself
      const { error } = await supabase
        .from('writing_projects_v2')
        .update({ deleted_at: now })
        .eq('id', id!)
        .eq('user_id', userId!);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['projects'] });
      queryClient.invalidateQueries({ queryKey: ['sidebar-projects'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-counts'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-recent'] });
      queryClient.invalidateQueries({ queryKey: ['content-list'] });
      navigate('/projects');
    },
  });

  const handleDeleteClick = async () => {
    const info: string[] = [];
    const { count: chapterCount } = await supabase
      .from('published_content_v2')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', id!)
      .is('deleted_at', null);
    if (chapterCount) info.push(`${chapterCount} content item(s) will be deleted`);

    const { count: bibleCount } = await supabase
      .from('story_bible_v2')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', id!)
      .is('deleted_at', null);
    if (bibleCount) info.push(`${bibleCount} story bible entry/entries will be deleted`);

    const { count: outlineVersionCount } = await supabase
      .from('outline_versions_v2')
      .select('id', { count: 'exact', head: true })
      .eq('project_id', id!);
    if (outlineVersionCount) info.push(`${outlineVersionCount} outline version(s) will be deleted`);

    setCascadeInfo(info);
    setShowDeleteConfirm(true);
  };

  /**
   * Subjects an archive might actually hold pictures of, taken from the book's own premise.
   *
   * The project's CHARACTERS are deliberately excluded. They are invented, and offering "Marcus
   * Tayac" as an archive search would send the author looking for a photograph of someone who does
   * not exist — the same failure as the blog post that invented an author, arrived at from the
   * other direction. What is left is the real places, peoples and institutions the book is set
   * among, which is what a catalogue can answer.
   *
   * Declared above the loading returns: a hook after an early return runs on some renders and not
   * others, and React takes the whole page down for it (error #310).
   */
  const photoSubjects = useMemo(() => {
    const premise = String((project?.outline as { premise?: string } | null | undefined)?.premise ?? '');
    const invented = new Set(
      (bibleEntries ?? [])
        .filter((e) => (e.entry_type ?? '') === 'character')
        .flatMap((e) => String(e.name ?? '').split(/\s+/))
        .map((w) => w.toLowerCase())
        .filter(Boolean),
    );
    const phrases = premise.match(/\b[A-Z][a-z]+(?:\s+[A-Z][a-z]+)*\b/g) ?? [];
    const seen = new Set<string>();
    const out: string[] = [];
    for (const phrase of phrases) {
      const words = phrase.split(/\s+/);
      // A phrase is dropped if ANY of its words names a character: "Marcus Tayac" and the bare
      // "Tayac" alike, since the surname is the character's too.
      if (words.some((w) => invented.has(w.toLowerCase()))) continue;
      if (words.length === 1 && phrase.length < 5) continue;
      const key = phrase.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(phrase);
      if (out.length >= 6) break;
    }
    return out;
  }, [project?.outline, bibleEntries]);

  // Back from a chapter returns to that chapter's row, not to the top of the list. Must stay ABOVE
  // the loading / error / not-found returns below: a hook after an early return is a hook that runs
  // on some renders and not others (guarded by ProjectDetail.loaded.test.tsx).
  useRestoreChapterScroll(!!chapters?.length);

  if (isLoading) {
    return <div className="flex items-center justify-center h-64 text-sm text-gray-500">Loading...</div>;
  }
  if (isError) {
    return <div className="flex items-center justify-center h-64 text-sm text-red-600 dark:text-red-400">Failed to load project: {error?.message}</div>;
  }
  if (!project) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-2">
        <p className="text-sm text-gray-500">Project not found.</p>
        <button onClick={() => navigate('/projects')} className="text-sm text-brand-600">Back to projects</button>
      </div>
    );
  }

  const outline = project.outline;

  const writtenChapters = chapters?.length ?? 0;
  const outlinedChapters = outline?.chapters?.length ?? 0;
  // The engine's Series Bible row gets its own panel; the generic Story Bible list leaves it out.
  const seriesBible = pickSeriesBible(bibleEntries);
  const storyBibleEntries = bibleEntries?.filter((e) => !isSeriesBibleEntry(e));

  // Word count across all chapters
  const totalWords = chapters?.reduce((sum, ch) => {
    if (!ch.content_text) return sum;
    return sum + ch.content_text.split(/\s+/).filter(Boolean).length;
  }, 0) ?? 0;

  return (
    <div className="space-y-4">
      {/* Header */}
      <div>
        <button onClick={() => navigate('/projects')} className="text-xs text-gray-400 hover:text-gray-600 mb-1">&larr; Back to Projects</button>
        <div className="flex items-start justify-between">
          <div>
            <h1 className="text-2xl font-bold text-gray-900 dark:text-white">{project.title}</h1>
            <div className="mt-1 flex flex-wrap items-center gap-3 text-sm text-gray-500">
              {project.genre_slug && <span className="capitalize">{project.genre_slug.replace(/-/g, ' ')}</span>}
              <span>{project.project_type}</span>
              <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600 dark:bg-gray-700 dark:text-gray-300">{project.status}</span>
              {outline?.story_arc_name && <span className="text-xs text-brand-600">Arc: {outline.story_arc_name}</span>}
              <span className="text-xs text-gray-400">Created {new Date(project.created_at).toLocaleDateString()}</span>
              <span className="text-xs text-gray-400">Updated {new Date(project.updated_at).toLocaleString()}</span>
              {outlineVersionInfo && outlineVersionInfo.totalVersions > 0 && (
                <span className="rounded-full bg-indigo-100 px-2 py-0.5 text-[10px] font-medium text-indigo-700 dark:bg-indigo-900 dark:text-indigo-300">
                  v{outlineVersionInfo.totalVersions + 1} ({outlineVersionInfo.totalVersions} revisions)
                </span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setShowEditForm(!showEditForm)}
              className="rounded-lg border border-gray-300 px-3 py-1.5 text-xs text-gray-600 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-400 dark:hover:bg-gray-800"
            >
              {showEditForm ? 'Cancel Edit' : 'Edit'}
            </button>
            <button
              onClick={handleDeleteClick}
              className="rounded-lg border border-red-200 px-3 py-1.5 text-xs text-red-600 hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-950"
            >
              Delete Project
            </button>
          </div>
        </div>
      </div>

      {/* Edit form */}
      {showEditForm && (
        <ProjectEditForm project={project} onClose={() => setShowEditForm(false)} />
      )}

      {/* Tab bar */}
      <div className="border-b border-gray-200 dark:border-gray-700">
        <nav className="flex gap-0 -mb-px overflow-x-auto">
          {TABS.map(tab => (
            <button
              key={tab}
              onClick={() => setActiveTab(tab)}
              className={`px-4 py-2.5 text-sm font-medium whitespace-nowrap border-b-2 transition-colors ${
                activeTab === tab
                  ? 'border-brand-600 text-brand-700 dark:text-brand-300'
                  : 'border-transparent text-gray-500 hover:text-gray-700 hover:border-gray-300 dark:text-gray-400 dark:hover:text-gray-200'
              }`}
            >
              {tabLabels[tab]}
              {tab === 'chapters' && chapters ? ` (${writtenChapters})` : ''}
              {tab === 'bible' && storyBibleEntries ? ` (${storyBibleEntries.length})` : ''}
            </button>
          ))}
        </nav>
      </div>

      {/* Tab content */}
      <div>
        {activeTab === 'overview' && (
          <div className="space-y-6">
            <OverviewTab
              project={project}
              outline={outline}
              writtenChapters={writtenChapters}
              outlinedChapters={outlinedChapters}
              totalWords={totalWords}
              bibleCount={storyBibleEntries?.length ?? 0}
              genreConfig={genreConfig ?? null}
            />
            {bibleEntries && <SeriesBiblePanel entry={seriesBible} outlineChapterCount={outlinedChapters} />}
          </div>
        )}
        {activeTab === 'outline' && <OutlineTab outline={outline} storyArc={storyArc ?? null} projectId={id!} projectTitle={project.title} genreSlug={project.genre_slug} userId={userId!} writtenChapterNumbers={new Set((chapters || []).map(c => c.chapter_number).filter((n): n is number => n != null))} projectUpdatedAt={project.updated_at} outlineVersionInfo={outlineVersionInfo ?? null} />}
        {activeTab === 'chapters' && <ChaptersTab chapters={chapters} qaByChapter={qaByChapter} projectId={id!} projectTitle={project.title} projectType={project.project_type} genreSlug={project.genre_slug} userId={userId!} />}
        {activeTab === 'qa' && <QATab chapters={chapters} qaByChapter={qaByChapter} userId={userId!} />}
        {activeTab === 'bible' && (
          <div className="space-y-6">
            {bibleEntries && <SeriesBiblePanel entry={seriesBible} outlineChapterCount={outlinedChapters} />}
            <BibleTab entries={storyBibleEntries} projectId={id!} />
          </div>
        )}
        {activeTab === 'art' && (
          <ArtTab
            projectId={id!}
            projectTitle={project.title}
            // Drawn from the book itself: its characters and its subject are what an archive would
            // actually hold pictures of. A blank search box is where this stops being used.
            photoSubjects={photoSubjects}
          />
        )}
        {activeTab === 'social' && (
          <SocialTab
            projectId={id!}
            projectTitle={project.title}
            userId={userId}
            // The listing copy lives on the outline under a reserved key the typed shape does not
            // describe, because it is written by the engine rather than by the outline editor.
            marketing={
              ((outline as unknown as Record<string, unknown> | null)?._marketing as {
                hook?: string;
                back_cover?: string;
                blurb?: string;
              }) ?? null
            }
          />
        )}
        {activeTab === 'research' && <ResearchTab reports={researchReports} projectId={id!} userId={userId} />}
        {activeTab === 'cost' && <CostDashboard projectId={id} />}
        {activeTab === 'export' && (
          <ExportTab
            projectId={id!}
            projectTitle={project.title}
            chapters={chapters}
            totalWords={totalWords}
            exportOpen={exportOpen}
            setExportOpen={setExportOpen}
          />
        )}
        {activeTab === 'publish' && <PublishingPanel projectId={id!} userId={userId!} />}
      </div>

      {/* Dialogs */}
      <ConfirmDialog
        open={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={() => deleteMutation.mutate()}
        title="Delete Project"
        message={`Are you sure you want to delete "${project.title}"?`}
        cascadeInfo={cascadeInfo.length > 0 ? cascadeInfo : undefined}
        confirmLabel="Delete Project"
        variant="danger"
        loading={deleteMutation.isPending}
      />
    </div>
  );
}

// ---- Tab components ----

function OverviewTab({
  project,
  outline,
  writtenChapters,
  outlinedChapters,
  totalWords,
  bibleCount,
  genreConfig,
}: {
  project: WritingProject;
  outline: WritingProject['outline'];
  writtenChapters: number;
  outlinedChapters: number;
  totalWords: number;
  bibleCount: number;
  genreConfig: GenreConfig | null;
}) {
  const [genreExpanded, setGenreExpanded] = useState(false);
  const progressPct = outlinedChapters > 0 ? Math.round((writtenChapters / outlinedChapters) * 100) : 0;

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
      {/* Progress */}
      <StatCard label="Chapters Written" value={`${writtenChapters} / ${outlinedChapters}`}>
        <div className="mt-2 h-2 w-full rounded-full bg-gray-200 dark:bg-gray-700">
          <div
            className="h-2 rounded-full bg-brand-600 transition-all"
            style={{ width: `${Math.min(progressPct, 100)}%` }}
          />
        </div>
        <span className="text-xs text-gray-400 mt-1">{progressPct}% complete</span>
      </StatCard>

      <StatCard label="Total Words" value={totalWords.toLocaleString()} />
      <StatCard label="Story Bible Entries" value={String(bibleCount)} />
      <StatCard label="Genre" value={project.genre_slug?.replace(/-/g, ' ') || 'None'} />

      {/* Genre Detail Section */}
      {genreConfig && (
        <div className="md:col-span-2 lg:col-span-4 rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
          <button
            onClick={() => setGenreExpanded(!genreExpanded)}
            className="flex items-center justify-between w-full text-left"
          >
            <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
              Genre: {genreConfig.genre_name}
            </h3>
            <svg
              className={`h-4 w-4 text-gray-400 transition-transform ${genreExpanded ? 'rotate-180' : ''}`}
              fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
            </svg>
          </button>
          <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">{genreConfig.description}</p>
          {genreConfig.keywords.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-1.5">
              {genreConfig.keywords.map((kw, i) => (
                <span key={i} className="rounded-full bg-gray-100 px-2 py-0.5 text-xs text-gray-600 dark:bg-gray-800 dark:text-gray-400">
                  {kw}
                </span>
              ))}
            </div>
          )}
          {genreExpanded && (
            <div className="mt-4 space-y-3 border-t border-gray-100 pt-3 dark:border-gray-700">
              {genreConfig.writing_guidelines && (
                <div>
                  <span className="text-xs font-medium text-gray-500 dark:text-gray-400">Writing Guidelines</span>
                  <p className="mt-1 text-sm text-gray-700 dark:text-gray-300 leading-relaxed whitespace-pre-line">{genreConfig.writing_guidelines}</p>
                </div>
              )}
              {genreConfig.rss_feed_urls.length > 0 && (
                <DetailRow label="RSS Feeds" items={genreConfig.rss_feed_urls} />
              )}
              {genreConfig.source_urls.length > 0 && (
                <DetailRow label="Source URLs" items={genreConfig.source_urls} />
              )}
              {genreConfig.subreddit_names.length > 0 && (
                <DetailRow label="Subreddits" items={genreConfig.subreddit_names} />
              )}
              {genreConfig.goodreads_shelves.length > 0 && (
                <DetailRow label="Goodreads Shelves" items={genreConfig.goodreads_shelves} />
              )}
            </div>
          )}
        </div>
      )}

      {/* Premise */}
      {outline?.premise && (
        <div className="md:col-span-2 lg:col-span-4 rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-2">Premise</h3>
          <p className="text-sm text-gray-700 dark:text-gray-300 leading-relaxed">{outline.premise}</p>
          {outline.themes && outline.themes.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-2">
              {outline.themes.map((theme, i) => (
                <span key={i} className="rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-medium text-brand-700 dark:bg-brand-950 dark:text-brand-300">
                  {theme}
                </span>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Characters summary */}
      {outline?.characters && outline.characters.length > 0 && (
        <div className="md:col-span-2 lg:col-span-4 rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-3">Characters ({outline.characters.length})</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {outline.characters.map((char: OutlineCharacter, i: number) => (
              <div key={i} className="rounded-lg border border-gray-100 p-3 dark:border-gray-700">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-semibold text-gray-900 dark:text-white">{char.name}</span>
                  {char.age && <span className="text-xs text-gray-400">({char.age})</span>}
                </div>
                <span className="text-xs text-brand-600 dark:text-brand-400">{char.role}</span>
                <p className="mt-1 text-xs text-gray-500 leading-relaxed line-clamp-2">{char.description}</p>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

/** Extract sub-chapters from chapter_outline, handling both object and array formats */
function getSubChapters(co: OutlineChapter['chapter_outline']): SubChapter[] {
  if (!co) return [];
  if (Array.isArray(co)) return co;
  if (typeof co === 'object' && 'sub_chapters' in co && Array.isArray(co.sub_chapters)) return co.sub_chapters;
  return [];
}

/** Extract chapter-level metadata from object-format chapter_outline */
function getChapterMeta(co: OutlineChapter['chapter_outline']): ChapterOutline | null {
  if (!co || Array.isArray(co)) return null;
  if (typeof co === 'object' && 'sub_chapters' in co) return co as ChapterOutline;
  return null;
}

function OutlineTab({ outline, storyArc, projectId, projectTitle, genreSlug, userId, writtenChapterNumbers, projectUpdatedAt, outlineVersionInfo }: { outline: WritingProject['outline']; storyArc: StoryArc | null; projectId: string; projectTitle: string; genreSlug: string | null | undefined; userId: string; writtenChapterNumbers: Set<number>; projectUpdatedAt: string; outlineVersionInfo: { totalVersions: number; latestVersion: { version_number: number; created_at: string; revision_note: string | null } | null } | null }) {
  const [bookOverviewOpen, setBookOverviewOpen] = useState(true);
  const [expandedChapters, setExpandedChapters] = useState<Set<number | string>>(new Set());
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogConfig, setDialogConfig] = useState<{ title: string; description: string; sendLabel: string; action: ChapterAction; chapterNumber: number; invalidate: ReadonlyArray<readonly unknown[]> } | null>(null);
  // Queue heavy generation (chapter outline / write / rewrite) so the click returns immediately and
  // the UI is freed to fan out other jobs; results refetch when each engine job completes.
  // Scoped to the project: the keys here are chapter numbers, which repeat across books.
  const jobQueue = useEngineJobQueue(userId, projectId);

  if (!outline?.chapters?.length) {
    return <EmptyState message="No outline yet. Use the chat or Eve to brainstorm one." />;
  }

  // Reconcile engine vs n8n outline field names (chapter_number/beat/arc_point -> number/brief/arc_notes).
  const chapters = outline.chapters.map(normalizeOutlineChapter);

  const toggleChapter = (num: number | string) => {
    setExpandedChapters(prev => {
      const next = new Set(prev);
      if (next.has(num)) next.delete(num);
      else next.add(num);
      return next;
    });
  };

  const expandAll = () => {
    setExpandedChapters(new Set(chapters.map(ch => ch.number)));
  };

  const collapseAll = () => {
    setExpandedChapters(new Set());
  };

  // Book cover art via the /api/images pipeline so it's stored WITH project_id and appears in the Art
  // tab (the old NL-hub path dropped project_id, so covers never showed up in the gallery).
  const coverGen = useImageGenerator();
  const qc = useQueryClient();
  const coverState = coverGen.stateOf('book-cover');
  const coverQueued = coverState === 'submitting' || coverState === 'polling' || coverState === 'saving';
  const coverError = coverState === 'error';
  const [coverModalOpen, setCoverModalOpen] = useState(false);
  const [coverPrompt, setCoverPrompt] = useState('');
  const defaultCoverPrompt = () => {
    const premise = (outline.premise || '').trim();
    return `Professional book cover illustration for ${genreSlug ? `a ${genreSlug.replace(/-/g, ' ')} ` : ''}novel titled "${projectTitle}". `
      + (premise ? `Capture this premise: ${premise}. ` : '')
      + 'Cinematic, evocative. No text, no lettering, no title overlay.';
  };

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap justify-end gap-2">
        <ExportDraftButton projectId={projectId} part="outline" />
        <ExportDraftButton projectId={projectId} part="outline-bible" />
      </div>
      {/* Book-level outline overview */}
      {(outline.premise || outline.characters?.length || outline.themes?.length) && (
        <div className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
          <button
            onClick={() => setBookOverviewOpen(!bookOverviewOpen)}
            className="flex items-center justify-between w-full text-left"
          >
            <div>
              <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
                Book Overview
                {outline.story_arc_name && (
                  <span className="ml-2 text-xs font-normal text-brand-600 dark:text-brand-400">
                    Arc: {outline.story_arc_name}
                  </span>
                )}
              </h3>
              <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-gray-400">
                <span>Last updated: {new Date(projectUpdatedAt).toLocaleString()}</span>
                {outlineVersionInfo && outlineVersionInfo.totalVersions > 0 && (
                  <>
                    <span>|</span>
                    <span>Version {outlineVersionInfo.totalVersions + 1}</span>
                    <span>|</span>
                    <span>{outlineVersionInfo.totalVersions} prior revisions</span>
                  </>
                )}
              </div>
            </div>
            {storyArc && (
              <p className="mt-1 text-sm text-gray-600 dark:text-gray-400">{storyArc.description}</p>
            )}
            <svg
              className={`h-4 w-4 text-gray-400 transition-transform ${bookOverviewOpen ? 'rotate-180' : ''}`}
              fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
            >
              <path strokeLinecap="round" strokeLinejoin="round" d="M19 9l-7 7-7-7" />
            </svg>
          </button>

          {bookOverviewOpen && (
            <div className="mt-3 space-y-4">
              {/* Generate Cover Art — queues a media.cover-art job built from the book premise. The result
                  lands in the Art gallery; generate as many as you like and pick one when publishing. */}
              <div className="flex flex-wrap items-center gap-2">
                <button
                  disabled={coverQueued}
                  onClick={() => { setCoverPrompt(defaultCoverPrompt()); setCoverModalOpen(true); }}
                  className="rounded-lg px-3 py-1.5 text-xs font-medium border border-fuchsia-300 text-fuchsia-700 hover:bg-fuchsia-50 dark:border-fuchsia-700 dark:text-fuchsia-400 dark:hover:bg-fuchsia-950 disabled:opacity-60 whitespace-nowrap"
                  title="Generate book cover art. Opens a prompt you can edit; the result is added to the Art gallery."
                >
                  {coverQueued ? 'Generating…' : coverError ? 'Retry cover art' : coverState === 'done' ? 'Cover ✓' : 'Generate Cover Art'}
                </button>
                <span className="text-[11px] text-gray-400">Adds to the Art gallery — generate as many as you like; pick one when you publish.</span>
              </div>

              {/* Cover-art prompt modal — lets the user edit the image prompt before generating. */}
              {coverModalOpen && (
                <div
                  className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4"
                  onClick={() => setCoverModalOpen(false)}
                >
                  <div
                    className="w-full max-w-lg rounded-lg bg-white dark:bg-gray-900 p-5 shadow-xl"
                    onClick={(e) => e.stopPropagation()}
                  >
                    <h3 className="text-base font-semibold text-gray-900 dark:text-white">Generate cover art</h3>
                    <p className="mt-1 text-xs text-gray-500 dark:text-gray-400">
                      Edit the image prompt, then generate. The result is added to the Art gallery.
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
                        disabled={coverQueued || !coverPrompt.trim()}
                        onClick={async () => {
                          const ok = await coverGen.generate('book-cover', {
                            prompt: coverPrompt.trim(), projectId, genreSlug: genreSlug || undefined,
                            title: projectTitle, imageType: 'cover_art',
                          });
                          if (ok) void qc.invalidateQueries({ queryKey: ['generated-images'] });
                          setCoverModalOpen(false);
                        }}
                        className="rounded-lg bg-brand-600 px-3 py-1.5 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50"
                      >
                        {coverQueued ? 'Generating…' : 'Generate'}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {outline.premise && (
                <div>
                  <span className="text-xs font-medium text-gray-500 dark:text-gray-400">Premise</span>
                  <p className="mt-1 text-sm text-gray-700 dark:text-gray-300 leading-relaxed">{outline.premise}</p>
                </div>
              )}

              {outline.themes && outline.themes.length > 0 && (
                <div>
                  <span className="text-xs font-medium text-gray-500 dark:text-gray-400">Themes</span>
                  <div className="mt-1 flex flex-wrap gap-2">
                    {outline.themes.map((theme, i) => (
                      <span key={i} className="rounded-full bg-brand-50 px-2.5 py-0.5 text-xs font-medium text-brand-700 dark:bg-brand-950 dark:text-brand-300">
                        {theme}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              {outline.characters && outline.characters.length > 0 && (
                <div>
                  <span className="text-xs font-medium text-gray-500 dark:text-gray-400">Characters ({outline.characters.length})</span>
                  <div className="mt-2 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
                    {outline.characters.map((char: OutlineCharacter, i: number) => (
                      <div key={i} className="rounded-lg border border-gray-100 p-3 dark:border-gray-700">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-semibold text-gray-900 dark:text-white">{char.name}</span>
                          {char.age && <span className="text-xs text-gray-400">({char.age})</span>}
                        </div>
                        <span className="text-xs text-brand-600 dark:text-brand-400">{char.role}</span>
                        <p className="mt-1 text-xs text-gray-500 leading-relaxed line-clamp-2">{char.description}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}
        </div>
      )}

      {/* Project-level revision: the whole outline, from a free-text directive (brainstorm.revise-outline). */}
      <OutlineReviseBox projectId={projectId} chapterCount={chapters.length} />

      {/* Chapter list with expand/collapse controls + version info */}
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white">
            Chapters ({chapters.length})
          </h3>
          <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[10px] text-gray-400">
            <span>Outline updated: {new Date(projectUpdatedAt).toLocaleString()}</span>
            {outlineVersionInfo && outlineVersionInfo.totalVersions > 0 && (
              <span className="rounded-full bg-indigo-100 px-1.5 py-0.5 font-medium text-indigo-700 dark:bg-indigo-900 dark:text-indigo-300">
                v{outlineVersionInfo.totalVersions + 1}
              </span>
            )}
            {outlineVersionInfo && outlineVersionInfo.totalVersions > 0 && (
              <span>{outlineVersionInfo.totalVersions} prior revision{outlineVersionInfo.totalVersions !== 1 ? 's' : ''}</span>
            )}
          </div>
        </div>
        <div className="flex gap-2">
          <button onClick={expandAll} className="text-xs text-brand-600 hover:text-brand-700 dark:text-brand-400">
            Expand all
          </button>
          <span className="text-xs text-gray-300">|</span>
          <button onClick={collapseAll} className="text-xs text-brand-600 hover:text-brand-700 dark:text-brand-400">
            Collapse all
          </button>
        </div>
      </div>

      {chapters.map((ch: OutlineChapter, i: number) => {
        const isExpanded = expandedChapters.has(ch.number);
        // chapter_outline can be an object with sub_chapters or a legacy array
        const subChapters = getSubChapters(ch.chapter_outline);
        const chapterMeta = getChapterMeta(ch.chapter_outline);
        const hasOutline = subChapters.length > 0;

        // Determine chapter label for webhook commands
        const chapterLabel = typeof ch.number === 'string'
          ? ch.number.toLowerCase()
          : ch.number === 0 ? 'prologue' : `chapter ${ch.number}`;
        const chapterNum = typeof ch.number === 'number' ? ch.number : null;
        const isWritten = chapterNum !== null && writtenChapterNumbers.has(chapterNum);
        const actionKey = `${ch.number}`;
        const outlineState = jobQueue.stateOf(`${actionKey}:outline`);
        const writeState = jobQueue.stateOf(`${actionKey}:write`);
        const outlineQueued = outlineState != null;
        const outlineError = outlineState === 'error';
        const writeQueued = writeState != null;
        const writeError = writeState === 'error';


        return (
          <div key={i} className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
            <div className="flex items-start gap-2">
              <span className="text-xs font-bold text-gray-400 w-12 shrink-0 pt-0.5">
                {typeof ch.number === 'string' ? ch.number : ch.number === 0 ? 'Prologue' : `Ch ${ch.number}`}
              </span>
              <div className="flex-1 min-w-0">
                {hasOutline ? (
                  <button
                    onClick={() => toggleChapter(ch.number)}
                    className="flex items-center gap-1.5 text-left group"
                  >
                    <svg
                      className={`h-3.5 w-3.5 text-gray-400 transition-transform shrink-0 ${isExpanded ? 'rotate-90' : ''}`}
                      fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
                    >
                      <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                    </svg>
                    <span className="text-sm font-medium text-brand-700 group-hover:text-brand-800 dark:text-brand-300 dark:group-hover:text-brand-200">
                      {ch.title}
                    </span>
                    <span className="text-[10px] text-gray-400">({subChapters.length} sections)</span>
                  </button>
                ) : (
                  <span className="text-sm font-medium text-gray-900 dark:text-white">{ch.title}</span>
                )}
                <p className="mt-1 text-sm text-gray-600 dark:text-gray-400 leading-relaxed">{ch.brief}</p>
              </div>

              {/* Action buttons — Outline (create/rewrite) + Write/Rewrite chapter */}
              <div className="flex gap-1.5 shrink-0">
                {/* Outline button — always available: creates or rewrites the chapter outline */}
                <button
                  disabled={outlineQueued}
                  onClick={() => {
                    setDialogConfig({
                      title: hasOutline ? `Re-outline ${chapterLabel}` : `Create outline for ${chapterLabel}`,
                      description: `${hasOutline ? 'Rewrite' : 'Create'} a detailed sub-chapter outline for "${ch.title}" with scenes, arc beats, and character assignments.`,
                      sendLabel: hasOutline ? 'Re-outline' : 'Create Outline',
                      action: 'outline',
                      chapterNumber: Number(ch.chapter_number),
                      invalidate: [['project-detail', projectId], ['outline-versions-info', projectId]],
                    });
                    setPendingAction(`${actionKey}:outline`);
                    setDialogOpen(true);
                  }}
                  className="rounded border border-indigo-300 px-2 py-1 text-[10px] font-medium text-indigo-600 hover:bg-indigo-50 dark:border-indigo-700 dark:text-indigo-400 dark:hover:bg-indigo-950 disabled:opacity-50"
                  title={hasOutline ? 'Rewrite the chapter outline (sub-chapters, scenes, arc beats) — queues in the background' : 'Create a detailed chapter outline with sub-chapters — queues in the background'}
                >
                  {outlineQueued ? (outlineError ? 'Retry outline' : 'Queued…') : hasOutline ? 'Re-outline' : 'Outline'}
                </button>

                {/* Write/Rewrite button — only when outline exists */}
                {hasOutline && (
                  <button
                    disabled={writeQueued}
                    onClick={() => {
                      setDialogConfig({
                        title: isWritten ? `Rewrite ${chapterLabel}` : `Write ${chapterLabel}`,
                        description: `${isWritten ? 'Rewrite' : 'Write'} "${ch.title}" based on its chapter outline and the book outline.`,
                        sendLabel: isWritten ? 'Rewrite Chapter' : 'Write Chapter',
                        action: isWritten ? 'rewrite' : 'write',
                        chapterNumber: Number(ch.chapter_number),
                        invalidate: [['project-chapters', projectId], ['project-chapter-qa', projectId], ['project-detail', projectId]],
                      });
                      setPendingAction(`${actionKey}:write`);
                      setDialogOpen(true);
                    }}
                    className="rounded border border-green-300 px-2 py-1 text-[10px] font-medium text-green-600 hover:bg-green-50 dark:border-green-700 dark:text-green-400 dark:hover:bg-green-950 disabled:opacity-50"
                    title={isWritten ? 'Rewrite this chapter (replaces existing content) — queues in the background' : 'Write this chapter based on its outline — queues in the background'}
                  >
                    {writeQueued ? (writeError ? 'Retry' : 'Queued…') : isWritten ? 'Rewrite' : 'Write'}
                  </button>
                )}
              </div>
            </div>

            {/* Expanded chapter outline */}
            {isExpanded && hasOutline && (
              <div className="mt-3 ml-14 space-y-3 border-t border-gray-100 pt-3 dark:border-gray-700">
                {chapterMeta && (
                  <div className="space-y-1 mb-2">
                    <div className="flex flex-wrap items-center gap-2">
                      {chapterMeta.chapter_story_arc && (
                        <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[10px] font-medium text-indigo-600 dark:bg-indigo-950 dark:text-indigo-300">
                          Arc: {chapterMeta.chapter_story_arc}
                        </span>
                      )}
                      {chapterMeta.book_arc_beat && (
                        <span className="rounded-full bg-purple-50 px-2 py-0.5 text-[10px] font-medium text-purple-600 dark:bg-purple-950 dark:text-purple-300">
                          {chapterMeta.book_arc_beat}
                        </span>
                      )}
                      <span className="text-[10px] text-gray-400">{subChapters.length} sub-chapters</span>
                    </div>
                    <div className="flex flex-wrap items-center gap-2 text-[10px] text-gray-400">
                      {chapterMeta.created_at && (
                        <span>Created: {new Date(chapterMeta.created_at).toLocaleString()}</span>
                      )}
                      {chapterMeta.updated_at && (
                        <span>Updated: {new Date(chapterMeta.updated_at).toLocaleString()}</span>
                      )}
                      {chapterMeta.version && (
                        <span className="rounded-full bg-indigo-100 px-1.5 py-0.5 font-medium text-indigo-700 dark:bg-indigo-900 dark:text-indigo-300">
                          v{chapterMeta.version}
                        </span>
                      )}
                      {!chapterMeta.created_at && !chapterMeta.updated_at && (
                        <span className="italic">Outline date not recorded — re-outline to add timestamps</span>
                      )}
                    </div>
                  </div>
                )}
                {subChapters.map((sub: SubChapter, j: number) => (
                  <div key={j} className="rounded-lg bg-gray-50 p-3 dark:bg-gray-800">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="text-xs font-bold text-gray-500">{sub.number ?? sub.section_number ?? j + 1}.</span>
                      <span className="text-sm font-medium text-gray-900 dark:text-white">{sub.title}</span>
                      {sub.arc_beat && (
                        <span className="rounded-full bg-purple-50 px-2 py-0.5 text-[10px] font-medium text-purple-600 dark:bg-purple-950 dark:text-purple-300">
                          {sub.arc_beat}
                        </span>
                      )}
                      {sub.setting && (
                        <span className="rounded-full bg-amber-50 px-2 py-0.5 text-[10px] font-medium text-amber-600 dark:bg-amber-950 dark:text-amber-300">
                          {sub.setting}
                        </span>
                      )}
                    </div>
                    <p className="mt-1 text-xs text-gray-600 dark:text-gray-400 leading-relaxed">{sub.brief}</p>
                    {sub.characters && sub.characters.length > 0 && (
                      <div className="mt-2 flex flex-wrap gap-1">
                        {sub.characters.map((name, k) => (
                          <span key={k} className="rounded-full bg-gray-200 px-2 py-0.5 text-[10px] text-gray-600 dark:bg-gray-700 dark:text-gray-400">
                            {name}
                          </span>
                        ))}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>
        );
      })}

      {/* Command dialog for outline/write actions */}
      {dialogConfig && (
        <CommandDialog
          open={dialogOpen}
          onClose={() => { setDialogOpen(false); setPendingAction(null); }}
          onSend={(notes) => {
            setDialogOpen(false);
            const { action, chapterNumber } = dialogConfig;
            const key = pendingAction;
            const invalidate = dialogConfig.invalidate as unknown[][];
            setPendingAction(null);
            // Queue and return immediately — the job runs in the background, the row shows "Queued…",
            // and the relevant queries refetch when the engine job completes. Sent by id, with the
            // author's notes as notes, not as a sentence for the chat router to reparse.
            if (key) void jobQueue.run(key, () => startChapterAction(projectId, chapterNumber, action, notes), invalidate);
          }}
          title={dialogConfig.title}
          description={dialogConfig.description}
          sendLabel={dialogConfig.sendLabel}
        />
      )}
    </div>
  );
}

// CR-005 per-chapter drift/QA badge: aligned-to-outline indicator + craft-QA score.
function ChapterQaBadge({ qa }: { qa?: { aligned: boolean | null; qaAvg: number | null } }) {
  if (!qa) return <span className="text-xs text-gray-300 dark:text-gray-600">—</span>;
  const score = qa.qaAvg != null ? qa.qaAvg.toFixed(2) : null;
  if (qa.aligned === false) {
    return (
      <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs bg-amber-100 text-amber-800 dark:bg-amber-900/40 dark:text-amber-300" title="Drifts from the outline/roster (latest QA run)">
        drift{score ? ` · ${score}` : ''}
      </span>
    );
  }
  if (qa.aligned === true) {
    return (
      <span className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs bg-green-100 text-green-800 dark:bg-green-900/40 dark:text-green-300" title="Aligned to the outline/roster (latest QA run)">
        ✓{score ? ` ${score}` : ''}
      </span>
    );
  }
  return <span className="text-xs text-gray-500">{score ?? '—'}</span>;
}

// CR-008/009: per-row "Fix Drift" — runs the engine repair op (edits only the paragraphs the drift
// concerns). NON-BLOCKING: the click only QUEUES the job (returns immediately as "Queued"),
// so the user can fan out fix-drift jobs across many chapters at once. A background poller watches the
// engine job and, when it finishes, refetches project-chapter-qa + project-chapters so this row's QA
// badge flips to ✓ on its own. Same engine action the ContentDetail EngineQaPanel exposes.
function ChapterFixDriftButton({ contentId, projectId }: { contentId: string; projectId: string }) {
  // Non-blocking engine repair + Cancel, shared with the ContentDetail Engine-QA panel (CR-010 B2).
  const { state, jobId, queue, cancel, cancelling } = useChapterRepair(contentId, [
    ['project-chapter-qa', projectId],
    ['project-chapters', projectId],
  ]);

  return (
    <span className="inline-flex items-center gap-1">
      <button
        disabled={state === 'queued'}
        onClick={queue}
        title="Fix the drift by editing only the paragraphs it concerns; every other paragraph is left exactly as written, and the fix is kept only if it fixes something and breaks nothing. Runs in the background — you can queue more chapters while it works."
        className="rounded-lg px-3 py-1.5 text-xs font-medium border border-amber-300 text-amber-700 hover:bg-amber-50 dark:border-amber-700 dark:text-amber-400 dark:hover:bg-amber-950 disabled:opacity-60 whitespace-nowrap"
      >
        {state === 'queued' ? 'Queued — fixing…' : state === 'error' ? 'Retry fix' : 'Fix Drift'}
      </button>
      {state === 'queued' && jobId && (
        <button
          disabled={cancelling}
          onClick={cancel}
          title="Cancel this repair job. A queued job is dropped before it runs; a running job stops at its next step. The chapter's saved versions are unchanged."
          className="rounded-lg px-2 py-1.5 text-xs font-medium border border-rose-300 text-rose-700 hover:bg-rose-50 dark:border-rose-700 dark:text-rose-400 dark:hover:bg-rose-950 disabled:opacity-60 whitespace-nowrap"
        >
          {cancelling ? 'Cancelling…' : 'Cancel'}
        </button>
      )}
    </span>
  );
}

type QaJob = { chapter_number: number; status: 'in_progress' | 'complete' | 'error'; error: string | null };

/** Where each chapter's latest Q/A run stands, polled while any is running, so an import's Q/A is visible. */
function useChapterQaJobs(projectId: string) {
  const qc = useQueryClient();
  const { data } = useQuery({
    queryKey: ['project-qa-jobs', projectId],
    queryFn: async () => {
      const since = new Date(Date.now() - 24 * 3600 * 1000).toISOString();
      const { data: rows } = await supabase
        .from('engine_job_runs')
        .select('chapter_number, status, error, created_at')
        .eq('project_id', projectId)
        .eq('op', 'qa')
        .gte('created_at', since)
        .order('created_at', { ascending: false })
        .limit(500);
      const latest: Record<number, QaJob> = {};
      for (const r of (rows ?? []) as QaJob[]) if (r.chapter_number != null && !(r.chapter_number in latest)) latest[r.chapter_number] = r;
      return latest;
    },
    refetchInterval: (q) => (Object.values(q.state.data ?? {}).some((j) => j.status === 'in_progress') ? 4000 : false),
  });
  const running = Object.values(data ?? {}).filter((j) => j.status === 'in_progress').length;
  const before = useRef(0);
  useEffect(() => {
    // The last run just finished: pull in the scores and reports it saved.
    if (before.current > 0 && running === 0) {
      void qc.invalidateQueries({ queryKey: ['project-chapter-qa', projectId] });
      void qc.invalidateQueries({ queryKey: ['project-chapters', projectId] });
    }
    before.current = running;
  }, [running, projectId, qc]);
  return { jobs: data ?? {}, running };
}

function QaJobTag({ job }: { job?: QaJob }) {
  if (!job) return null;
  if (job.status === 'in_progress') return <span data-testid="qa-running" className="block text-xs text-blue-600 dark:text-blue-400 animate-pulse">Q/A running…</span>;
  if (job.status === 'error') return <span className="block text-xs text-red-600" title={job.error ?? ''}>Q/A failed</span>;
  return <span className="block text-xs text-gray-500 dark:text-gray-400">Q/A done</span>;
}

function ChaptersTab({
  chapters,
  qaByChapter,
  projectId,
  projectTitle,
  projectType,
  genreSlug,
  userId,
}: {
  chapters: (Pick<PublishedContent, 'id' | 'title' | 'chapter_number' | 'status' | 'updated_at'> & { content_text: string | null })[] | undefined;
  qaByChapter?: Record<number, { aligned: boolean | null; qaAvg: number | null }>;
  projectId: string;
  projectTitle: string;
  projectType: string | null | undefined;
  genreSlug: string | null | undefined;
  userId: string;
}) {
  const [pendingAction, setPendingAction] = useState<string | null>(null);
  const [dialogOpen, setDialogOpen] = useState(false);
  const [dialogConfig, setDialogConfig] = useState<{ title: string; description: string; sendLabel: string; action: ChapterAction; chapterNumber: number; invalidate: ReadonlyArray<readonly unknown[]> } | null>(null);
  // Queue chapter rewrites so the click returns immediately; results refetch when the job completes.
  const jobQueue = useEngineJobQueue(userId, projectId);
  // Per-chapter artwork generation → generated_images_v2 (image_type=chapter_art, associated with the
  // project so it appears in the Art tab). Reuses the proven /api/images pipeline.
  const artGen = useImageGenerator();
  const qc = useQueryClient();
  const { addToast } = useToast();
  const [rewriteResearchTarget, setRewriteResearchTarget] = useState<{
    id: string;
    label: string;
  } | null>(null);
  const { books } = useBooks(projectId);
  const { jobs: qaJobs, running: qaRunning } = useChapterQaJobs(projectId);

  if (!chapters?.length) {
    return (
      <div className="space-y-2">
        <div className="flex justify-end">
          <ImportDraftButton projectId={projectId} />
        </div>
        <EmptyState message="No chapters written yet. Use the chat or Eve to write your first chapter, or import an edited draft." />
      </div>
    );
  }

  return (
    <div className="space-y-2">
    <div className="flex items-center justify-end gap-3">
      {qaRunning > 0 && (
        <span data-testid="qa-running-banner" className="text-xs text-blue-600 dark:text-blue-400">
          Q/A running on {qaRunning} chapter{qaRunning === 1 ? '' : 's'}; this list updates as each finishes.
        </span>
      )}
      <ImportDraftButton projectId={projectId} />
      <ExportDraftButton projectId={projectId} part="manuscript" books={books} />
    </div>
    <div className="rounded-lg border border-gray-200 bg-white dark:border-gray-800 dark:bg-gray-900 overflow-hidden">
      <table className="w-full">
        <thead>
          <tr className="border-b border-gray-200 bg-gray-50 dark:border-gray-700 dark:bg-gray-800">
            <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400 w-16">#</th>
            <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">Title</th>
            <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">Words</th>
            <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400" title="Drift QA (CR-005): aligned to the outline/roster + craft-QA score">QA</th>
            <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">Status</th>
            <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400">Updated</th>
            <th className="px-4 py-3 text-left text-xs font-medium uppercase tracking-wider text-gray-500 dark:text-gray-400 w-72">Actions</th>
          </tr>
        </thead>
        <tbody className="divide-y divide-gray-100 dark:divide-gray-800">
          {chapters.map((ch, i) => {
            const wordCount = ch.content_text?.split(/\s+/).filter(Boolean).length ?? 0;
            const prevId = i > 0 ? chapters[i - 1].id : null;
            const nextId = i < chapters.length - 1 ? chapters[i + 1].id : null;
            const chapterLabel = ch.chapter_number === 0 ? 'prologue'
              : ch.chapter_number === 999 ? 'epilogue'
              : ch.chapter_number != null ? `chapter ${ch.chapter_number}` : ch.title;
            const chapterDisplay = ch.chapter_number === 0 ? 'Prologue'
              : ch.chapter_number === 999 ? 'Epilogue'
              : ch.chapter_number != null ? String(ch.chapter_number) : '\u2014';
            const actionKey = ch.id;
            const rewriteState = jobQueue.stateOf(actionKey);
            const rewriteQueued = rewriteState != null;
            const rewriteError = rewriteState === 'error';
            const hasDrift = ch.chapter_number != null && qaByChapter?.[ch.chapter_number]?.aligned === false;
            const thisBook = bookOf(books, ch.chapter_number);
            const startsBook = thisBook && bookOf(books, chapters[i - 1]?.chapter_number)?.index !== thisBook.index;
            return (
              <Fragment key={ch.id}>
              {startsBook && thisBook && <BookHeaderRow book={thisBook} total={books.length} colSpan={7} projectId={projectId} />}
              <tr {...chapterRowProps(ch.id)} className="hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors">
                <td className="px-4 py-3 text-sm text-gray-500">
                  {chapterDisplay}
                </td>
                <td className="px-4 py-3">
                  <Link to={`/content/${ch.id}`} className="text-sm font-medium text-brand-700 hover:underline dark:text-brand-300">
                    {ch.title}
                  </Link>
                  <div className="flex gap-2 mt-1">
                    {prevId && <Link to={`/content/${prevId}`} className="text-[10px] text-gray-400 hover:text-gray-600">&larr; prev</Link>}
                    {nextId && <Link to={`/content/${nextId}`} className="text-[10px] text-gray-400 hover:text-gray-600">next &rarr;</Link>}
                  </div>
                </td>
                <td className="px-4 py-3 text-sm text-gray-500">{wordCount.toLocaleString()}</td>
                <td className="px-4 py-3">{ch.chapter_number != null && qaJobs[ch.chapter_number]?.status === 'in_progress' ? null : <ChapterQaBadge qa={ch.chapter_number != null ? qaByChapter?.[ch.chapter_number] : undefined} />}<QaJobTag job={ch.chapter_number != null ? qaJobs[ch.chapter_number] : undefined} /></td>
                <td className="px-4 py-3">
                  <StatusBadge status={ch.status} />
                </td>
                <td className="px-4 py-3 text-sm text-gray-400">{new Date(ch.updated_at).toLocaleDateString()}</td>
                <td className="px-4 py-3">
                  <div className="flex gap-1.5">
                    {hasDrift && <ChapterFixDriftButton contentId={ch.id} projectId={projectId} />}
                    <button
                      disabled={rewriteQueued}
                      onClick={() => {
                        setDialogConfig({
                          title: `Rewrite ${chapterLabel}`,
                          description: `Rewrite "${ch.title}" based on the chapter outline and book outline.`,
                          sendLabel: 'Rewrite Chapter',
                          action: 'rewrite',
                          chapterNumber: Number(ch.chapter_number),
                          invalidate: [['project-chapters', projectId], ['project-chapter-qa', projectId], ['project-detail', projectId]],
                        });
                        setPendingAction(actionKey);
                        setDialogOpen(true);
                      }}
                      className="rounded-lg px-3 py-1.5 text-xs font-medium border border-green-300 text-green-700 hover:bg-green-50 dark:border-green-700 dark:text-green-400 dark:hover:bg-green-950 disabled:opacity-50 whitespace-nowrap"
                      title="Rewrite this chapter from the outline — queues in the background"
                    >
                      {rewriteQueued ? (rewriteError ? 'Retry' : 'Queued…') : 'Rewrite'}
                    </button>
                    <button
                      disabled={rewriteQueued}
                      onClick={() =>
                        setRewriteResearchTarget({
                          id: ch.id,
                          label:
                            ch.chapter_number === 0
                              ? 'Prologue'
                              : ch.chapter_number === 999
                                ? 'Epilogue'
                                : ch.chapter_number != null
                                  ? `Chapter ${ch.chapter_number}`
                                  : ch.title || 'Chapter',
                        })
                      }
                      className="rounded-lg px-3 py-1.5 text-xs font-medium border border-purple-300 text-purple-700 hover:bg-purple-50 dark:border-purple-700 dark:text-purple-400 dark:hover:bg-purple-950 disabled:opacity-50 whitespace-nowrap"
                      title="Rewrite this chapter grounded in real research"
                    >
                      Rewrite with research
                    </button>
                    {(() => {
                      const artKey = `chapter-art-${ch.id}`;
                      const st = artGen.stateOf(artKey);
                      const busy = st === 'submitting' || st === 'polling' || st === 'saving';
                      const label = busy ? 'Generating…' : st === 'done' ? 'Art ✓' : st === 'error' ? 'Retry art' : 'Generate Art';
                      const scene = (ch.content_text || '').replace(/\s+/g, ' ').slice(0, 400);
                      const prompt = `Illustration for ${genreSlug ? `a ${genreSlug.replace(/-/g, ' ')} ` : ''}novel chapter titled "${ch.title}". `
                        + (scene ? `Depict a dramatic scene capturing this chapter: ${scene}. ` : `A dramatic scene capturing the mood of this chapter. `)
                        + 'Cinematic, atmospheric. No text, no lettering, no title overlay.';
                      return (
                        <button
                          disabled={busy}
                          onClick={async () => {
                            const ok = await artGen.generate(artKey, {
                              prompt,
                              projectId,
                              genreSlug: genreSlug || undefined,
                              title: `${projectTitle} — ${ch.title}`,
                              imageType: 'chapter_art',
                              metadata: { chapter_number: ch.chapter_number, chapter_title: ch.title, content_id: ch.id },
                            });
                            if (ok) void qc.invalidateQueries({ queryKey: ['generated-images'] });
                          }}
                          className="rounded-lg px-3 py-1.5 text-xs font-medium border border-indigo-300 text-indigo-700 hover:bg-indigo-50 dark:border-indigo-700 dark:text-indigo-400 dark:hover:bg-indigo-950 disabled:opacity-50 whitespace-nowrap"
                          title="Generate cover art for this chapter — added to the Art gallery"
                        >
                          {label}
                        </button>
                      );
                    })()}
                  </div>
                  {thisBook && ch.chapter_number != null && (
                    <div className="mt-1.5">
                      <BookEndControls
                        projectId={projectId}
                        chapterNumber={ch.chapter_number}
                        books={books}
                        userId={userId}
                        trackJob={jobQueue.trackJob}
                      />
                    </div>
                  )}
                </td>
              </tr>
              </Fragment>
            );
          })}
        </tbody>
      </table>

      {/* Command dialog for rewrite actions */}
      {dialogConfig && (
        <CommandDialog
          open={dialogOpen}
          onClose={() => { setDialogOpen(false); setPendingAction(null); }}
          onSend={(notes) => {
            setDialogOpen(false);
            const { action, chapterNumber } = dialogConfig;
            const key = pendingAction;
            const invalidate = dialogConfig.invalidate as unknown[][];
            setPendingAction(null);
            // Queue and return immediately — the job runs in the background, the row shows "Queued…",
            // and the relevant queries refetch when the engine job completes. Sent by id, with the
            // author's notes as notes, not as a sentence for the chat router to reparse.
            if (key) void jobQueue.run(key, () => startChapterAction(projectId, chapterNumber, action, notes), invalidate);
          }}
          title={dialogConfig.title}
          description={dialogConfig.description}
          sendLabel={dialogConfig.sendLabel}
        />
      )}

      {/* Rewrite-with-research modal (S12-10). The project-level chapters
          list doesn't eagerly load per-chapter metadata, so we pass
          hasQaReport=false — the user can still tick "Use last Q/A
          report" in the modal and the tool will look for one on the
          chapter row server-side. projectType comes from the project
          the Chapters tab belongs to; the modal uses it for the
          auto-derived citation mode display. */}
      {rewriteResearchTarget && (
        <RewriteWithResearchModal
          contentId={rewriteResearchTarget.id}
          chapterLabel={rewriteResearchTarget.label}
          hasQaReport={false}
          projectType={projectType}
          onEnqueued={() =>
            addToast(
              `Rewrite with research queued for ${rewriteResearchTarget.label} — it runs in the background (~2-4 min); the chapter refreshes when it finishes.`,
              'success',
            )
          }
          onClose={() => setRewriteResearchTarget(null)}
        />
      )}
    </div>
    </div>
  );
}

// CR-008 B4: the bible accreted dup/variant names ("Marcus"/"Marcus Redcloud", possessives,
// "The ..." fragments). Until the DB is deduped, collapse for display: drop junk names, and keep one
// entry per canonical name (latest updated). The Word export uses the same rules (shownBibleEntries in
// server/src/lib/draft-docx.ts): change both together. Mirrors the engine's _is_junk_bible_name filter.
function isJunkBibleName(name: string, entryType: string): boolean {
  const n = (name || '').trim();
  if (n.length < 2) return true;
  const low = n.toLowerCase();
  if (low.includes("'s ") || low.endsWith("'s")) return true; // possessive = a relation, not an entry
  if (entryType === 'character') {
    if (/^(the|a|an)\s/.test(low)) return true;               // "The clerk", "A delegate"
    if (n === low && !/[A-Z]/.test(n)) return true;           // bare lowercase role, no proper name
  }
  return false;
}
function canonicalKey(name: string): string {
  return (name || '').trim().toLowerCase().replace(/^the\s+/, '').replace(/['’]s\b.*$/, '').trim();
}
function dedupeBibleEntries(entries: StoryBibleEntry[]): StoryBibleEntry[] {
  const byKey = new Map<string, StoryBibleEntry>();
  for (const e of entries) {
    if (isJunkBibleName(e.name, e.entry_type)) continue;
    const key = `${e.entry_type}:${canonicalKey(e.name)}`;
    const prev = byKey.get(key);
    // keep the longest-described, then most-recently-updated, as the canonical row
    if (!prev
        || (e.description?.length ?? 0) > (prev.description?.length ?? 0)
        || (e.updated_at ?? '') > (prev.updated_at ?? '')) {
      byKey.set(key, e);
    }
  }
  return [...byKey.values()];
}

function BibleTab({ entries, projectId }: { entries: StoryBibleEntry[] | undefined; projectId: string }) {
  if (!entries?.length) {
    return <EmptyState message="No story bible entries yet. They are created automatically when you write chapters." />;
  }

  const cleaned = dedupeBibleEntries(entries);
  const grouped = cleaned.reduce((acc, entry) => {
    if (!acc[entry.entry_type]) acc[entry.entry_type] = [];
    acc[entry.entry_type].push(entry);
    return acc;
  }, {} as Record<string, StoryBibleEntry[]>);

  const typeLabels: Record<string, string> = {
    character: 'Characters',
    location: 'Locations',
    event: 'Events',
    timeline: 'Timeline',
    plot_thread: 'Plot Threads',
    world_rule: 'World Rules',
  };

  return (
    <div className="space-y-6">
      <div className="flex justify-end">
        <ExportDraftButton projectId={projectId} part="outline-bible" />
      </div>
      {Object.entries(grouped).map(([type, items]) => (
        <div key={type}>
          <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-2">{typeLabels[type] || type} ({items.length})</h3>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3">
            {items.map(entry => (
              <div key={entry.id} className="rounded-lg border border-gray-200 bg-white p-3 dark:border-gray-800 dark:bg-gray-900">
                <div className="flex items-center justify-between">
                  <span className="text-sm font-medium text-gray-900 dark:text-white">{entry.name}</span>
                  {entry.chapter_introduced != null && (
                    <span className="text-xs text-gray-400">Ch. {entry.chapter_introduced}</span>
                  )}
                </div>
                <p className="mt-1 text-xs text-gray-500 leading-relaxed line-clamp-3">{entry.description}</p>
                <div className="mt-1.5 flex items-center gap-2 text-[10px] text-gray-400">
                  <span>Updated {new Date(entry.updated_at).toLocaleString()}</span>
                  <span className="rounded bg-gray-100 px-1 py-0.5 text-[9px] text-gray-400 dark:bg-gray-700">{entry.id.substring(0, 8)}</span>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

function ResearchTab({ reports, projectId, userId }: { reports: ResearchReport[] | undefined; projectId: string; userId: string | undefined }) {
  const [expandedReports, setExpandedReports] = useState<Set<string>>(new Set());
  const runBox = <ResearchRunBox userId={userId} projectId={projectId} invalidate={[['project-research', projectId]]} />;

  if (!reports?.length) {
    return (
      <div className="space-y-3">
        {runBox}
        <EmptyState message="No research reports yet. Research a topic above, or ask the chat or Eve." />
      </div>
    );
  }

  const toggleReport = (id: string) => {
    setExpandedReports(prev => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  return (
    <div className="space-y-3">
      {runBox}
      <div className="flex items-center justify-between">
        <p className="text-xs text-gray-400">
          {reports.length} research report{reports.length !== 1 ? 's' : ''}
        </p>
        <div className="flex gap-2">
          <button
            onClick={() => setExpandedReports(new Set(reports.map(r => r.id)))}
            className="text-xs text-brand-600 hover:text-brand-700 dark:text-brand-400"
          >
            Expand all
          </button>
          <span className="text-xs text-gray-300">|</span>
          <button
            onClick={() => setExpandedReports(new Set())}
            className="text-xs text-brand-600 hover:text-brand-700 dark:text-brand-400"
          >
            Collapse all
          </button>
        </div>
      </div>
      {reports.map(report => {
        const isExpanded = expandedReports.has(report.id);
        return (
          <div key={report.id} className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
            <button
              onClick={() => toggleReport(report.id)}
              className="flex items-center justify-between w-full text-left"
            >
              <div className="flex items-center gap-2">
                <svg
                  className={`h-3.5 w-3.5 text-gray-400 transition-transform shrink-0 ${isExpanded ? 'rotate-90' : ''}`}
                  fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}
                >
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
                </svg>
                <span className="text-sm font-medium text-gray-900 dark:text-white">{report.topic}</span>
                {report.genre_slug && (
                  <span className="rounded bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500 dark:bg-gray-700 dark:text-gray-400">
                    {report.genre_slug.replace(/-/g, ' ')}
                  </span>
                )}
              </div>
              <div className="flex items-center gap-2 shrink-0 ml-2">
                <span className="rounded-full bg-gray-100 px-1.5 py-0.5 text-[10px] text-gray-500 dark:bg-gray-700 dark:text-gray-400">{report.status}</span>
                <span className="text-xs text-gray-400">{new Date(report.updated_at).toLocaleString()}</span>
              </div>
            </button>
            {isExpanded && report.content && (
              <div className="mt-3 border-t border-gray-100 pt-3 dark:border-gray-700">
                <FormattedReport content={report.content} />
              </div>
            )}
            {!isExpanded && report.content && (
              <p className="mt-2 text-xs text-gray-500 leading-relaxed line-clamp-2">{reportPreview(report.content)}</p>
            )}
          </div>
        );
      })}
    </div>
  );
}

function ExportTab({
  projectId,
  projectTitle,
  chapters,
  totalWords,
  exportOpen,
  setExportOpen,
}: {
  projectId: string;
  projectTitle: string;
  chapters: (Pick<PublishedContent, 'id' | 'title' | 'chapter_number' | 'status' | 'updated_at'> & { content_text: string | null })[] | undefined;
  totalWords: number;
  exportOpen: boolean;
  setExportOpen: (open: boolean) => void;
}) {
  const exportableChapters = chapters?.filter(ch => ch.status === 'approved' || ch.status === 'published') ?? [];

  return (
    <div className="space-y-4">
      <div className="rounded-lg border border-gray-200 bg-white p-6 dark:border-gray-800 dark:bg-gray-900">
        <h3 className="text-sm font-semibold text-gray-900 dark:text-white mb-4">Export to Word (.docx)</h3>
        <p className="text-sm text-gray-600 dark:text-gray-400 mb-4">
          Export your manuscript as a formatted Word document ready for KDP upload. Only chapters with status
          <span className="font-medium text-green-600"> approved</span> or
          <span className="font-medium text-green-600"> published</span> are included,
          ordered: Prologue &rarr; Ch 1-N &rarr; Epilogue.
        </p>
        <div className="grid grid-cols-2 gap-4 mb-6">
          <div className="rounded-lg bg-gray-50 p-3 dark:bg-gray-800">
            <span className="text-xs text-gray-500 block">Chapters included</span>
            <span className="text-lg font-bold text-gray-900 dark:text-white">{exportableChapters.length}</span>
            <span className="text-xs text-gray-400"> of {chapters?.length ?? 0}</span>
          </div>
          <div className="rounded-lg bg-gray-50 p-3 dark:bg-gray-800">
            <span className="text-xs text-gray-500 block">Total words</span>
            <span className="text-lg font-bold text-gray-900 dark:text-white">{totalWords.toLocaleString()}</span>
          </div>
        </div>
        <button
          onClick={() => setExportOpen(true)}
          disabled={exportableChapters.length === 0}
          className="rounded-lg bg-brand-600 px-4 py-2 text-sm font-medium text-white hover:bg-brand-700 disabled:opacity-50 disabled:cursor-not-allowed"
        >
          Choose Page Size & Export
        </button>
        {exportableChapters.length === 0 && (
          <p className="mt-2 text-xs text-gray-400">No chapters are approved/published yet. Approve chapters first.</p>
        )}
      </div>

      <ExportDialog
        projectId={projectId}
        projectTitle={projectTitle}
        open={exportOpen}
        onClose={() => setExportOpen(false)}
      />
    </div>
  );
}

// ---- Shared sub-components ----

function StatCard({ label, value, children }: { label: string; value: string; children?: React.ReactNode }) {
  return (
    <div className="rounded-lg border border-gray-200 bg-white p-4 dark:border-gray-800 dark:bg-gray-900">
      <span className="text-xs text-gray-500 block">{label}</span>
      <span className="text-xl font-bold text-gray-900 dark:text-white capitalize">{value}</span>
      {children}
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
    <span className={`rounded-full px-2 py-0.5 text-xs font-medium ${colors[status] || ''}`}>
      {status}
    </span>
  );
}

function DetailRow({ label, items }: { label: string; items: string[] }) {
  return (
    <div>
      <span className="text-xs font-medium text-gray-500 dark:text-gray-400">{label}</span>
      <ul className="mt-1 space-y-0.5">
        {items.map((item, i) => (
          <li key={i} className="text-xs text-gray-600 dark:text-gray-400 truncate">{item}</li>
        ))}
      </ul>
    </div>
  );
}

function EmptyState({ message }: { message: string }) {
  return (
    <div className="flex items-center justify-center py-12">
      <p className="text-sm text-gray-400">{message}</p>
    </div>
  );
}

// Two kinds of picture live here, and the difference matters enough to label. Everything the
// gallery holds was invented by a model; the search below finds photographs that were actually
// taken, and saves them into the same archive with the institution and licence attached.
function ArtTab({
  projectId,
  projectTitle,
  photoSubjects,
}: {
  projectId: string;
  projectTitle: string;
  photoSubjects: string[];
}) {
  return (
    <div className="space-y-6">
      <div>
        <h3 className="mb-1 text-lg font-semibold text-gray-900 dark:text-white">
          Archival photographs
        </h3>
        <p className="mb-3 text-sm text-gray-500 dark:text-gray-400">
          Real pictures from named collections, for research and for the book. Saved ones join the
          image archive below with their provenance.
        </p>
        <ArchiveImageSearch projectId={projectId} suggestions={photoSubjects} />
      </div>
      <div>
        <h3 className="mb-3 text-lg font-semibold text-gray-900 dark:text-white">
          Image archive — {projectTitle}
        </h3>
        <ImageGallery projectId={projectId} />
      </div>
    </div>
  );
}

// Was a read-only list that told you to go and use the chat. The composer is the missing half: the
// engine could always write these, and nothing on the page could ask it to.
function SocialTab({
  projectId,
  projectTitle,
  userId,
  marketing,
}: {
  projectId: string;
  projectTitle: string;
  userId?: string;
  marketing?: { hook?: string; back_cover?: string; blurb?: string } | null;
}) {
  const defaultAbout = [marketing?.hook, marketing?.back_cover || marketing?.blurb]
    .map((s) => (s ?? '').trim())
    .filter(Boolean)
    .join('\n\n');

  return (
    <div className="space-y-5">
      <PromotionComposer
        projectId={projectId}
        projectTitle={projectTitle}
        userId={userId}
        defaultAbout={defaultAbout || undefined}
      />
      <LandingPageComposer projectId={projectId} />
      <div>
        <h3 className="mb-3 text-lg font-semibold text-gray-900 dark:text-white">Blog posts</h3>
        <ProjectBlogPosts projectId={projectId} />
      </div>
      <div>
        <h3 className="mb-3 text-lg font-semibold text-gray-900 dark:text-white">Social posts</h3>
        <SocialMediaPanel projectId={projectId} />
      </div>
    </div>
  );
}

// Project-level Q/A: every chapter's craft-QA + consistency-report status in one place, with a
// one-click "Rewrite to fix Q/A" per flagged chapter. The chapter list refetches when a fix completes.
function QATab({ chapters, qaByChapter, userId }: {
  chapters: Array<{ id: string; title: string; chapter_number: number | null; status: string; metadata?: Record<string, unknown> | null }> | undefined;
  qaByChapter?: Record<number, { aligned: boolean | null; qaAvg: number | null }>;
  userId: string;
}) {
  const jobQueue = useEngineJobQueue(userId);
  const rows = (chapters ?? []).slice().sort((a, b) => (a.chapter_number ?? 0) - (b.chapter_number ?? 0));

  async function fixQA(contentId: string) {
    const key = `qa-fix:${contentId}`;
    if (jobQueue.stateOf(key) === 'queued') return;
    const { data: s } = await supabase.auth.getSession();
    const token = s?.session?.access_token;
    try {
      const res = await fetch(`/api/content/${contentId}/rewrite-to-fix-qa`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
      });
      const body = (await res.json()) as { jobId?: string };
      if (body.jobId) jobQueue.trackJob(key, body.jobId, [['project-chapters'], ['content-detail', contentId]]);
    } catch { /* button re-enables on next render */ }
  }

  if (!rows.length) return <EmptyState message="No chapters yet. Write chapters to see their Q/A." />;

  return (
    <div className="space-y-3">
      <p className="text-sm text-gray-500 dark:text-gray-400">
        Craft-QA scores come from writing each chapter; the consistency report is the on-demand 9-check
        rubric (run it from a chapter). When a chapter has flagged checks, use <strong>Rewrite to fix Q/A</strong>.
      </p>
      <div className="overflow-hidden rounded-lg border border-gray-200 dark:border-gray-700">
        <table className="w-full text-sm">
          <thead className="bg-gray-50 text-left text-xs font-medium uppercase tracking-wide text-gray-500 dark:bg-gray-800 dark:text-gray-400">
            <tr>
              <th className="px-4 py-2">#</th>
              <th className="px-4 py-2">Chapter</th>
              <th className="px-4 py-2">Craft QA</th>
              <th className="px-4 py-2">Consistency report</th>
              <th className="px-4 py-2 text-right">Actions</th>
            </tr>
          </thead>
          <tbody>
            {rows.map((ch) => {
              const num = ch.chapter_number ?? 0;
              const craft = qaByChapter?.[num]?.qaAvg;
              const report = (ch.metadata as { qa_report?: { checks?: Array<{ status?: string }> } } | null | undefined)?.qa_report;
              const checks = report?.checks ?? [];
              const pass = checks.filter((c) => String(c.status).toUpperCase() === 'PASS').length;
              const flagged = checks.length - pass;
              const key = `qa-fix:${ch.id}`;
              const fixing = jobQueue.stateOf(key) === 'queued';
              return (
                <tr key={ch.id} {...chapterRowProps(ch.id)} className="border-t border-gray-100 dark:border-gray-800">
                  <td className="px-4 py-2 text-gray-500">{num}</td>
                  <td className="px-4 py-2">
                    <Link to={`/content/${ch.id}`} className="font-medium text-brand-700 hover:text-brand-800 dark:text-brand-300">{ch.title}</Link>
                  </td>
                  <td className="px-4 py-2">
                    {craft != null ? (
                      <span className={craft >= 0.8 ? 'text-green-600 dark:text-green-400' : 'text-yellow-600 dark:text-yellow-400'}>{craft.toFixed(2)}</span>
                    ) : <span className="text-gray-400">—</span>}
                  </td>
                  <td className="px-4 py-2">
                    {checks.length ? (
                      <span className={flagged === 0 ? 'text-green-600 dark:text-green-400' : 'text-yellow-600 dark:text-yellow-400'}>
                        {pass}/{checks.length} passed{flagged > 0 ? ` · ${flagged} flagged` : ''}
                      </span>
                    ) : <span className="text-gray-400">not run</span>}
                  </td>
                  <td className="px-4 py-2 text-right">
                    <div className="flex items-center justify-end gap-2">
                      {flagged > 0 && (
                        <button
                          onClick={() => void fixQA(ch.id)}
                          disabled={fixing}
                          title="Rewrite this chapter to address its flagged Q/A findings — queues in the background"
                          className="rounded px-2 py-1 text-xs font-medium bg-brand-600 text-white hover:bg-brand-700 disabled:opacity-50"
                        >
                          {fixing ? 'Rewriting…' : 'Rewrite to fix Q/A'}
                        </button>
                      )}
                      <Link to={`/content/${ch.id}`} className="text-xs text-gray-500 hover:text-gray-700 dark:text-gray-400">Open →</Link>
                    </div>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </div>
  );
}
