'use client';

import React, { useState } from 'react';
import { Newspaper } from 'lucide-react';
import { isSafeExternalHttpUrl } from '@/lib/blogger-utils';

interface BloggerPostImageProps {
  src?: string | null;
  alt: string;
  className?: string;
  priority?: boolean;
  compactFallback?: boolean;
}

/**
 * Safe image renderer for imported Blogger post thumbnails.
 * Handles arbitrary public HTTPS image CDNs without triggering Next/Image hostname crashes
 * and displays a styled dark fallback whenever a post has no thumbnail or the remote image fails.
 */
export default function BloggerPostImage({
  src,
  alt,
  className = 'h-full w-full object-cover',
  priority = false,
  compactFallback = false,
}: BloggerPostImageProps) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const safeSrc = src && isSafeExternalHttpUrl(src) ? src.trim() : null;
  const shouldRenderImg = Boolean(safeSrc && failedSrc !== safeSrc);

  if (!shouldRenderImg || !safeSrc) {
    return (
      <div
        role="img"
        aria-label={alt}
        className="flex h-full w-full flex-col items-center justify-center bg-gradient-to-br from-zinc-900 via-[#15121d] to-[#1e0c10] text-zinc-400 select-none"
      >
        <div
          className={`flex items-center justify-center rounded-xl border border-white/10 bg-white/5 ${
            compactFallback ? 'h-7 w-7' : 'h-12 w-12 mb-2'
          }`}
        >
          <Newspaper className={`${compactFallback ? 'h-3.5 w-3.5' : 'h-6 w-6'} text-amber-400`} />
        </div>
        {!compactFallback && (
          <span className="px-3 text-center text-[10px] font-semibold uppercase tracking-widest text-zinc-500">
            No Thumbnail
          </span>
        )}
      </div>
    );
  }

  return (
    /* eslint-disable-next-line @next/next/no-img-element */
    <img
      src={safeSrc}
      alt={alt}
      loading={priority ? 'eager' : 'lazy'}
      decoding="async"
      referrerPolicy="no-referrer"
      onError={() => setFailedSrc(safeSrc)}
      className={className}
    />
  );
}
