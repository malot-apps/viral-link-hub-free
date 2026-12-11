'use client';

import React, { useState, useEffect, useCallback } from 'react';
import Link from 'next/link';
import {
  Rss,
  RefreshCw,
  Save,
  CheckCircle2,
  AlertTriangle,
  XCircle,
  Clock,
  ExternalLink,
  Eye,
  EyeOff,
  Edit2,
  Trash2,
  Search,
  Database,
  ShieldCheck,
  Wand2,
  X,
  ArrowUpRight,
  Archive,
  History,
  Check,
  Copy,
} from 'lucide-react';
import {
  BloggerPostStatus,
  IBloggerPost,
  IBloggerPostCounts,
  IBloggerSyncLog,
  IBloggerSyncSettings,
} from '@/lib/types';
import {
  BLOGGER_SYNC_INTERVAL_OPTIONS,
  formatBloggerDate,
  formatBloggerDateTime,
  isSafeExternalHttpUrl,
  suggestBloggerFeedUrl,
} from '@/lib/blogger-utils';
import BloggerPostImage from '@/components/BloggerPostImage';

interface AdminBloggerTabProps {
  appMode?: 'production' | 'demo';
  onAuditChanged?: () => void;
}

const EMPTY_SETTINGS: IBloggerSyncSettings = {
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
  updatedAt: '',
};

const EMPTY_COUNTS: IBloggerPostCounts = {
  total: 0,
  published: 0,
  unpublished: 0,
  archived: 0,
};

function renderStatusBadge(status: string) {
  switch (status) {
    case 'success':
    case 'published':
      return (
        <span className="inline-flex items-center gap-1 rounded-md border border-emerald-500/30 bg-emerald-500/10 px-2 py-0.5 text-[11px] font-semibold text-emerald-400 capitalize">
          <CheckCircle2 className="h-3 w-3" />
          {status}
        </span>
      );
    case 'partial':
    case 'unpublished':
      return (
        <span className="inline-flex items-center gap-1 rounded-md border border-amber-500/30 bg-amber-500/10 px-2 py-0.5 text-[11px] font-semibold text-amber-300 capitalize">
          <AlertTriangle className="h-3 w-3" />
          {status}
        </span>
      );
    case 'failed':
      return (
        <span className="inline-flex items-center gap-1 rounded-md border border-red-500/30 bg-red-500/10 px-2 py-0.5 text-[11px] font-semibold text-red-400 capitalize">
          <XCircle className="h-3 w-3" />
          {status}
        </span>
      );
    case 'running':
      return (
        <span className="inline-flex items-center gap-1 rounded-md border border-sky-500/30 bg-sky-500/10 px-2 py-0.5 text-[11px] font-semibold text-sky-400 capitalize">
          <RefreshCw className="h-3 w-3 animate-spin" />
          Syncing
        </span>
      );
    case 'archived':
    case 'skipped':
    default:
      return (
        <span className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/5 px-2 py-0.5 text-[11px] font-semibold text-slate-400 capitalize">
          <Clock className="h-3 w-3" />
          {status || 'idle'}
        </span>
      );
  }
}

export default function AdminBloggerTab({ appMode = 'production', onAuditChanged }: AdminBloggerTabProps) {
  const [settings, setSettings] = useState<IBloggerSyncSettings>(EMPTY_SETTINGS);
  const [feedUrlInput, setFeedUrlInput] = useState('');
  const [autoSyncInput, setAutoSyncInput] = useState(false);
  const [intervalInput, setIntervalInput] = useState(15);

  const [counts, setCounts] = useState<IBloggerPostCounts>(EMPTY_COUNTS);
  const [posts, setPosts] = useState<IBloggerPost[]>([]);
  const [logs, setLogs] = useState<IBloggerSyncLog[]>([]);
  const [storageBackend, setStorageBackend] = useState<'supabase' | 'memory'>(
    appMode === 'production' ? 'supabase' : 'memory'
  );
  const [cronSecretConfigured, setCronSecretConfigured] = useState(false);
  const [cronEndpoint, setCronEndpoint] = useState('/api/v1/cron/blogger-sync');

  const [statusFilter, setStatusFilter] = useState<'all' | BloggerPostStatus>('all');
  const [searchQuery, setSearchQuery] = useState('');

  const [isLoadingConfig, setIsLoadingConfig] = useState(true);
  const [isLoadingPosts, setIsLoadingPosts] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isSyncing, setIsSyncing] = useState(false);
  const [copiedCron, setCopiedCron] = useState(false);

  const [feedback, setFeedback] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const [syncErrors, setSyncErrors] = useState<string[]>([]);

  // Edit modal state (metadata only — no HTML/body fields exist)
  const [editingPost, setEditingPost] = useState<IBloggerPost | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editThumb, setEditThumb] = useState('');
  const [editStatus, setEditStatus] = useState<BloggerPostStatus>('published');
  const [isSavingPost, setIsSavingPost] = useState(false);
  const [editError, setEditError] = useState('');

  // Delete confirmation modal
  const [deletingPost, setDeletingPost] = useState<IBloggerPost | null>(null);
  const [isDeletingPost, setIsDeletingPost] = useState(false);

  const loadConfigAndLogs = useCallback(async () => {
    setIsLoadingConfig(true);
    try {
      const res = await fetch('/api/v1/admin/blogger', { cache: 'no-store' });
      const json = await res.json();
      if (json.success && json.data) {
        const loaded: IBloggerSyncSettings = json.data.settings;
        setSettings(loaded);
        setFeedUrlInput(loaded.feedUrl || '');
        setAutoSyncInput(Boolean(loaded.autoSyncEnabled));
        setIntervalInput(loaded.syncIntervalMinutes || 15);
        setCounts(json.data.counts || EMPTY_COUNTS);
        setLogs(Array.isArray(json.data.recentLogs) ? json.data.recentLogs : []);
        if (json.data.storageBackend) setStorageBackend(json.data.storageBackend);
        setCronSecretConfigured(Boolean(json.data.cronSecretConfigured));
        if (json.data.cronEndpoint) setCronEndpoint(json.data.cronEndpoint);
      } else {
        setFeedback({ type: 'error', text: json.error || 'Failed to load Blogger settings.' });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Network error loading Blogger settings.' });
    } finally {
      setIsLoadingConfig(false);
    }
  }, []);

  const loadPosts = useCallback(async (overrideStatus?: 'all' | BloggerPostStatus, overrideSearch?: string) => {
    setIsLoadingPosts(true);
    try {
      const st = overrideStatus ?? statusFilter;
      const q = overrideSearch ?? searchQuery;
      const params = new URLSearchParams();
      params.set('status', st);
      if (q.trim()) params.set('search', q.trim());
      params.set('limit', '100');

      const res = await fetch(`/api/v1/admin/blogger/posts?${params.toString()}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (json.success) {
        setPosts(Array.isArray(json.data) ? json.data : []);
        if (json.counts) setCounts(json.counts);
      } else {
        setFeedback({ type: 'error', text: json.error || 'Failed to load imported posts.' });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Network error loading imported posts.' });
    } finally {
      setIsLoadingPosts(false);
    }
  }, [searchQuery, statusFilter]);

  useEffect(() => {
    loadConfigAndLogs();
  }, [loadConfigAndLogs]);

  useEffect(() => {
    const timer = setTimeout(() => {
      loadPosts();
    }, 180);
    return () => clearTimeout(timer);
  }, [loadPosts]);

  const handleSaveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsSaving(true);
    setFeedback(null);

    try {
      const res = await fetch('/api/v1/admin/blogger', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          feedUrl: feedUrlInput.trim(),
          autoSyncEnabled: autoSyncInput,
          syncIntervalMinutes: Number(intervalInput),
        }),
      });
      const json = await res.json();
      if (res.ok && json.success && json.data) {
        setSettings(json.data);
        setFeedUrlInput(json.data.feedUrl || '');
        setAutoSyncInput(Boolean(json.data.autoSyncEnabled));
        setIntervalInput(json.data.syncIntervalMinutes || 15);
        setFeedback({ type: 'success', text: 'Blogger Auto Publisher settings saved.' });
        onAuditChanged?.();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Could not save settings.' });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Network error saving settings.' });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSyncNow = async () => {
    setIsSyncing(true);
    setFeedback(null);
    setSyncErrors([]);

    try {
      const res = await fetch('/api/v1/admin/blogger/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          feedUrl: feedUrlInput.trim(),
          autoSyncEnabled: autoSyncInput,
          syncIntervalMinutes: Number(intervalInput),
        }),
      });
      const json = await res.json();

      if (json.settings) {
        setSettings(json.settings);
        setFeedUrlInput(json.settings.feedUrl || feedUrlInput.trim());
      }
      if (json.counts) {
        setCounts(json.counts);
      }
      if (Array.isArray(json.errors) && json.errors.length > 0) {
        setSyncErrors(json.errors);
      }

      if (json.success) {
        setFeedback({
          type: json.status === 'partial' ? 'warning' : 'success',
          text: json.message || 'Synchronization completed.',
        });
      } else {
        setFeedback({
          type: 'error',
          text: json.error || json.message || 'Blogger feed synchronization failed.',
        });
      }

      await Promise.all([loadPosts(), loadLogsOnly()]);
      onAuditChanged?.();
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Network error triggering sync.' });
    } finally {
      setIsSyncing(false);
    }
  };

  const loadLogsOnly = async () => {
    try {
      const res = await fetch('/api/v1/admin/blogger/logs?limit=15', { cache: 'no-store' });
      const json = await res.json();
      if (json.success && Array.isArray(json.data)) {
        setLogs(json.data);
      }
    } catch {
      // non-fatal
    }
  };

  const handleQuickStatusChange = async (post: IBloggerPost, nextStatus: BloggerPostStatus) => {
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/admin/blogger/posts/${post.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: nextStatus }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setFeedback({
          type: 'success',
          text: `Marked "${post.title}" as ${nextStatus}.`,
        });
        await loadPosts();
        onAuditChanged?.();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Failed to update post status.' });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Network error updating post.' });
    }
  };

  const openEditModal = (post: IBloggerPost) => {
    setEditingPost(post);
    setEditTitle(post.title);
    setEditThumb(post.thumbnailUrl || '');
    setEditStatus(post.status);
    setEditError('');
  };

  const handleSaveEditPost = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingPost) return;
    if (!editTitle.trim()) {
      setEditError('Post title is required.');
      return;
    }

    setIsSavingPost(true);
    setEditError('');

    try {
      const res = await fetch(`/api/v1/admin/blogger/posts/${editingPost.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: editTitle.trim(),
          thumbnailUrl: editThumb.trim() ? editThumb.trim() : null,
          status: editStatus,
        }),
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setEditingPost(null);
        setFeedback({ type: 'success', text: 'Imported post updated.' });
        await loadPosts();
        onAuditChanged?.();
      } else {
        setEditError(json.error || 'Failed to save changes.');
      }
    } catch (err: any) {
      setEditError(err?.message || 'Network error updating post.');
    } finally {
      setIsSavingPost(false);
    }
  };

  const handleDeletePost = async () => {
    if (!deletingPost) return;
    setIsDeletingPost(true);
    try {
      const res = await fetch(`/api/v1/admin/blogger/posts/${deletingPost.id}`, {
        method: 'DELETE',
      });
      const json = await res.json();
      if (res.ok && json.success) {
        setFeedback({ type: 'success', text: `Deleted "${deletingPost.title}".` });
        setDeletingPost(null);
        await loadPosts();
        onAuditChanged?.();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Failed to delete post.' });
      }
    } catch (err: any) {
      setFeedback({ type: 'error', text: err?.message || 'Network error deleting post.' });
    } finally {
      setIsDeletingPost(false);
    }
  };

  const suggestedUrl = feedUrlInput.trim() ? suggestBloggerFeedUrl(feedUrlInput) : '';
  const showFeedUrlSuggestion = Boolean(suggestedUrl && suggestedUrl !== feedUrlInput.trim());

  const handleCopyCronPath = () => {
    if (typeof window === 'undefined' || !navigator?.clipboard) return;
    const fullUrl = `${window.location.origin}${cronEndpoint}`;
    navigator.clipboard.writeText(fullUrl).then(() => {
      setCopiedCron(true);
      setTimeout(() => setCopiedCron(false), 2000);
    }).catch(() => {});
  };

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="flex flex-col gap-4 rounded-2xl border border-white/10 bg-[#131722]/90 p-5 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3.5">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-amber-500/30 bg-amber-500/15 text-amber-400">
            <Rss className="h-5 w-5" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h2 className="text-lg font-bold text-white">Blogger Auto Publisher</h2>
              {renderStatusBadge(isSyncing ? 'running' : settings.lastSyncStatus)}
            </div>
            <p className="mt-0.5 text-xs text-slate-400">
              Syncs only title, single main thumbnail, reference URL, and publish date from your Blogger RSS/Atom feed. Article HTML and embedded content are never imported.
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <span
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[11px] font-medium ${
              storageBackend === 'supabase'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
                : 'border-amber-500/30 bg-amber-500/10 text-amber-300'
            }`}
          >
            <Database className="h-3.5 w-3.5" />
            {storageBackend === 'supabase' ? 'Supabase: blogger_posts' : 'Preview Session Store'}
          </span>

          <button
            type="button"
            onClick={handleSyncNow}
            disabled={isSyncing || isLoadingConfig}
            className="inline-flex items-center gap-2 rounded-xl bg-[#e50914] px-4 py-2 text-xs font-bold text-white shadow-lg shadow-red-600/20 transition hover:bg-red-700 disabled:cursor-not-allowed disabled:opacity-60"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${isSyncing ? 'animate-spin' : ''}`} />
            <span>{isSyncing ? 'Syncing Feed...' : 'Sync Now'}</span>
          </button>
        </div>
      </div>

      {/* Feedback Banner */}
      {feedback && (
        <div
          className={`flex items-start justify-between gap-3 rounded-xl border px-4 py-3 text-xs ${
            feedback.type === 'success'
              ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-300'
              : feedback.type === 'warning'
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-200'
              : 'border-red-500/30 bg-red-500/10 text-red-300'
          }`}
        >
          <div className="space-y-1">
            <p className="font-medium">{feedback.text}</p>
            {syncErrors.length > 0 && (
              <ul className="list-disc pl-4 text-[11px] opacity-90 space-y-0.5">
                {syncErrors.slice(0, 5).map((err, idx) => (
                  <li key={idx}>{err}</li>
                ))}
              </ul>
            )}
          </div>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="rounded p-0.5 hover:bg-white/10"
            aria-label="Dismiss notification"
          >
            <X className="h-3.5 w-3.5" />
          </button>
        </div>
      )}

      {/* Last Sync Summary & Counts Grid */}
      <div className="grid grid-cols-2 gap-3 sm:grid-cols-4 lg:grid-cols-6">
        <div className="col-span-2 rounded-2xl border border-white/10 bg-[#131722]/80 p-4">
          <div className="flex items-center justify-between text-[11px] font-medium text-slate-400">
            <span>Last Sync Status</span>
            {settings.lastSyncTrigger && (
              <span className="uppercase tracking-wider text-slate-500">
                {settings.lastSyncTrigger}
              </span>
            )}
          </div>
          <div className="mt-2 flex items-center gap-2">
            {renderStatusBadge(isSyncing ? 'running' : settings.lastSyncStatus)}
            <span className="text-xs font-semibold text-white">
              {formatBloggerDateTime(settings.lastSyncAt)}
            </span>
          </div>
          <p className="mt-2 line-clamp-2 text-[11px] text-slate-400">
            {settings.lastSyncMessage || 'No sync run recorded yet.'}
          </p>
        </div>

        <div className="rounded-2xl border border-emerald-500/20 bg-[#131722]/80 p-4">
          <p className="text-[11px] font-medium text-slate-400">Imported</p>
          <p className="mt-1.5 text-2xl font-black tabular-nums text-emerald-400">
            {settings.lastImportedCount}
          </p>
          <p className="mt-1 text-[10px] text-slate-500 tabular-nums">
            Total: {settings.totalImportedCount.toLocaleString()}
          </p>
        </div>

        <div className="rounded-2xl border border-sky-500/20 bg-[#131722]/80 p-4">
          <p className="text-[11px] font-medium text-slate-400">Updated</p>
          <p className="mt-1.5 text-2xl font-black tabular-nums text-sky-400">
            {settings.lastUpdatedCount}
          </p>
          <p className="mt-1 text-[10px] text-slate-500 tabular-nums">
            Total: {settings.totalUpdatedCount.toLocaleString()}
          </p>
        </div>

        <div className="rounded-2xl border border-white/10 bg-[#131722]/80 p-4">
          <p className="text-[11px] font-medium text-slate-400">Skipped</p>
          <p className="mt-1.5 text-2xl font-black tabular-nums text-slate-200">
            {settings.lastSkippedCount}
          </p>
          <p className="mt-1 text-[10px] text-slate-500 tabular-nums">
            Total: {settings.totalSkippedCount.toLocaleString()}
          </p>
        </div>

        <div className="rounded-2xl border border-red-500/20 bg-[#131722]/80 p-4">
          <p className="text-[11px] font-medium text-slate-400">Failed</p>
          <p className="mt-1.5 text-2xl font-black tabular-nums text-red-400">
            {settings.lastFailedCount}
          </p>
          <p className="mt-1 text-[10px] text-slate-500 tabular-nums">
            Total: {settings.totalFailedCount.toLocaleString()}
          </p>
        </div>
      </div>

      {/* Feed Configuration Form */}
      <form
        onSubmit={handleSaveSettings}
        className="rounded-2xl border border-white/10 bg-[#131722]/80 p-5 space-y-5"
      >
        <div className="flex flex-col gap-2 border-b border-white/10 pb-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-bold text-white">Feed & Schedule Configuration</h3>
            <p className="text-[11px] text-slate-400">
              Supports standard Blogger Atom (<code className="text-slate-300">/feeds/posts/default</code>) and RSS 2.0 (<code className="text-slate-300">/feeds/posts/default?alt=rss</code>) feeds, including custom domains.
            </p>
          </div>
          <span className="inline-flex items-center gap-1.5 text-[11px] text-slate-400">
            <ShieldCheck className={`h-3.5 w-3.5 ${cronSecretConfigured ? 'text-emerald-400' : 'text-amber-400'}`} />
            {cronSecretConfigured ? 'Cron secret configured' : 'Set CRON_SECRET for scheduled runs'}
          </span>
        </div>

        <div className="grid grid-cols-1 gap-4 lg:grid-cols-12">
          {/* Feed URL */}
          <div className="lg:col-span-6 space-y-1.5">
            <label htmlFor="blogger-feed-url" className="block text-xs font-semibold text-slate-300">
              Blogger Feed URL
            </label>
            <input
              id="blogger-feed-url"
              type="url"
              value={feedUrlInput}
              onChange={(e) => setFeedUrlInput(e.target.value)}
              placeholder="https://yourblog.blogspot.com/feeds/posts/default"
              className="w-full rounded-xl border border-white/10 bg-[#0b0d13] px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:border-[#e50914] focus:outline-none"
            />
            {showFeedUrlSuggestion && (
              <button
                type="button"
                onClick={() => setFeedUrlInput(suggestedUrl)}
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-amber-400 hover:text-amber-300"
              >
                <Wand2 className="h-3 w-3" />
                Use standard Blogger feed path: <span className="underline break-all">{suggestedUrl}</span>
              </button>
            )}
          </div>

          {/* Sync Interval */}
          <div className="lg:col-span-3 space-y-1.5">
            <label htmlFor="blogger-sync-interval" className="block text-xs font-semibold text-slate-300">
              Sync Interval
            </label>
            <select
              id="blogger-sync-interval"
              value={intervalInput}
              onChange={(e) => setIntervalInput(Number(e.target.value))}
              className="w-full rounded-xl border border-white/10 bg-[#0b0d13] px-3.5 py-2.5 text-xs text-white focus:border-[#e50914] focus:outline-none"
            >
              {BLOGGER_SYNC_INTERVAL_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          {/* Auto-Sync Toggle */}
          <div className="lg:col-span-3 space-y-1.5">
            <span className="block text-xs font-semibold text-slate-300">Auto-Sync Schedule</span>
            <button
              type="button"
              role="switch"
              aria-checked={autoSyncInput}
              onClick={() => setAutoSyncInput((prev) => !prev)}
              className={`flex w-full items-center justify-between rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                autoSyncInput
                  ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-300'
                  : 'border-white/10 bg-[#0b0d13] text-slate-400 hover:text-white'
              }`}
            >
              <span>{autoSyncInput ? 'Auto-Sync ON' : 'Auto-Sync OFF'}</span>
              <span
                className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors ${
                  autoSyncInput ? 'bg-emerald-500' : 'bg-slate-700'
                }`}
              >
                <span
                  className={`inline-block h-3.5 w-3.5 transform rounded-full bg-white transition-transform ${
                    autoSyncInput ? 'translate-x-4.5' : 'translate-x-1'
                  }`}
                />
              </span>
            </button>
          </div>
        </div>

        {/* Vercel Hobby daily cron schedule notice */}
        <div
          className={`flex items-start gap-2.5 rounded-xl border px-3.5 py-2.5 text-[11px] leading-relaxed ${
            intervalInput < 1440
              ? 'border-amber-500/30 bg-amber-500/10 text-amber-200/90'
              : 'border-white/10 bg-[#0b0d13]/80 text-slate-300'
          }`}
        >
          <Clock
            className={`mt-0.5 h-3.5 w-3.5 shrink-0 ${
              intervalInput < 1440 ? 'text-amber-400' : 'text-slate-400'
            }`}
          />
          <p>
            <span className="font-semibold text-white">Vercel Hobby (Free) schedule limit:</span>{' '}
            Vercel Hobby supports only <span className="font-semibold text-white">one scheduled cron run per day</span>{' '}
            (configured for <code className="rounded bg-black/30 px-1 py-0.5 text-[10px] text-slate-200">0 3 * * *</code> — daily within the 03:00–03:59 UTC window).
            {intervalInput < 1440
              ? ' Shorter intervals saved here will only run once daily on Vercel Hobby; use Vercel Pro or an external scheduler sending an authenticated request to run more frequently.'
              : ' Need more frequent automatic syncs? Upgrade to Vercel Pro or call the scheduled endpoint from an external cron service with your CRON_SECRET bearer token.'}{' '}
            You can still use <span className="font-semibold text-white">Sync Now</span> anytime for immediate manual imports.
          </p>
        </div>

        {/* Footer actions + Cron URL note */}
        <div className="flex flex-col gap-3 border-t border-white/5 pt-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-2 text-[11px] text-slate-400">
            <span>Scheduled endpoint:</span>
            <code className="rounded bg-[#0b0d13] px-2 py-1 text-[11px] text-slate-200 border border-white/10">
              GET {cronEndpoint}
            </code>
            <button
              type="button"
              onClick={handleCopyCronPath}
              className="rounded-lg border border-white/10 bg-white/5 p-1 text-slate-300 hover:bg-white/10 hover:text-white"
              title="Copy full cron URL"
            >
              {copiedCron ? <Check className="h-3.5 w-3.5 text-emerald-400" /> : <Copy className="h-3.5 w-3.5" />}
            </button>
          </div>

          <div className="flex items-center gap-2">
            <button
              type="submit"
              disabled={isSaving || isLoadingConfig}
              className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-4 py-2 text-xs font-bold text-white transition hover:bg-white/15 disabled:opacity-60"
            >
              <Save className="h-3.5 w-3.5" />
              <span>{isSaving ? 'Saving...' : 'Save Settings'}</span>
            </button>
          </div>
        </div>
      </form>

      {/* Imported Posts Management */}
      <div className="rounded-2xl border border-white/10 bg-[#131722]/80 overflow-hidden">
        <div className="flex flex-col gap-3 border-b border-white/10 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h3 className="text-sm font-bold text-white">
              Imported Blogger Posts ({counts.total})
            </h3>
            <p className="text-[11px] text-slate-400">
              Only published posts appear on the public homepage catalog and <code className="text-slate-300">/posts/[slug]</code> pages.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-500" />
              <input
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Search title or slug..."
                className="w-48 sm:w-56 rounded-lg border border-white/10 bg-[#0b0d13] py-1.5 pl-8 pr-3 text-xs text-white placeholder-slate-500 focus:border-[#e50914] focus:outline-none"
              />
            </div>

            <button
              type="button"
              onClick={() => loadPosts()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-300 hover:bg-white/10 hover:text-white"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isLoadingPosts ? 'animate-spin' : ''}`} />
              <span>Refresh</span>
            </button>
          </div>
        </div>

        {/* Status Filter Bar */}
        <div className="flex items-center gap-1.5 overflow-x-auto border-b border-white/5 bg-[#0f131d] px-4 py-2.5 scrollbar-none">
          {(
            [
              { id: 'all', label: `All (${counts.total})` },
              { id: 'published', label: `Published (${counts.published})` },
              { id: 'unpublished', label: `Unpublished (${counts.unpublished})` },
              { id: 'archived', label: `Archived (${counts.archived})` },
            ] as const
          ).map((tab) => (
            <button
              key={tab.id}
              type="button"
              onClick={() => setStatusFilter(tab.id)}
              className={`whitespace-nowrap rounded-lg px-3 py-1 text-xs font-semibold transition ${
                statusFilter === tab.id
                  ? 'bg-[#e50914] text-white'
                  : 'text-slate-400 hover:bg-white/5 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        {/* Posts Table / Empty State */}
        {isLoadingPosts ? (
          <div className="p-10 text-center text-xs text-slate-400">
            <RefreshCw className="mx-auto mb-2 h-5 w-5 animate-spin text-slate-500" />
            Loading imported posts...
          </div>
        ) : posts.length === 0 ? (
          <div className="p-10 text-center space-y-2">
            <Rss className="mx-auto h-8 w-8 text-slate-600" />
            <p className="text-sm font-semibold text-slate-300">No imported Blogger posts yet</p>
            <p className="mx-auto max-w-md text-xs text-slate-500">
              {feedUrlInput.trim()
                ? 'Click "Sync Now" to import posts from your configured Blogger RSS/Atom feed, or adjust the search/status filter.'
                : 'Enter your Blogger RSS or Atom feed URL above and click "Sync Now" to automatically fetch and publish posts.'}
            </p>
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-xs">
              <thead className="border-b border-white/10 bg-[#0b0d13]/70 text-[11px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-4 py-3 font-semibold">Post</th>
                  <th className="px-4 py-3 font-semibold">Published</th>
                  <th className="px-4 py-3 font-semibold">Views</th>
                  <th className="px-4 py-3 font-semibold">Status</th>
                  <th className="px-4 py-3 text-right font-semibold">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {posts.map((post) => (
                  <tr key={post.id} className="hover:bg-white/[0.02] transition-colors">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-3">
                        <div className="h-12 w-16 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-zinc-950">
                          <BloggerPostImage
                            src={post.thumbnailUrl}
                            alt={post.title}
                            compactFallback={true}
                          />
                        </div>
                        <div className="min-w-0 max-w-md">
                          <p className="truncate font-semibold text-white">{post.title}</p>
                          <p className="truncate text-[11px] text-slate-500 font-mono">
                            /posts/{post.slug}
                          </p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap text-slate-300">
                      <div>{formatBloggerDate(post.publishedAt)}</div>
                      <div className="text-[10px] text-slate-500">
                        Synced {formatBloggerDate(post.syncedAt)}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap tabular-nums text-slate-300">
                      {post.viewsCount.toLocaleString()}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      {renderStatusBadge(post.status)}
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="flex items-center justify-end gap-1.5">
                        {post.status === 'published' && (
                          <Link
                            href={`/posts/${encodeURIComponent(post.slug)}`}
                            target="_blank"
                            className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
                            title="Open site post page"
                          >
                            <ArrowUpRight className="h-3.5 w-3.5" />
                          </Link>
                        )}
                        {isSafeExternalHttpUrl(post.originalUrl) && (
                          <a
                            href={post.originalUrl}
                            target="_blank"
                            rel="noopener noreferrer nofollow"
                            className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-slate-400 hover:bg-white/10 hover:text-amber-300"
                            title="Open original Blogger reference link"
                          >
                            <ExternalLink className="h-3.5 w-3.5" />
                          </a>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            handleQuickStatusChange(
                              post,
                              post.status === 'published' ? 'unpublished' : 'published'
                            )
                          }
                          className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
                          title={post.status === 'published' ? 'Unpublish post' : 'Publish post'}
                        >
                          {post.status === 'published' ? (
                            <EyeOff className="h-3.5 w-3.5 text-amber-400" />
                          ) : (
                            <Eye className="h-3.5 w-3.5 text-emerald-400" />
                          )}
                        </button>
                        {post.status !== 'archived' && (
                          <button
                            type="button"
                            onClick={() => handleQuickStatusChange(post, 'archived')}
                            className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-slate-400 hover:bg-white/10 hover:text-white"
                            title="Archive post"
                          >
                            <Archive className="h-3.5 w-3.5" />
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => openEditModal(post)}
                          className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-slate-300 hover:bg-white/10 hover:text-sky-400"
                          title="Edit metadata"
                        >
                          <Edit2 className="h-3.5 w-3.5" />
                        </button>
                        <button
                          type="button"
                          onClick={() => setDeletingPost(post)}
                          className="rounded-lg border border-red-500/20 bg-red-500/10 p-1.5 text-red-400 hover:bg-red-500/20"
                          title="Delete post"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Sync Logs History */}
      <div className="rounded-2xl border border-white/10 bg-[#131722]/80 overflow-hidden">
        <div className="flex items-center justify-between border-b border-white/10 p-4">
          <div className="flex items-center gap-2">
            <History className="h-4 w-4 text-slate-400" />
            <h3 className="text-sm font-bold text-white">Recent Sync Logs</h3>
          </div>
          <button
            type="button"
            onClick={loadLogsOnly}
            className="text-xs font-medium text-slate-400 hover:text-white"
          >
            Reload Logs
          </button>
        </div>

        {logs.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            No synchronization runs logged yet.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full min-w-[700px] text-left text-xs">
              <thead className="border-b border-white/10 bg-[#0b0d13]/70 text-[11px] uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="px-4 py-2.5 font-semibold">Timestamp</th>
                  <th className="px-4 py-2.5 font-semibold">Trigger</th>
                  <th className="px-4 py-2.5 font-semibold">Status</th>
                  <th className="px-4 py-2.5 font-semibold">Counts (I / U / S / F)</th>
                  <th className="px-4 py-2.5 font-semibold">Duration</th>
                  <th className="px-4 py-2.5 font-semibold">Notes</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/5">
                {logs.map((log) => (
                  <tr key={log.id} className="hover:bg-white/[0.02]">
                    <td className="px-4 py-2.5 whitespace-nowrap text-slate-300">
                      {formatBloggerDateTime(log.startedAt)}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap text-slate-400 capitalize">
                      {log.triggerType}{' '}
                      <span className="text-[10px] text-slate-500">({log.triggeredBy})</span>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap">
                      {renderStatusBadge(log.status)}
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap font-mono tabular-nums text-[11px]">
                      <span className="text-emerald-400">{log.importedCount}</span>
                      <span className="text-slate-600"> / </span>
                      <span className="text-sky-400">{log.updatedCount}</span>
                      <span className="text-slate-600"> / </span>
                      <span className="text-slate-300">{log.skippedCount}</span>
                      <span className="text-slate-600"> / </span>
                      <span className={log.failedCount > 0 ? 'text-red-400' : 'text-slate-500'}>
                        {log.failedCount}
                      </span>
                    </td>
                    <td className="px-4 py-2.5 whitespace-nowrap tabular-nums text-slate-400">
                      {log.durationMs} ms
                    </td>
                    <td className="px-4 py-2.5 max-w-xs truncate text-[11px] text-slate-400" title={log.errorMessage || log.feedUrl}>
                      {log.errorMessage || `Fetched ${log.totalFetched} entries`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Edit Imported Post Modal (Metadata Only) */}
      {editingPost && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={() => setEditingPost(null)}
        >
          <form
            onSubmit={handleSaveEditPost}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-2xl border border-white/10 bg-[#131722] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center justify-between border-b border-white/10 pb-3">
              <h3 className="text-sm font-bold text-white">Edit Imported Post Metadata</h3>
              <button
                type="button"
                onClick={() => setEditingPost(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-white/10 hover:text-white"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            {editError && (
              <div className="rounded-lg border border-red-500/30 bg-red-500/10 px-3 py-2 text-xs text-red-300">
                {editError}
              </div>
            )}

            <div className="space-y-1.5">
              <label htmlFor="edit-post-title" className="block text-xs font-semibold text-slate-300">
                Title
              </label>
              <input
                id="edit-post-title"
                type="text"
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                required
                maxLength={300}
                className="w-full rounded-xl border border-white/10 bg-[#0b0d13] px-3.5 py-2.5 text-xs text-white focus:border-[#e50914] focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="edit-post-thumb" className="block text-xs font-semibold text-slate-300">
                Main Thumbnail Image URL <span className="text-slate-500">(optional)</span>
              </label>
              <input
                id="edit-post-thumb"
                type="url"
                value={editThumb}
                onChange={(e) => setEditThumb(e.target.value)}
                placeholder="https://blogger.googleusercontent.com/..."
                className="w-full rounded-xl border border-white/10 bg-[#0b0d13] px-3.5 py-2.5 text-xs text-white placeholder-slate-500 focus:border-[#e50914] focus:outline-none"
              />
            </div>

            <div className="space-y-1.5">
              <label htmlFor="edit-post-status" className="block text-xs font-semibold text-slate-300">
                Publication Status
              </label>
              <select
                id="edit-post-status"
                value={editStatus}
                onChange={(e) => setEditStatus(e.target.value as BloggerPostStatus)}
                className="w-full rounded-xl border border-white/10 bg-[#0b0d13] px-3.5 py-2.5 text-xs text-white focus:border-[#e50914] focus:outline-none"
              >
                <option value="published">Published (Visible publicly)</option>
                <option value="unpublished">Unpublished (Hidden from public)</option>
                <option value="archived">Archived (Hidden from public)</option>
              </select>
            </div>

            <div className="rounded-xl border border-white/5 bg-[#0b0d13] px-3.5 py-2.5 text-[11px] text-slate-400 space-y-1">
              <p className="truncate">
                <span className="text-slate-500">Blogger ID:</span>{' '}
                <span className="font-mono text-slate-300">{editingPost.bloggerPostId}</span>
              </p>
              <p className="truncate">
                <span className="text-slate-500">Slug:</span>{' '}
                <span className="font-mono text-slate-300">/posts/{editingPost.slug}</span>
              </p>
            </div>

            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setEditingPost(null)}
                className="rounded-xl border border-white/10 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                type="submit"
                disabled={isSavingPost}
                className="rounded-xl bg-[#e50914] px-4 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-60"
              >
                {isSavingPost ? 'Saving...' : 'Save Changes'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Delete Confirmation Modal */}
      {deletingPost && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/80 p-4 backdrop-blur-sm"
          onClick={() => setDeletingPost(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-red-500/20 bg-[#131722] p-6 shadow-2xl space-y-4"
          >
            <div className="flex items-center gap-3">
              <div className="flex h-10 w-10 items-center justify-center rounded-xl bg-red-500/15 text-red-400">
                <Trash2 className="h-5 w-5" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-white">Delete Imported Post</h3>
                <p className="text-xs text-slate-400">
                  Removes this record from <code className="text-slate-300">blogger_posts</code>.
                </p>
              </div>
            </div>

            <p className="text-xs text-slate-300">
              Are you sure you want to delete <strong className="text-white">{deletingPost.title}</strong>? If it is still present in your RSS/Atom feed, future syncs may re-import it — use <em>Unpublish</em> or <em>Archive</em> to keep it hidden permanently.
            </p>

            <div className="flex items-center justify-end gap-2 pt-1">
              <button
                type="button"
                onClick={() => setDeletingPost(null)}
                className="rounded-xl border border-white/10 px-4 py-2 text-xs font-semibold text-slate-300 hover:bg-white/5"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleDeletePost}
                disabled={isDeletingPost}
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-bold text-white hover:bg-red-700 disabled:opacity-60"
              >
                {isDeletingPost ? 'Deleting...' : 'Delete Post'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
