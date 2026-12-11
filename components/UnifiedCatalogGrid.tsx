'use client';

import React from 'react';
import Image from 'next/image';
import Link from 'next/link';
import {
  Play,
  Film,
  Newspaper,
  Share2,
  ShieldAlert,
  Calendar,
  ArrowUpRight,
  Eye,
} from 'lucide-react';
import { IVideo, UnifiedCatalogItem } from '@/lib/types';
import { formatBloggerDate } from '@/lib/blogger-utils';
import BloggerPostImage from '@/components/BloggerPostImage';

interface UnifiedCatalogGridProps {
  items: UnifiedCatalogItem[];
  onOpenUnlockModal: (video: IVideo) => void;
  onOpenShare?: (video: IVideo) => void;
  emptyMessage?: string;
  onResetFilters?: () => void;
}

/**
 * Unified responsive catalog grid displaying both existing videos and imported
 * Blogger posts together with distinct Video / Post content-type labels.
 *
 * - Clicking a Video triggers the existing UnlockModal flow unchanged.
 * - Clicking a Post navigates to the site's custom /posts/[slug] details page.
 */
export default function UnifiedCatalogGrid({
  items,
  onOpenUnlockModal,
  onOpenShare,
  emptyMessage = 'No titles or posts match your current filter.',
  onResetFilters,
}: UnifiedCatalogGridProps) {
  if (!items || items.length === 0) {
    return (
      <div className="rounded-xl border border-white/10 bg-zinc-900/40 p-12 text-center text-zinc-400">
        <p className="text-sm">{emptyMessage}</p>
        {onResetFilters && (
          <button
            type="button"
            onClick={onResetFilters}
            className="mt-3 text-xs font-semibold text-[#e50914] hover:underline"
          >
            Reset Filters
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 sm:gap-4">
      {items.map((item) => {
        if (item.kind === 'video') {
          const { video } = item;
          return (
            <div
              key={`video-${video._id}`}
              role="button"
              tabIndex={0}
              onClick={() => onOpenUnlockModal(video)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onOpenUnlockModal(video);
                }
              }}
              className="group relative flex flex-col cursor-pointer overflow-hidden rounded-lg border border-white/5 bg-zinc-900 transition-all duration-200 hover:scale-[1.02] hover:border-white/20 hover:shadow-xl focus:outline-none focus:ring-2 focus:ring-[#e50914]/60"
            >
              <div className="relative aspect-[3/4] w-full overflow-hidden bg-zinc-950">
                <Image
                  src={video.posterUrl}
                  alt={video.title}
                  fill
                  sizes="(max-width: 640px) 180px, (max-width: 1024px) 220px, 240px"
                  className="object-cover transition-transform duration-300 group-hover:scale-105"
                  referrerPolicy="no-referrer"
                />
                <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-zinc-950/20 to-transparent opacity-80 group-hover:opacity-60 transition-opacity" />

                {/* Content-Type Label: VIDEO */}
                <div className="absolute top-2 left-2 inline-flex items-center gap-1 rounded bg-[#e50914]/90 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-white shadow backdrop-blur-sm">
                  <Film className="h-2.5 w-2.5" />
                  <span>Video</span>
                </div>

                {/* Share action */}
                {onOpenShare && (
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      onOpenShare(video);
                    }}
                    className="absolute top-2 right-2 flex h-6 w-6 items-center justify-center rounded-full bg-black/70 text-zinc-300 backdrop-blur-sm transition hover:bg-[#2AABEE] hover:text-white"
                    title="Share Video Link"
                    aria-label={`Share ${video.title}`}
                  >
                    <Share2 className="h-3 w-3" />
                  </button>
                )}

                {/* Hover Quick Play */}
                <div className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100">
                  <div className="flex h-11 w-11 items-center justify-center rounded-full bg-[#e50914] text-white shadow-lg transition-transform group-hover:scale-110">
                    <Play className="h-5 w-5 fill-white ml-0.5" />
                  </div>
                </div>
              </div>

              <div className="flex flex-1 flex-col justify-between p-3 space-y-1.5">
                <div>
                  <h3 className="line-clamp-2 text-xs sm:text-sm font-semibold text-white transition-colors group-hover:text-[#e50914]">
                    {video.title}
                  </h3>
                  <div className="mt-1 flex items-center gap-1.5 text-[10px] sm:text-[11px] text-zinc-400">
                    <span>{video.quality || '1080p'}</span>
                    <span aria-hidden="true" className="text-zinc-600">·</span>
                    <span>{video.fileSize || '1.4 GB'}</span>
                  </div>
                </div>

                <div className="flex items-center justify-between pt-1 text-[10px] sm:text-[11px] text-zinc-500">
                  <span className="tabular-nums">{video.viewsCount.toLocaleString()} views</span>
                  <span className="flex items-center gap-1 font-medium text-amber-400/90">
                    <ShieldAlert className="h-3 w-3" />
                    {video.requiredAdsCount} Ads
                  </span>
                </div>
              </div>
            </div>
          );
        }

        const { post } = item;
        return (
          <Link
            key={`post-${post.id}`}
            href={`/posts/${encodeURIComponent(post.slug)}`}
            className="group relative flex flex-col overflow-hidden rounded-lg border border-white/5 bg-zinc-900 transition-all duration-200 hover:scale-[1.02] hover:border-amber-400/40 hover:shadow-xl focus:outline-none focus:ring-2 focus:ring-amber-400/60"
          >
            <div className="relative aspect-[3/4] w-full overflow-hidden bg-zinc-950">
              <BloggerPostImage
                src={post.thumbnailUrl}
                alt={post.title}
                className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-105"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-zinc-950 via-zinc-950/20 to-transparent opacity-80 group-hover:opacity-60 transition-opacity" />

              {/* Content-Type Label: POST */}
              <div className="absolute top-2 left-2 inline-flex items-center gap-1 rounded bg-amber-500/95 px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wider text-zinc-950 shadow backdrop-blur-sm">
                <Newspaper className="h-2.5 w-2.5" />
                <span>Post</span>
              </div>

              {/* Hover View Post indicator */}
              <div className="absolute inset-0 flex items-center justify-center opacity-0 transition-opacity group-hover:opacity-100">
                <div className="flex h-11 w-11 items-center justify-center rounded-full bg-amber-500 text-zinc-950 shadow-lg transition-transform group-hover:scale-110">
                  <ArrowUpRight className="h-5 w-5" />
                </div>
              </div>
            </div>

            <div className="flex flex-1 flex-col justify-between p-3 space-y-1.5">
              <div>
                <h3 className="line-clamp-2 text-xs sm:text-sm font-semibold text-white transition-colors group-hover:text-amber-400">
                  {post.title}
                </h3>
                <div className="mt-1 flex items-center gap-1 text-[10px] sm:text-[11px] text-zinc-400">
                  <Calendar className="h-3 w-3 shrink-0 text-zinc-500" />
                  <span className="truncate">{formatBloggerDate(post.publishedAt)}</span>
                </div>
              </div>

              <div className="flex items-center justify-between pt-1 text-[10px] sm:text-[11px] text-zinc-500">
                <span className="inline-flex items-center gap-1 tabular-nums">
                  <Eye className="h-3 w-3" />
                  {post.viewsCount.toLocaleString()}
                </span>
                <span className="inline-flex items-center gap-0.5 font-medium text-amber-400/90">
                  Open Post
                  <ArrowUpRight className="h-3 w-3" />
                </span>
              </div>
            </div>
          </Link>
        );
      })}
    </div>
  );
}
