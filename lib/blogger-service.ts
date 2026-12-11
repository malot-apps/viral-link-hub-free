import crypto from 'crypto';
import { getSupabaseAdminClient, isSupabaseConfigured } from './supabase';
import { config, isProduction } from './config';
import { demoStore } from './demo-store';
import { escapeSearchTerm } from './security';
import { withTimeout } from './data-service';
import {
  BloggerPostStatus,
  BloggerSyncLogStatus,
  BloggerSyncStatus,
  IBloggerPost,
  IBloggerPostCounts,
  IBloggerSyncLog,
  IBloggerSyncResult,
  IBloggerSyncSettings,
} from './types';
import {
  MIN_SYNC_INTERVAL_MINUTES,
  MAX_SYNC_INTERVAL_MINUTES,
} from './blogger-utils';
import {
  allocateUniqueSlug,
  buildBloggerIdSuffix,
  fetchBloggerFeed,
  generateBaseSlug,
  ParsedBloggerFeedEntry,
  stripHtmlToPlainText,
  validatePublicHttpUrl,
} from './blogger-feed';

/**
 * Server-only Blogger Auto Publisher Data & Synchronization Service.
 *
 * - In Supabase mode (production or whenever Supabase env vars are configured):
 *   reads and writes strictly against `blogger_posts`, `blogger_sync_settings`,
 *   and `blogger_sync_logs`.
 * - In unconfigured local preview mode (non-production without Supabase keys):
 *   stores REAL synced Blogger posts/settings/logs in runtime memory initialized empty.
 * - Never touches the `videos` table or stores Blogger HTML/body content.
 */

const DEFAULT_BLOGGER_SETTINGS: IBloggerSyncSettings = {
  feedUrl: '',
  autoSyncEnabled: false,
  syncIntervalMinutes: 15,
  lastSyncAt: null,
  lastSyncStatus: 'idle',
  lastSyncMessage: '',
  lastSyncTrigger: '',
  lastImportedCount: 0,
  lastUpdatedCount: 0,
  lastSkippedCount: 0,
  lastFailedCount: 0,
  totalImportedCount: 0,
  totalUpdatedCount: 0,
  totalSkippedCount: 0,
  totalFailedCount: 0,
  updatedAt: new Date().toISOString(),
};

declare global {
  var __ACTIVE_BLOGGER_SYNC__: Promise<IBloggerSyncResult> | null | undefined;
}

function getRuntimeStore() {
  if (!demoStore.bloggerPosts) demoStore.bloggerPosts = [];
  if (!demoStore.bloggerSettings) demoStore.bloggerSettings = { ...DEFAULT_BLOGGER_SETTINGS };
  if (!demoStore.bloggerSyncLogs) demoStore.bloggerSyncLogs = [];
  return {
    posts: demoStore.bloggerPosts,
    getSettings: () => demoStore.bloggerSettings!,
    setSettings: (next: IBloggerSyncSettings) => {
      demoStore.bloggerSettings = next;
    },
    logs: demoStore.bloggerSyncLogs,
  };
}

function getBloggerDbClient() {
  if (isSupabaseConfigured()) {
    const client = getSupabaseAdminClient();
    if (client) return client;
  }

  if (isProduction()) {
    throw new Error(
      'Supabase is not configured. Set NEXT_PUBLIC_SUPABASE_URL, NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY, and SUPABASE_SERVICE_ROLE_KEY.'
    );
  }

  return null;
}

export function isBloggerUsingSupabase(): boolean {
  return Boolean(isSupabaseConfigured() && getSupabaseAdminClient());
}

function mapPostFromDb(row: any): IBloggerPost {
  return {
    id: String(row.id),
    bloggerPostId: String(row.blogger_post_id),
    title: String(row.title),
    slug: String(row.slug),
    thumbnailUrl: row.thumbnail_url ? String(row.thumbnail_url) : null,
    originalUrl: String(row.original_url),
    publishedAt: row.published_at || new Date().toISOString(),
    sourceUpdatedAt: row.source_updated_at || null,
    status: (row.status as BloggerPostStatus) || 'published',
    contentType: 'post',
    viewsCount: Number(row.views_count) || 0,
    syncedAt: row.synced_at || row.updated_at || new Date().toISOString(),
    createdAt: row.created_at || new Date().toISOString(),
    updatedAt: row.updated_at || new Date().toISOString(),
  };
}

function mapSettingsFromDb(row: any): IBloggerSyncSettings {
  if (!row) return { ...DEFAULT_BLOGGER_SETTINGS };
  return {
    feedUrl: String(row.feed_url || ''),
    autoSyncEnabled: Boolean(row.auto_sync_enabled),
    syncIntervalMinutes: clampInterval(row.sync_interval_minutes),
    lastSyncAt: row.last_sync_at || null,
    lastSyncStatus: (row.last_sync_status as BloggerSyncStatus) || 'idle',
    lastSyncMessage: String(row.last_sync_message || ''),
    lastSyncTrigger: (row.last_sync_trigger as 'manual' | 'cron' | '') || '',
    lastImportedCount: Number(row.last_imported_count) || 0,
    lastUpdatedCount: Number(row.last_updated_count) || 0,
    lastSkippedCount: Number(row.last_skipped_count) || 0,
    lastFailedCount: Number(row.last_failed_count) || 0,
    totalImportedCount: Number(row.total_imported_count) || 0,
    totalUpdatedCount: Number(row.total_updated_count) || 0,
    totalSkippedCount: Number(row.total_skipped_count) || 0,
    totalFailedCount: Number(row.total_failed_count) || 0,
    updatedAt: row.updated_at || new Date().toISOString(),
  };
}

function mapLogFromDb(row: any): IBloggerSyncLog {
  return {
    id: String(row.id),
    triggerType: row.trigger_type === 'cron' ? 'cron' : 'manual',
    triggeredBy: String(row.triggered_by || 'system'),
    feedUrl: String(row.feed_url || ''),
    status: (row.status as BloggerSyncLogStatus) || 'failed',
    totalFetched: Number(row.total_fetched) || 0,
    importedCount: Number(row.imported_count) || 0,
    updatedCount: Number(row.updated_count) || 0,
    skippedCount: Number(row.skipped_count) || 0,
    failedCount: Number(row.failed_count) || 0,
    durationMs: Number(row.duration_ms) || 0,
    errorMessage: String(row.error_message || ''),
    details: row.details && typeof row.details === 'object' ? row.details : {},
    startedAt: row.started_at || new Date().toISOString(),
    completedAt: row.completed_at || new Date().toISOString(),
  };
}

function clampInterval(value: unknown): number {
  const num = Number(value);
  if (!Number.isFinite(num)) return 15;
  return Math.max(MIN_SYNC_INTERVAL_MINUTES, Math.min(MAX_SYNC_INTERVAL_MINUTES, Math.round(num)));
}

function isMissingTableError(error: any): boolean {
  const msg = String(error?.message || '').toLowerCase();
  return error?.code === '42P01' || (msg.includes('relation') && msg.includes('does not exist'));
}

function formatDbError(error: any, fallbackMessage: string): Error {
  if (isMissingTableError(error)) {
    return new Error(
      'Blogger database tables are not created yet. Run supabase/migrations/20261211_blogger_auto_publisher.sql in your Supabase SQL Editor.'
    );
  }
  return new Error(error?.message || fallbackMessage);
}

function sameTimestampSecond(a?: string | null, b?: string | null): boolean {
  if (!a && !b) return true;
  if (!a || !b) return false;
  const ma = Math.floor(Date.parse(a) / 1000);
  const mb = Math.floor(Date.parse(b) / 1000);
  if (Number.isNaN(ma) || Number.isNaN(mb)) return a === b;
  return ma === mb;
}

function constantTimeSecretMatch(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const hashA = crypto.createHash('sha256').update(provided).digest();
  const hashB = crypto.createHash('sha256').update(expected).digest();
  return crypto.timingSafeEqual(hashA, hashB);
}

/**
 * Verifies scheduled cron requests using Authorization: Bearer <secret> or x-cron-secret.
 * Accepts either CRON_SECRET (used automatically by Vercel Cron) or BLOGGER_SYNC_SECRET.
 * Fails closed when neither secret is configured.
 */
export function verifyCronAuthorization(headers: Headers): {
  authorized: boolean;
  statusCode?: number;
  reason?: string;
} {
  const validSecrets = [config.cronSecret, config.bloggerSyncSecret].filter(Boolean);
  if (validSecrets.length === 0) {
    return {
      authorized: false,
      statusCode: 503,
      reason: 'Scheduled sync is not configured: set CRON_SECRET or BLOGGER_SYNC_SECRET in server environment variables.',
    };
  }

  const authHeader = headers.get('authorization')?.trim() || '';
  const bearerToken = authHeader.toLowerCase().startsWith('bearer ')
    ? authHeader.slice(7).trim()
    : '';
  const customHeaderToken = headers.get('x-cron-secret')?.trim() || '';
  const provided = bearerToken || customHeaderToken;

  if (!provided) {
    return {
      authorized: false,
      statusCode: 401,
      reason: 'Missing scheduled sync authorization header.',
    };
  }

  const matched = validSecrets.some((secret) => constantTimeSecretMatch(provided, secret));
  if (!matched) {
    return {
      authorized: false,
      statusCode: 401,
      reason: 'Invalid scheduled sync authorization token.',
    };
  }

  return { authorized: true };
}

// ============================================================================
// 1. SETTINGS
// ============================================================================

export async function fetchBloggerSettings(): Promise<IBloggerSyncSettings> {
  const client = getBloggerDbClient();
  if (client) {
    const { data, error } = await withTimeout<any>(
      client.from('blogger_sync_settings').select('*').eq('id', 1).maybeSingle(),
      5000,
      'Supabase fetchBloggerSettings timed out'
    );

    if (error) {
      throw formatDbError(error, 'Failed to fetch Blogger sync settings');
    }
    if (data) {
      return mapSettingsFromDb(data);
    }

    const { data: seeded, error: seedError } = await client
      .from('blogger_sync_settings')
      .upsert({
        id: 1,
        feed_url: '',
        auto_sync_enabled: false,
        sync_interval_minutes: 15,
      })
      .select()
      .single();

    if (seedError) {
      return { ...DEFAULT_BLOGGER_SETTINGS };
    }
    return mapSettingsFromDb(seeded);
  }

  return { ...getRuntimeStore().getSettings() };
}

export async function updateBloggerSettings(updates: {
  feedUrl?: string;
  autoSyncEnabled?: boolean;
  syncIntervalMinutes?: number;
}): Promise<IBloggerSyncSettings> {
  const payload: Record<string, any> = {
    updated_at: new Date().toISOString(),
  };

  let normalizedFeedUrl: string | undefined;
  if (updates.feedUrl !== undefined) {
    const trimmed = String(updates.feedUrl).trim();
    if (trimmed === '') {
      normalizedFeedUrl = '';
    } else {
      const checked = validatePublicHttpUrl(trimmed);
      if (!checked.valid) {
        throw new Error(checked.error);
      }
      normalizedFeedUrl = checked.url.toString();
    }
    payload.feed_url = normalizedFeedUrl;
  }

  if (updates.autoSyncEnabled !== undefined) {
    payload.auto_sync_enabled = Boolean(updates.autoSyncEnabled);
  }

  if (updates.syncIntervalMinutes !== undefined) {
    const raw = Number(updates.syncIntervalMinutes);
    if (!Number.isFinite(raw) || raw < MIN_SYNC_INTERVAL_MINUTES || raw > MAX_SYNC_INTERVAL_MINUTES) {
      throw new Error(
        `Sync interval must be between ${MIN_SYNC_INTERVAL_MINUTES} and ${MAX_SYNC_INTERVAL_MINUTES} minutes`
      );
    }
    payload.sync_interval_minutes = Math.round(raw);
  }

  const client = getBloggerDbClient();
  if (client) {
    const { data, error } = await withTimeout<any>(
      client
        .from('blogger_sync_settings')
        .upsert({ id: 1, ...payload })
        .select()
        .single(),
      5000,
      'Supabase updateBloggerSettings timed out'
    );

    if (error) {
      throw formatDbError(error, 'Failed to save Blogger sync settings');
    }
    return mapSettingsFromDb(data);
  }

  const runtime = getRuntimeStore();
  const next: IBloggerSyncSettings = {
    ...runtime.getSettings(),
    ...(normalizedFeedUrl !== undefined ? { feedUrl: normalizedFeedUrl } : {}),
    ...(updates.autoSyncEnabled !== undefined ? { autoSyncEnabled: Boolean(updates.autoSyncEnabled) } : {}),
    ...(updates.syncIntervalMinutes !== undefined
      ? { syncIntervalMinutes: clampInterval(updates.syncIntervalMinutes) }
      : {}),
    updatedAt: payload.updated_at,
  };
  runtime.setSettings(next);
  return { ...next };
}

async function persistSyncStats(
  nextFields: Partial<{
    lastSyncAt: string;
    lastSyncStatus: BloggerSyncStatus;
    lastSyncMessage: string;
    lastSyncTrigger: 'manual' | 'cron';
    lastImportedCount: number;
    lastUpdatedCount: number;
    lastSkippedCount: number;
    lastFailedCount: number;
    totalImportedCount: number;
    totalUpdatedCount: number;
    totalSkippedCount: number;
    totalFailedCount: number;
  }>
): Promise<IBloggerSyncSettings> {
  const now = new Date().toISOString();
  const client = getBloggerDbClient();
  if (client) {
    const dbPayload: Record<string, any> = { updated_at: now };
    if (nextFields.lastSyncAt !== undefined) dbPayload.last_sync_at = nextFields.lastSyncAt;
    if (nextFields.lastSyncStatus !== undefined) dbPayload.last_sync_status = nextFields.lastSyncStatus;
    if (nextFields.lastSyncMessage !== undefined) dbPayload.last_sync_message = nextFields.lastSyncMessage.slice(0, 500);
    if (nextFields.lastSyncTrigger !== undefined) dbPayload.last_sync_trigger = nextFields.lastSyncTrigger;
    if (nextFields.lastImportedCount !== undefined) dbPayload.last_imported_count = nextFields.lastImportedCount;
    if (nextFields.lastUpdatedCount !== undefined) dbPayload.last_updated_count = nextFields.lastUpdatedCount;
    if (nextFields.lastSkippedCount !== undefined) dbPayload.last_skipped_count = nextFields.lastSkippedCount;
    if (nextFields.lastFailedCount !== undefined) dbPayload.last_failed_count = nextFields.lastFailedCount;
    if (nextFields.totalImportedCount !== undefined) dbPayload.total_imported_count = nextFields.totalImportedCount;
    if (nextFields.totalUpdatedCount !== undefined) dbPayload.total_updated_count = nextFields.totalUpdatedCount;
    if (nextFields.totalSkippedCount !== undefined) dbPayload.total_skipped_count = nextFields.totalSkippedCount;
    if (nextFields.totalFailedCount !== undefined) dbPayload.total_failed_count = nextFields.totalFailedCount;

    const { data, error } = await client
      .from('blogger_sync_settings')
      .upsert({ id: 1, ...dbPayload })
      .select()
      .single();

    if (error) {
      throw formatDbError(error, 'Failed to persist sync metadata');
    }
    return mapSettingsFromDb(data);
  }

  const runtime = getRuntimeStore();
  const updated: IBloggerSyncSettings = {
    ...runtime.getSettings(),
    ...nextFields,
    updatedAt: now,
  };
  runtime.setSettings(updated);
  return { ...updated };
}

async function appendSyncLog(entry: Omit<IBloggerSyncLog, 'id'>): Promise<IBloggerSyncLog> {
  const client = getBloggerDbClient();
  if (client) {
    const { data, error } = await client
      .from('blogger_sync_logs')
      .insert({
        trigger_type: entry.triggerType,
        triggered_by: entry.triggeredBy.slice(0, 100),
        feed_url: entry.feedUrl.slice(0, 1000),
        status: entry.status,
        total_fetched: entry.totalFetched,
        imported_count: entry.importedCount,
        updated_count: entry.updatedCount,
        skipped_count: entry.skippedCount,
        failed_count: entry.failedCount,
        duration_ms: entry.durationMs,
        error_message: entry.errorMessage.slice(0, 1000),
        details: entry.details || {},
        started_at: entry.startedAt,
        completed_at: entry.completedAt,
      })
      .select()
      .single();

    if (error) {
      console.error('[Blogger Sync Log Insert Error]:', error.message);
      return { id: `log-${Date.now()}`, ...entry };
    }
    return mapLogFromDb(data);
  }

  const runtime = getRuntimeStore();
  const created: IBloggerSyncLog = {
    id: crypto.randomUUID(),
    ...entry,
  };
  runtime.logs.unshift(created);
  if (runtime.logs.length > 100) {
    runtime.logs.length = 100;
  }
  return created;
}

export async function fetchBloggerSyncLogs(limit = 20): Promise<IBloggerSyncLog[]> {
  const safeLimit = Math.max(1, Math.min(100, Math.round(limit)));
  const client = getBloggerDbClient();
  if (client) {
    const { data, error } = await withTimeout<any>(
      client
        .from('blogger_sync_logs')
        .select('*')
        .order('started_at', { ascending: false })
        .limit(safeLimit),
      5000,
      'Supabase fetchBloggerSyncLogs timed out'
    );

    if (error) {
      if (isMissingTableError(error)) return [];
      throw formatDbError(error, 'Failed to retrieve sync logs');
    }

    return (data || []).map(mapLogFromDb);
  }

  return getRuntimeStore().logs.slice(0, safeLimit);
}

// ============================================================================
// 2. PUBLIC QUERIES (STRICTLY PUBLISHED POSTS ONLY)
// ============================================================================

export async function fetchPublishedBloggerPosts(options?: {
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<{ posts: IBloggerPost[]; total: number }> {
  const safeLimit = Math.max(1, Math.min(100, Math.round(options?.limit ?? 30)));
  const safeOffset = Math.max(0, Math.round(options?.offset ?? 0));
  const cleanSearch = options?.search ? escapeSearchTerm(options.search) : '';

  const client = getBloggerDbClient();
  if (client) {
    try {
      let query = client
        .from('blogger_posts')
        .select(
          'id, blogger_post_id, title, slug, thumbnail_url, original_url, published_at, source_updated_at, status, content_type, views_count, synced_at, created_at, updated_at',
          { count: 'exact' }
        )
        .eq('status', 'published');

      if (cleanSearch) {
        query = query.ilike('title', `%${cleanSearch}%`);
      }

      const { data, count, error } = await withTimeout<any>(
        query
          .order('published_at', { ascending: false })
          .range(safeOffset, safeOffset + safeLimit - 1),
        4000,
        'Supabase fetchPublishedBloggerPosts timed out'
      );

      if (error) {
        if (isMissingTableError(error)) {
          return { posts: [], total: 0 };
        }
        throw formatDbError(error, 'Failed to fetch published Blogger posts');
      }

      return {
        posts: (data || []).map(mapPostFromDb),
        total: Number(count) || 0,
      };
    } catch (err: any) {
      console.error('[Blogger fetchPublishedBloggerPosts error]:', err?.message);
      throw err;
    }
  }

  let list = getRuntimeStore().posts.filter((p) => p.status === 'published');
  if (cleanSearch) {
    const q = cleanSearch.toLowerCase();
    list = list.filter((p) => p.title.toLowerCase().includes(q));
  }
  list.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));

  return {
    posts: list.slice(safeOffset, safeOffset + safeLimit),
    total: list.length,
  };
}

export async function fetchPublishedBloggerPostBySlug(slug: string): Promise<IBloggerPost | null> {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!cleanSlug || cleanSlug.length > 160) return null;

  const client = getBloggerDbClient();
  if (client) {
    const { data, error } = await withTimeout<any>(
      client
        .from('blogger_posts')
        .select(
          'id, blogger_post_id, title, slug, thumbnail_url, original_url, published_at, source_updated_at, status, content_type, views_count, synced_at, created_at, updated_at'
        )
        .eq('slug', cleanSlug)
        .eq('status', 'published')
        .maybeSingle(),
      4000,
      'Supabase fetchPublishedBloggerPostBySlug timed out'
    );

    if (error) {
      if (isMissingTableError(error)) return null;
      throw formatDbError(error, 'Failed to fetch Blogger post');
    }

    return data ? mapPostFromDb(data) : null;
  }

  const found = getRuntimeStore().posts.find(
    (p) => p.slug.toLowerCase() === cleanSlug && p.status === 'published'
  );
  return found ? { ...found } : null;
}

export async function incrementPublishedBloggerPostViews(slug: string): Promise<number | null> {
  const cleanSlug = String(slug || '').trim().toLowerCase();
  if (!cleanSlug || cleanSlug.length > 160) return null;

  const client = getBloggerDbClient();
  if (client) {
    const { data: rpcCount, error: rpcError } = await client.rpc('increment_blogger_post_views', {
      post_slug: cleanSlug,
    });

    if (!rpcError && rpcCount !== null && rpcCount !== undefined) {
      return Number(rpcCount);
    }

    // Fallback conditional update restricted strictly to published posts
    const { data: existing } = await client
      .from('blogger_posts')
      .select('id, views_count')
      .eq('slug', cleanSlug)
      .eq('status', 'published')
      .maybeSingle();

    if (!existing) return null;
    const nextCount = (Number(existing.views_count) || 0) + 1;
    await client
      .from('blogger_posts')
      .update({ views_count: nextCount })
      .eq('id', existing.id)
      .eq('status', 'published');

    return nextCount;
  }

  const found = getRuntimeStore().posts.find(
    (p) => p.slug.toLowerCase() === cleanSlug && p.status === 'published'
  );
  if (!found) return null;
  found.viewsCount += 1;
  return found.viewsCount;
}

// ============================================================================
// 3. ADMIN POST MANAGEMENT
// ============================================================================

export async function fetchBloggerPostCounts(): Promise<IBloggerPostCounts> {
  const client = getBloggerDbClient();
  if (client) {
    const [totalRes, pubRes, unpubRes, archRes] = await Promise.all([
      client.from('blogger_posts').select('*', { count: 'exact', head: true }),
      client.from('blogger_posts').select('*', { count: 'exact', head: true }).eq('status', 'published'),
      client.from('blogger_posts').select('*', { count: 'exact', head: true }).eq('status', 'unpublished'),
      client.from('blogger_posts').select('*', { count: 'exact', head: true }).eq('status', 'archived'),
    ]);

    if (totalRes.error && isMissingTableError(totalRes.error)) {
      return { total: 0, published: 0, unpublished: 0, archived: 0 };
    }

    return {
      total: Number(totalRes.count) || 0,
      published: Number(pubRes.count) || 0,
      unpublished: Number(unpubRes.count) || 0,
      archived: Number(archRes.count) || 0,
    };
  }

  const posts = getRuntimeStore().posts;
  return {
    total: posts.length,
    published: posts.filter((p) => p.status === 'published').length,
    unpublished: posts.filter((p) => p.status === 'unpublished').length,
    archived: posts.filter((p) => p.status === 'archived').length,
  };
}

export async function fetchAdminBloggerPosts(options?: {
  status?: BloggerPostStatus | 'all';
  search?: string;
  limit?: number;
  offset?: number;
}): Promise<{ posts: IBloggerPost[]; total: number; counts: IBloggerPostCounts }> {
  const safeLimit = Math.max(1, Math.min(100, Math.round(options?.limit ?? 50)));
  const safeOffset = Math.max(0, Math.round(options?.offset ?? 0));
  const cleanSearch = options?.search ? escapeSearchTerm(options.search) : '';
  const status = options?.status && ['published', 'unpublished', 'archived'].includes(options.status)
    ? options.status
    : 'all';

  const counts = await fetchBloggerPostCounts();
  const client = getBloggerDbClient();

  if (client) {
    let query = client
      .from('blogger_posts')
      .select(
        'id, blogger_post_id, title, slug, thumbnail_url, original_url, published_at, source_updated_at, status, content_type, views_count, synced_at, created_at, updated_at',
        { count: 'exact' }
      );

    if (status !== 'all') {
      query = query.eq('status', status);
    }
    if (cleanSearch) {
      query = query.or(`title.ilike.%${cleanSearch}%,slug.ilike.%${cleanSearch}%`);
    }

    const { data, count, error } = await withTimeout<any>(
      query
        .order('published_at', { ascending: false })
        .range(safeOffset, safeOffset + safeLimit - 1),
      5000,
      'Supabase fetchAdminBloggerPosts timed out'
    );

    if (error) {
      throw formatDbError(error, 'Failed to fetch imported Blogger posts');
    }

    return {
      posts: (data || []).map(mapPostFromDb),
      total: Number(count) || 0,
      counts,
    };
  }

  let list = [...getRuntimeStore().posts];
  if (status !== 'all') {
    list = list.filter((p) => p.status === status);
  }
  if (cleanSearch) {
    const q = cleanSearch.toLowerCase();
    list = list.filter(
      (p) => p.title.toLowerCase().includes(q) || p.slug.toLowerCase().includes(q)
    );
  }
  list.sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt));

  return {
    posts: list.slice(safeOffset, safeOffset + safeLimit),
    total: list.length,
    counts,
  };
}

export async function updateAdminBloggerPost(
  id: string,
  updates: {
    title?: string;
    thumbnailUrl?: string | null;
    status?: BloggerPostStatus;
  }
): Promise<IBloggerPost | null> {
  const cleanId = String(id || '').trim();
  if (!cleanId) return null;

  const dbUpdates: Record<string, any> = {
    updated_at: new Date().toISOString(),
  };

  let sanitizedTitle: string | undefined;
  if (updates.title !== undefined) {
    sanitizedTitle = stripHtmlToPlainText(String(updates.title), 300);
    if (!sanitizedTitle) {
      throw new Error('Post title cannot be empty');
    }
    dbUpdates.title = sanitizedTitle;
  }

  let sanitizedThumbnail: string | null | undefined;
  if (updates.thumbnailUrl !== undefined) {
    if (updates.thumbnailUrl === null || String(updates.thumbnailUrl).trim() === '') {
      sanitizedThumbnail = null;
    } else {
      const checked = validatePublicHttpUrl(String(updates.thumbnailUrl).trim());
      if (!checked.valid) {
        throw new Error(`Invalid thumbnail URL: ${checked.error}`);
      }
      sanitizedThumbnail = checked.url.toString();
    }
    dbUpdates.thumbnail_url = sanitizedThumbnail;
  }

  if (updates.status !== undefined) {
    if (!['published', 'unpublished', 'archived'].includes(updates.status)) {
      throw new Error('Status must be published, unpublished, or archived');
    }
    dbUpdates.status = updates.status;
  }

  const client = getBloggerDbClient();
  if (client) {
    const { data, error } = await client
      .from('blogger_posts')
      .update(dbUpdates)
      .eq('id', cleanId)
      .select()
      .maybeSingle();

    if (error) {
      if (error.code === '22P02') return null;
      throw formatDbError(error, 'Failed to update Blogger post');
    }
    return data ? mapPostFromDb(data) : null;
  }

  const runtime = getRuntimeStore();
  const idx = runtime.posts.findIndex((p) => p.id === cleanId);
  if (idx === -1) return null;

  const updated: IBloggerPost = {
    ...runtime.posts[idx],
    ...(sanitizedTitle !== undefined ? { title: sanitizedTitle } : {}),
    ...(sanitizedThumbnail !== undefined ? { thumbnailUrl: sanitizedThumbnail } : {}),
    ...(updates.status !== undefined ? { status: updates.status } : {}),
    updatedAt: dbUpdates.updated_at,
  };
  runtime.posts[idx] = updated;
  return { ...updated };
}

export async function deleteAdminBloggerPost(id: string): Promise<IBloggerPost | null> {
  const cleanId = String(id || '').trim();
  if (!cleanId) return null;

  const client = getBloggerDbClient();
  if (client) {
    const { data, error } = await client
      .from('blogger_posts')
      .delete()
      .eq('id', cleanId)
      .select()
      .maybeSingle();

    if (error) {
      if (error.code === '22P02') return null;
      throw formatDbError(error, 'Failed to delete Blogger post');
    }
    return data ? mapPostFromDb(data) : null;
  }

  const runtime = getRuntimeStore();
  const idx = runtime.posts.findIndex((p) => p.id === cleanId);
  if (idx === -1) return null;
  const [removed] = runtime.posts.splice(idx, 1);
  return removed;
}

// ============================================================================
// 4. SYNCHRONIZATION ENGINE (Deduplicated, Concurrency-Guarded, Metadata-Only)
// ============================================================================

async function syncEntriesToStorage(entries: ParsedBloggerFeedEntry[]): Promise<{
  importedCount: number;
  updatedCount: number;
  skippedCount: number;
  failedCount: number;
  errors: string[];
}> {
  const now = new Date().toISOString();
  let importedCount = 0;
  let updatedCount = 0;
  let skippedCount = 0;
  let failedCount = 0;
  const errors: string[] = [];

  const client = getBloggerDbClient();

  if (client) {
    const incomingIds = entries.map((e) => e.bloggerPostId);
    const existingByBloggerId = new Map<string, any>();

    if (incomingIds.length > 0) {
      const { data: existingRows, error: fetchExistingErr } = await client
        .from('blogger_posts')
        .select('id, blogger_post_id, title, slug, thumbnail_url, original_url, published_at, status')
        .in('blogger_post_id', incomingIds);

      if (fetchExistingErr) {
        throw formatDbError(fetchExistingErr, 'Failed reading existing Blogger posts');
      }
      for (const row of existingRows || []) {
        existingByBloggerId.set(String(row.blogger_post_id), row);
      }
    }

    const newEntries = entries.filter((e) => !existingByBloggerId.has(e.bloggerPostId));
    const usedSlugs = new Set<string>();

    if (newEntries.length > 0) {
      const { data: slugRows } = await client.from('blogger_posts').select('slug');
      for (const row of slugRows || []) {
        if (row.slug) usedSlugs.add(String(row.slug));
      }
    }

    for (const entry of entries) {
      try {
        const existing = existingByBloggerId.get(entry.bloggerPostId);

        if (existing) {
          const titleChanged = existing.title !== entry.title;
          const thumbChanged = (existing.thumbnail_url || null) !== (entry.thumbnailUrl || null);
          const urlChanged = existing.original_url !== entry.originalUrl;
          const publishedChanged = !sameTimestampSecond(existing.published_at, entry.publishedAt);

          if (titleChanged || thumbChanged || urlChanged || publishedChanged) {
            // Preserve existing slug, views_count, and any admin-controlled status override
            const { error: updateErr } = await client
              .from('blogger_posts')
              .update({
                title: entry.title,
                thumbnail_url: entry.thumbnailUrl,
                original_url: entry.originalUrl,
                published_at: entry.publishedAt,
                source_updated_at: entry.sourceUpdatedAt,
                synced_at: now,
                updated_at: now,
              })
              .eq('id', existing.id);

            if (updateErr) throw updateErr;
            updatedCount += 1;
          } else {
            skippedCount += 1;
          }
        } else {
          let slug = allocateUniqueSlug(entry.title, entry.bloggerPostId, usedSlugs);

          const insertPayload = {
            blogger_post_id: entry.bloggerPostId,
            title: entry.title,
            slug,
            thumbnail_url: entry.thumbnailUrl,
            original_url: entry.originalUrl,
            published_at: entry.publishedAt,
            source_updated_at: entry.sourceUpdatedAt,
            status: 'published' as const,
            content_type: 'post' as const,
            views_count: 0,
            synced_at: now,
            created_at: now,
            updated_at: now,
          };

          let { error: insertErr } = await client.from('blogger_posts').insert(insertPayload);

          // Retry once with deterministic ID suffix if a concurrent run claimed the same slug
          if (insertErr?.code === '23505' && String(insertErr.message || '').includes('slug')) {
            slug = `${generateBaseSlug(entry.title, entry.bloggerPostId)}-${buildBloggerIdSuffix(entry.bloggerPostId)}`;
            usedSlugs.add(slug);
            const retry = await client
              .from('blogger_posts')
              .insert({ ...insertPayload, slug });
            insertErr = retry.error;
          }

          if (insertErr) {
            if (insertErr.code === '23505') {
              skippedCount += 1;
            } else {
              throw insertErr;
            }
          } else {
            importedCount += 1;
          }
        }
      } catch (err: any) {
        failedCount += 1;
        errors.push(`"${entry.title}": ${err?.message || 'database write error'}`);
      }
    }

    return { importedCount, updatedCount, skippedCount, failedCount, errors };
  }

  // In-memory runtime store (only when non-production & Supabase env vars are absent)
  const runtime = getRuntimeStore();
  const usedSlugs = new Set(runtime.posts.map((p) => p.slug));

  for (const entry of entries) {
    try {
      const existing = runtime.posts.find((p) => p.bloggerPostId === entry.bloggerPostId);
      if (existing) {
        const titleChanged = existing.title !== entry.title;
        const thumbChanged = (existing.thumbnailUrl || null) !== (entry.thumbnailUrl || null);
        const urlChanged = existing.originalUrl !== entry.originalUrl;
        const publishedChanged = !sameTimestampSecond(existing.publishedAt, entry.publishedAt);

        if (titleChanged || thumbChanged || urlChanged || publishedChanged) {
          existing.title = entry.title;
          existing.thumbnailUrl = entry.thumbnailUrl;
          existing.originalUrl = entry.originalUrl;
          existing.publishedAt = entry.publishedAt;
          existing.sourceUpdatedAt = entry.sourceUpdatedAt;
          existing.syncedAt = now;
          existing.updatedAt = now;
          updatedCount += 1;
        } else {
          skippedCount += 1;
        }
      } else {
        const slug = allocateUniqueSlug(entry.title, entry.bloggerPostId, usedSlugs);
        runtime.posts.push({
          id: crypto.randomUUID(),
          bloggerPostId: entry.bloggerPostId,
          title: entry.title,
          slug,
          thumbnailUrl: entry.thumbnailUrl,
          originalUrl: entry.originalUrl,
          publishedAt: entry.publishedAt,
          sourceUpdatedAt: entry.sourceUpdatedAt,
          status: 'published',
          contentType: 'post',
          viewsCount: 0,
          syncedAt: now,
          createdAt: now,
          updatedAt: now,
        });
        importedCount += 1;
      }
    } catch (err: any) {
      failedCount += 1;
      errors.push(`"${entry.title}": ${err?.message || 'storage error'}`);
    }
  }

  return { importedCount, updatedCount, skippedCount, failedCount, errors };
}

async function executeBloggerSyncInternal(options: {
  trigger: 'manual' | 'cron';
  triggeredBy?: string;
  force?: boolean;
  feedUrlOverride?: string;
}): Promise<IBloggerSyncResult> {
  const startedMs = Date.now();
  const startedAt = new Date(startedMs).toISOString();
  const triggeredBy = options.triggeredBy || (options.trigger === 'cron' ? 'scheduled-job' : 'admin');

  const currentSettings = await fetchBloggerSettings();
  const activeFeedUrl =
    options.feedUrlOverride !== undefined
      ? options.feedUrlOverride.trim()
      : currentSettings.feedUrl.trim();

  // Cron gate 1: Auto-sync must be enabled unless force=true
  if (options.trigger === 'cron' && !options.force && !currentSettings.autoSyncEnabled) {
    const durationMs = Date.now() - startedMs;
    return {
      success: true,
      skipped: true,
      reason: 'Auto-sync is currently disabled in Admin settings.',
      status: 'skipped',
      feedUrl: activeFeedUrl,
      totalFetched: 0,
      importedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      durationMs,
      message: 'Skipped scheduled sync because auto-sync is OFF.',
      settings: currentSettings,
      errors: [],
    };
  }

  // Gate 2: Feed URL must be configured
  if (!activeFeedUrl) {
    const durationMs = Date.now() - startedMs;
    const message = 'No Blogger Feed URL configured. Save a feed URL in the Blogger Auto Publisher tab first.';
    if (options.trigger === 'cron') {
      return {
        success: true,
        skipped: true,
        reason: message,
        status: 'skipped',
        feedUrl: '',
        totalFetched: 0,
        importedCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        durationMs,
        message,
        settings: currentSettings,
        errors: [],
      };
    }

    const log = await appendSyncLog({
      triggerType: options.trigger,
      triggeredBy,
      feedUrl: '',
      status: 'failed',
      totalFetched: 0,
      importedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      durationMs,
      errorMessage: message,
      startedAt,
      completedAt: new Date().toISOString(),
    });

    const updatedSettings = await persistSyncStats({
      lastSyncAt: new Date().toISOString(),
      lastSyncStatus: 'failed',
      lastSyncMessage: message,
      lastSyncTrigger: options.trigger,
      lastImportedCount: 0,
      lastUpdatedCount: 0,
      lastSkippedCount: 0,
      lastFailedCount: 0,
    });

    return {
      success: false,
      status: 'failed',
      feedUrl: '',
      totalFetched: 0,
      importedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 0,
      durationMs,
      message,
      errors: [message],
      settings: updatedSettings,
      log,
    };
  }

  // Cron gate 3: Enforce configured sync interval between automatic syncs
  if (options.trigger === 'cron' && !options.force && currentSettings.lastSyncAt) {
    const lastMs = Date.parse(currentSettings.lastSyncAt);
    const intervalMs = currentSettings.syncIntervalMinutes * 60 * 1000;
    // Vercel Hobby executes once-daily crons anywhere inside the target 1-hour UTC window;
    // grant a 65-minute jitter allowance on daily vercel-cron runs so consecutive days are not skipped.
    const jitterToleranceMs =
      triggeredBy === 'vercel-cron' && currentSettings.syncIntervalMinutes >= 1440
        ? 65 * 60 * 1000
        : 20_000;
    if (!Number.isNaN(lastMs) && startedMs - lastMs < intervalMs - jitterToleranceMs) {
      const nextSyncAt = new Date(lastMs + intervalMs).toISOString();
      const durationMs = Date.now() - startedMs;
      return {
        success: true,
        skipped: true,
        reason: `Sync interval (${currentSettings.syncIntervalMinutes} min) has not elapsed yet.`,
        status: 'skipped',
        feedUrl: activeFeedUrl,
        totalFetched: 0,
        importedCount: 0,
        updatedCount: 0,
        skippedCount: 0,
        failedCount: 0,
        durationMs,
        nextSyncAt,
        message: `Skipped until ${nextSyncAt}.`,
        settings: currentSettings,
        errors: [],
      };
    }
  }

  await persistSyncStats({
    lastSyncStatus: 'running',
    lastSyncTrigger: options.trigger,
    lastSyncMessage: 'Fetching Blogger RSS/Atom feed...',
  }).catch(() => {});

  try {
    const fetched = await fetchBloggerFeed(activeFeedUrl);
    const writeResult = await syncEntriesToStorage(fetched.entries);

    const allErrors = [...fetched.parseErrors, ...writeResult.errors].slice(0, 25);
    const totalFailed = fetched.parseErrors.length + writeResult.failedCount;
    const totalFetched = fetched.entries.length + fetched.parseErrors.length;
    const completedAt = new Date().toISOString();
    const durationMs = Date.now() - startedMs;

    const status: BloggerSyncLogStatus =
      totalFailed > 0
        ? fetched.entries.length > 0 && writeResult.failedCount < fetched.entries.length
          ? 'partial'
          : 'failed'
        : 'success';

    const message =
      totalFetched === 0
        ? `Connected to ${fetched.format.toUpperCase()} feed — 0 posts found.`
        : `Synced ${fetched.format.toUpperCase()} feed: ${writeResult.importedCount} imported, ${writeResult.updatedCount} updated, ${writeResult.skippedCount} skipped${totalFailed > 0 ? `, ${totalFailed} failed` : ''}.`;

    const updatedSettings = await persistSyncStats({
      lastSyncAt: completedAt,
      lastSyncStatus: status,
      lastSyncMessage: message,
      lastSyncTrigger: options.trigger,
      lastImportedCount: writeResult.importedCount,
      lastUpdatedCount: writeResult.updatedCount,
      lastSkippedCount: writeResult.skippedCount,
      lastFailedCount: totalFailed,
      totalImportedCount: currentSettings.totalImportedCount + writeResult.importedCount,
      totalUpdatedCount: currentSettings.totalUpdatedCount + writeResult.updatedCount,
      totalSkippedCount: currentSettings.totalSkippedCount + writeResult.skippedCount,
      totalFailedCount: currentSettings.totalFailedCount + totalFailed,
    });

    const log = await appendSyncLog({
      triggerType: options.trigger,
      triggeredBy,
      feedUrl: fetched.normalizedUrl,
      status,
      totalFetched,
      importedCount: writeResult.importedCount,
      updatedCount: writeResult.updatedCount,
      skippedCount: writeResult.skippedCount,
      failedCount: totalFailed,
      durationMs,
      errorMessage: allErrors.join(' | '),
      details: {
        format: fetched.format,
        finalUrl: fetched.finalUrl,
        byteLength: fetched.byteLength,
        sampleErrors: allErrors.slice(0, 5),
      },
      startedAt,
      completedAt,
    });

    return {
      success: status !== 'failed',
      status,
      feedUrl: fetched.normalizedUrl,
      totalFetched,
      importedCount: writeResult.importedCount,
      updatedCount: writeResult.updatedCount,
      skippedCount: writeResult.skippedCount,
      failedCount: totalFailed,
      durationMs,
      message,
      nextSyncAt: updatedSettings.autoSyncEnabled
        ? new Date(Date.now() + updatedSettings.syncIntervalMinutes * 60 * 1000).toISOString()
        : null,
      errors: allErrors,
      settings: updatedSettings,
      log,
    };
  } catch (err: any) {
    const completedAt = new Date().toISOString();
    const durationMs = Date.now() - startedMs;
    const errorMessage = err?.message || 'Unexpected synchronization failure';

    const updatedSettings = await persistSyncStats({
      lastSyncAt: completedAt,
      lastSyncStatus: 'failed',
      lastSyncMessage: errorMessage,
      lastSyncTrigger: options.trigger,
      lastImportedCount: 0,
      lastUpdatedCount: 0,
      lastSkippedCount: 0,
      lastFailedCount: 1,
      totalFailedCount: currentSettings.totalFailedCount + 1,
    });

    const log = await appendSyncLog({
      triggerType: options.trigger,
      triggeredBy,
      feedUrl: activeFeedUrl,
      status: 'failed',
      totalFetched: 0,
      importedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 1,
      durationMs,
      errorMessage,
      startedAt,
      completedAt,
    });

    return {
      success: false,
      status: 'failed',
      feedUrl: activeFeedUrl,
      totalFetched: 0,
      importedCount: 0,
      updatedCount: 0,
      skippedCount: 0,
      failedCount: 1,
      durationMs,
      message: errorMessage,
      errors: [errorMessage],
      settings: updatedSettings,
      log,
    };
  }
}

/**
 * Triggers a single deduplicated synchronization run at a time on the active server instance.
 */
export async function runBloggerSync(options: {
  trigger: 'manual' | 'cron';
  triggeredBy?: string;
  force?: boolean;
  feedUrlOverride?: string;
}): Promise<IBloggerSyncResult> {
  if (globalThis.__ACTIVE_BLOGGER_SYNC__) {
    return globalThis.__ACTIVE_BLOGGER_SYNC__;
  }

  const syncPromise = executeBloggerSyncInternal(options).finally(() => {
    globalThis.__ACTIVE_BLOGGER_SYNC__ = null;
  });

  globalThis.__ACTIVE_BLOGGER_SYNC__ = syncPromise;
  return syncPromise;
}
