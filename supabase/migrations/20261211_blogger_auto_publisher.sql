-- ============================================================================
-- VIRAL LINK HUB — Migration: Blogger Auto Publisher
-- Migration File: supabase/migrations/20261211_blogger_auto_publisher.sql
--
-- Notes:
-- - Keeps the existing `videos` table and all existing records untouched.
-- - Intentionally excludes any HTML, article body, summary, extra images, or
--   embedded content columns from `blogger_posts` so only title, single main
--   thumbnail URL, original reference URL, and publish date are stored.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 1. BLOGGER POSTS TABLE (Strictly metadata only — no HTML/body storage)
CREATE TABLE IF NOT EXISTS blogger_posts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  blogger_post_id TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  thumbnail_url TEXT,
  original_url TEXT NOT NULL,
  published_at TIMESTAMPTZ NOT NULL,
  source_updated_at TIMESTAMPTZ,
  status TEXT NOT NULL DEFAULT 'published'
    CHECK (status IN ('published', 'unpublished', 'archived')),
  content_type TEXT NOT NULL DEFAULT 'post'
    CHECK (content_type = 'post'),
  views_count BIGINT NOT NULL DEFAULT 0 CHECK (views_count >= 0),
  synced_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_blogger_posts_blogger_id
  ON blogger_posts(blogger_post_id);
CREATE UNIQUE INDEX IF NOT EXISTS idx_blogger_posts_slug
  ON blogger_posts(slug);
CREATE INDEX IF NOT EXISTS idx_blogger_posts_status_published
  ON blogger_posts(status, published_at DESC);
CREATE INDEX IF NOT EXISTS idx_blogger_posts_published_at
  ON blogger_posts(published_at DESC);

-- 2. BLOGGER SYNC SETTINGS TABLE (Singleton Row: id = 1)
CREATE TABLE IF NOT EXISTS blogger_sync_settings (
  id INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  feed_url TEXT NOT NULL DEFAULT '',
  auto_sync_enabled BOOLEAN NOT NULL DEFAULT false,
  sync_interval_minutes INTEGER NOT NULL DEFAULT 15
    CHECK (sync_interval_minutes >= 5 AND sync_interval_minutes <= 1440),
  last_sync_at TIMESTAMPTZ,
  last_sync_status TEXT NOT NULL DEFAULT 'idle'
    CHECK (last_sync_status IN ('idle', 'running', 'success', 'partial', 'failed')),
  last_sync_message TEXT NOT NULL DEFAULT '',
  last_sync_trigger TEXT NOT NULL DEFAULT '',
  last_imported_count INTEGER NOT NULL DEFAULT 0,
  last_updated_count INTEGER NOT NULL DEFAULT 0,
  last_skipped_count INTEGER NOT NULL DEFAULT 0,
  last_failed_count INTEGER NOT NULL DEFAULT 0,
  total_imported_count INTEGER NOT NULL DEFAULT 0,
  total_updated_count INTEGER NOT NULL DEFAULT 0,
  total_skipped_count INTEGER NOT NULL DEFAULT 0,
  total_failed_count INTEGER NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO blogger_sync_settings (id, feed_url, auto_sync_enabled, sync_interval_minutes)
VALUES (1, '', false, 15)
ON CONFLICT (id) DO NOTHING;

-- 3. BLOGGER SYNC LOGS TABLE (Run History & Error Diagnostics)
CREATE TABLE IF NOT EXISTS blogger_sync_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  trigger_type TEXT NOT NULL CHECK (trigger_type IN ('manual', 'cron')),
  triggered_by TEXT NOT NULL DEFAULT 'system',
  feed_url TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL CHECK (status IN ('success', 'partial', 'failed', 'skipped')),
  total_fetched INTEGER NOT NULL DEFAULT 0,
  imported_count INTEGER NOT NULL DEFAULT 0,
  updated_count INTEGER NOT NULL DEFAULT 0,
  skipped_count INTEGER NOT NULL DEFAULT 0,
  failed_count INTEGER NOT NULL DEFAULT 0,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  error_message TEXT NOT NULL DEFAULT '',
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  started_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_blogger_sync_logs_started_at
  ON blogger_sync_logs(started_at DESC);

-- 4. AUTO-UPDATE updated_at TRIGGER FUNCTION
CREATE OR REPLACE FUNCTION set_blogger_updated_at()
RETURNS TRIGGER AS $$
BEGIN
  NEW.updated_at = NOW();
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_blogger_posts_updated_at ON blogger_posts;
CREATE TRIGGER trg_blogger_posts_updated_at
  BEFORE UPDATE ON blogger_posts
  FOR EACH ROW
  EXECUTE FUNCTION set_blogger_updated_at();

DROP TRIGGER IF EXISTS trg_blogger_sync_settings_updated_at ON blogger_sync_settings;
CREATE TRIGGER trg_blogger_sync_settings_updated_at
  BEFORE UPDATE ON blogger_sync_settings
  FOR EACH ROW
  EXECUTE FUNCTION set_blogger_updated_at();

-- 5. ATOMIC VIEW INCREMENT RPC (Published Posts Only)
CREATE OR REPLACE FUNCTION increment_blogger_post_views(post_slug TEXT)
RETURNS BIGINT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  updated_views BIGINT;
BEGIN
  UPDATE blogger_posts
  SET views_count = views_count + 1
  WHERE slug = post_slug AND status = 'published'
  RETURNING views_count INTO updated_views;

  RETURN updated_views;
END;
$$;

-- 6. ROW LEVEL SECURITY (RLS)
ALTER TABLE blogger_posts ENABLE ROW LEVEL SECURITY;
ALTER TABLE blogger_sync_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE blogger_sync_logs ENABLE ROW LEVEL SECURITY;

-- Public users may ONLY read published Blogger posts
DROP POLICY IF EXISTS "Public Read Published Blogger Posts" ON blogger_posts;
CREATE POLICY "Public Read Published Blogger Posts" ON blogger_posts
  FOR SELECT
  USING (status = 'published');

DROP POLICY IF EXISTS "Service Role Full Blogger Posts" ON blogger_posts;
CREATE POLICY "Service Role Full Blogger Posts" ON blogger_posts
  FOR ALL
  USING (auth.role() = 'service_role' OR current_user = 'postgres')
  WITH CHECK (auth.role() = 'service_role' OR current_user = 'postgres');

-- Sync settings & logs are strictly private to the server service role
DROP POLICY IF EXISTS "Service Role Full Blogger Sync Settings" ON blogger_sync_settings;
CREATE POLICY "Service Role Full Blogger Sync Settings" ON blogger_sync_settings
  FOR ALL
  USING (auth.role() = 'service_role' OR current_user = 'postgres')
  WITH CHECK (auth.role() = 'service_role' OR current_user = 'postgres');

DROP POLICY IF EXISTS "Service Role Full Blogger Sync Logs" ON blogger_sync_logs;
CREATE POLICY "Service Role Full Blogger Sync Logs" ON blogger_sync_logs
  FOR ALL
  USING (auth.role() = 'service_role' OR current_user = 'postgres')
  WITH CHECK (auth.role() = 'service_role' OR current_user = 'postgres');
