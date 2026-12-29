import { useParams, useNavigate } from 'react-router-dom';
import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useRef, useState } from 'react';
import { supabase } from '../../config/supabase';
import { useUser } from '../../contexts/UserContext';
import { apiFetch, type ApiEnvelope } from '../../lib/api';
import RichTextEditor, { type RichTextEditorHandle } from '../editor/RichTextEditor';
import FormattedReport from './FormattedReport';
import ConfirmDialog from '../shared/ConfirmDialog';
import { htmlToMarkdown, reportToEditorHtml } from '../../lib/research-format';
import type { ResearchReport } from '../../types/database';

export default function ResearchDetail() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const queryClient = useQueryClient();
  const { profile, isImpersonating } = useUser();
  const userId = profile?.user_id;
  const [saveStatus, setSaveStatus] = useState<'saved' | 'saving' | 'error' | null>(null);
  const [showDeleteConfirm, setShowDeleteConfirm] = useState(false);
  // What the editor was opened with; null while the report is only being read. Held still while
  // editing, so the refetch after each save does not replace the document under the cursor.
  const [editing, setEditing] = useState<string | null>(null);
  const editorRef = useRef<RichTextEditorHandle>(null);
  const lastSaved = useRef('');

  const { data: report, isLoading, isError, error } = useQuery({
    queryKey: ['research-detail', id, isImpersonating],
    queryFn: async () => {
      if (isImpersonating) {
        const res = await apiFetch<ApiEnvelope<ResearchReport>>(`/api/impersonate/data/research/${id}`);
        if (!res.data) throw new Error('Research report not found');
        return res.data;
      }
      const { data, error } = await supabase
        .from('research_reports_v2')
        .select('*')
        .eq('id', id!)
        .eq('user_id', userId!)
        .is('deleted_at', null)
        .maybeSingle();  // missing/deleted id -> null -> not-found state (no coerce crash)
      if (error) throw error;
      return (data as ResearchReport) ?? null;
    },
    enabled: !!id && !!userId,
  });

  const saveMutation = useMutation({
    mutationFn: async (content: string) => {
      setSaveStatus('saving');
      if (isImpersonating) {
        await apiFetch(`/api/impersonate/write/research/${id}`, {
          method: 'PATCH',
          body: JSON.stringify({ content }),
        });
        return;
      }
      const { error } = await supabase
        .from('research_reports_v2')
        .update({
          content,
          updated_at: new Date().toISOString(),
        })
        .eq('id', id!)
        .eq('user_id', userId!);
      if (error) throw error;
    },
    onSuccess: (_saved, content) => {
      setSaveStatus('saved');
      queryClient.setQueryData<ResearchReport | null>(
        ['research-detail', id, isImpersonating],
        (old) => (old ? { ...old, content } : old),
      );
      queryClient.invalidateQueries({ queryKey: ['research-detail', id] });
      queryClient.invalidateQueries({ queryKey: ['project-research'] });
      setTimeout(() => setSaveStatus(null), 3000);
    },
    onError: () => {
      lastSaved.current = ''; // not stored: the next save must go through
      setSaveStatus('error');
    },
  });

  const deleteMutation = useMutation({
    mutationFn: async () => {
      if (isImpersonating) {
        await apiFetch(`/api/impersonate/write/research/${id}`, { method: 'DELETE' });
        return;
      }
      const { error } = await supabase
        .from('research_reports_v2')
        .update({ deleted_at: new Date().toISOString() })
        .eq('id', id!)
        .eq('user_id', userId!);
      if (error) throw error;
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ['research'] });
      queryClient.invalidateQueries({ queryKey: ['dashboard-counts'] });
      navigate('/research');
    },
  });

  // The editor works in HTML; reports are stored as Markdown.
  const { mutate: save } = saveMutation;
  // The editor reports a change of its own when it opens (it adds an empty last line), so only a text
  // that differs from the one it opened with is saved: opening a report must not rewrite it.
  const handleReady = useCallback((html: string) => {
    lastSaved.current = htmlToMarkdown(html);
  }, []);
  const handleSave = useCallback(
    (html: string) => {
      const markdown = htmlToMarkdown(html);
      if (markdown === lastSaved.current) return;
      lastSaved.current = markdown;
      save(markdown);
    },
    [save],
  );

  if (isLoading) {
    return <div className="flex items-center justify-center h-64 text-sm text-gray-500">Loading...</div>;
  }

  if (isError) {
    return (
      <div className="flex items-center justify-center h-64 text-sm text-red-600 dark:text-red-400">
        Failed to load research report: {error?.message || 'Unknown error'}
      </div>
    );
  }

  if (!report) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-2">
        <p className="text-sm text-gray-500">Research report not found.</p>
        <button onClick={() => navigate('/research')} className="text-sm text-brand-600 hover:text-brand-700">Back to Research</button>
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full gap-4">
      {/* Header */}
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0">
          <button onClick={() => navigate('/research')} className="text-xs text-gray-400 hover:text-gray-600 mb-1">&larr; Back to Research</button>
          <h1 className="text-xl font-bold text-gray-900 dark:text-white truncate">{report.topic}</h1>
          <div className="mt-1 flex flex-wrap items-center gap-3 text-xs text-gray-400">
            {report.genre_slug && <span className="capitalize">{report.genre_slug.replace(/-/g, ' ')}</span>}
            <span className="rounded-full bg-gray-100 px-2 py-0.5 text-xs font-medium text-gray-600 dark:bg-gray-700 dark:text-gray-300">{report.status}</span>
            <span>Created {new Date(report.created_at).toLocaleDateString()}</span>
            <span>Updated {new Date(report.updated_at).toLocaleString()}</span>
            <span className="rounded bg-gray-100 px-1 py-0.5 text-[10px] text-gray-400 dark:bg-gray-700">{report.id.substring(0, 8)}</span>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          {saveStatus === 'saving' && <span className="text-xs text-gray-400">Saving...</span>}
          {saveStatus === 'saved' && <span className="text-xs text-green-500">Saved</span>}
          {saveStatus === 'error' && <span className="text-xs text-red-500">Save failed</span>}

          <button
            onClick={() => {
              if (editing === null) {
                setEditing(reportToEditorHtml(report.content));
              } else {
                editorRef.current?.flush();
                setEditing(null);
              }
            }}
            className="rounded-lg px-3 py-1.5 text-xs font-medium border border-gray-300 text-gray-700 hover:bg-gray-50 dark:border-gray-600 dark:text-gray-200 dark:hover:bg-gray-800"
          >
            {editing === null ? 'Edit' : 'Done'}
          </button>
          <button
            onClick={() => setShowDeleteConfirm(true)}
            className="rounded-lg px-3 py-1.5 text-xs font-medium border border-red-300 text-red-600 hover:bg-red-50 dark:border-red-700 dark:text-red-400 dark:hover:bg-red-950"
          >
            Delete
          </button>
        </div>
      </div>

      {editing === null ? (
        <div className="rounded-lg border border-gray-200 bg-white px-6 py-4 dark:border-gray-700 dark:bg-gray-900">
          <FormattedReport content={report.content} />
        </div>
      ) : (
        <div className="flex-1 min-h-0">
          <RichTextEditor ref={editorRef} content={editing} onChange={handleSave} onReady={handleReady} storage="markdown" />
        </div>
      )}

      <ConfirmDialog
        open={showDeleteConfirm}
        onClose={() => setShowDeleteConfirm(false)}
        onConfirm={() => deleteMutation.mutate()}
        title="Delete Research Report"
        message={`Are you sure you want to delete "${report.topic}"?`}
        confirmLabel="Delete"
        variant="danger"
        loading={deleteMutation.isPending}
      />
    </div>
  );
}
