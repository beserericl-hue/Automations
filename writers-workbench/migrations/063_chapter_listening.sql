-- 063 — Listen to a chapter on its own page, and mark where the attention drifted.
--
-- WHY. An author who hears a chapter read aloud notices where their mind wanders, and that is where
-- the narration is not holding. The chapter page now plays the chapter's audiobook recording (the same
-- recording Publish > Audiobook makes, never a second one), and one button marks the moment.
--
-- 1. audiobook_chapters_v2.timeline — when each stretch of text is spoken: [{"s": 12.4, "e": 98.1,
--    "text": "..."}], seconds into the finished MP3. It is what turns "at 14:32" into a passage.
--    Null on a recording made before this migration; the server then estimates from the whole text.
-- 2. chapter_listen_marks_v2 — one row per mark: the time, the passage being read, the author's note,
--    and any rewrites suggested for it. The chapter's Review tab shows open marks beside the Q/A
--    findings. A mark whose passage is no longer in the chapter has been answered (worked out on
--    read, not stored); dismissed_at means the author chose to keep the passage.
--
-- Governance (docs/schema-governance.md): a column on a table 056 created and one new meta table; no
-- base table is altered. Owner-read RLS, writes by the service role. Idempotent.

BEGIN;

ALTER TABLE audiobook_chapters_v2
    ADD COLUMN IF NOT EXISTS timeline JSONB;

COMMENT ON COLUMN audiobook_chapters_v2.timeline IS
  'When each stretch of the narrated text is spoken: [{"s": start seconds, "e": end seconds, "text": manuscript words}]. Null on recordings made before migration 063.';

CREATE TABLE IF NOT EXISTS chapter_listen_marks_v2 (
    id            UUID PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id       TEXT NOT NULL REFERENCES users_v2(user_id) ON DELETE CASCADE,
    content_id    UUID NOT NULL REFERENCES published_content_v2(id) ON DELETE CASCADE,
    at_s          NUMERIC(10, 2) NOT NULL CHECK (at_s >= 0),
    quote         TEXT NOT NULL,
    note          TEXT NOT NULL DEFAULT '',
    replacements  JSONB NOT NULL DEFAULT '[]'::jsonb,
    dismissed_at  TIMESTAMPTZ,
    created_at    TIMESTAMPTZ NOT NULL DEFAULT NOW(),
    updated_at    TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chapter_listen_marks_v2_content ON chapter_listen_marks_v2 (content_id, at_s);

COMMENT ON TABLE chapter_listen_marks_v2 IS
  'Where the author''s attention drifted while listening to a chapter: the time, the passage being read, a note, and suggested rewrites. Shown in the chapter''s Review tab.';

ALTER TABLE chapter_listen_marks_v2 ENABLE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS users_read_own_listen_marks ON chapter_listen_marks_v2;
CREATE POLICY users_read_own_listen_marks
    ON chapter_listen_marks_v2
    FOR SELECT
    USING (
        user_id IN (
            SELECT u.user_id FROM users_v2 u WHERE u.supabase_auth_uid = auth.uid()
        )
    );

DROP POLICY IF EXISTS service_role_all_listen_marks ON chapter_listen_marks_v2;
CREATE POLICY service_role_all_listen_marks
    ON chapter_listen_marks_v2
    FOR ALL
    TO service_role
    USING (true)
    WITH CHECK (true);

COMMIT;
