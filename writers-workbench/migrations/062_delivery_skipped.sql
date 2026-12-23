-- 062: a delivery may be 'skipped'.
--
-- A Dev Radar roundup post is a link post: a hook, a summary, the link and the CTA, written into
-- linkedin_content with body_md empty on purpose (radar.drafts.draft_roundup). The Content Studio
-- stamped every draft with the edition's whole channel list, website included, so each of those
-- posts sent an empty bodyMarkdown to the blog, was refused with HTTP 400 "bodyMarkdown is
-- required", and sat at 'partly posted' through three retries while LinkedIn, Facebook and Threads
-- had all gone out. Forty-one posts were queued that way.
--
-- The publisher now skips a website channel that has no blog article to publish. 'skipped' is not a
-- failure: writer_engine.social.channels.OK_DELIVERY counts it as settled, so the post reads
-- "Posted" and the channel is never retried, and the delivery's detail says why it was not sent.
--
-- Not a base table (see docs/schema-governance.md): widening this CHECK is allowed.

ALTER TABLE social_schedule_deliveries_v2
    DROP CONSTRAINT IF EXISTS social_schedule_deliveries_v2_status_check;

ALTER TABLE social_schedule_deliveries_v2
    ADD CONSTRAINT social_schedule_deliveries_v2_status_check
    CHECK (status IN ('submitted', 'published', 'failed', 'dry_run', 'skipped'));

COMMENT ON COLUMN social_schedule_deliveries_v2.status IS
    'submitted: Blotato accepted it, the result is not known yet. dry_run: SOCIAL_POSTING_MODE was '
    'not live, so nothing was sent and `request` is what would have been. skipped: the channel does '
    'not suit this post (a website channel on a post with no blog article); `detail` says why.';
