import React from 'react';
import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import {
  fetchPublishedBloggerPostBySlug,
  fetchPublishedBloggerPosts,
} from '@/lib/blogger-service';
import { fetchSettings, fetchVideos } from '@/lib/data-service';
import { CURATED_FALLBACK_VIDEOS, DEFAULT_APP_SETTINGS } from '@/lib/catalog-seed';
import { buildTemplatePostDescription, isSafeExternalHttpUrl } from '@/lib/blogger-utils';
import BloggerPostDetailClient from '@/components/BloggerPostDetailClient';

export const dynamic = 'force-dynamic';

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const decodedSlug = decodeURIComponent(slug || '').trim();

  const [post, settings] = await Promise.all([
    fetchPublishedBloggerPostBySlug(decodedSlug).catch(() => null),
    fetchSettings().catch(() => DEFAULT_APP_SETTINGS),
  ]);

  if (!post) {
    return {
      title: `Post Not Found - ${settings.appName}`,
      robots: { index: false, follow: false },
    };
  }

  const description = buildTemplatePostDescription(settings.appName);
  const ogImages =
    post.thumbnailUrl && isSafeExternalHttpUrl(post.thumbnailUrl)
      ? [{ url: post.thumbnailUrl, alt: post.title }]
      : undefined;

  return {
    title: `${post.title} - ${settings.appName}`,
    description,
    openGraph: {
      title: post.title,
      description,
      type: 'article',
      publishedTime: post.publishedAt,
      images: ogImages,
    },
    twitter: {
      card: ogImages ? 'summary_large_image' : 'summary',
      title: post.title,
      description,
      images: ogImages ? [ogImages[0].url] : undefined,
    },
  };
}

export default async function BloggerPostPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const decodedSlug = decodeURIComponent(slug || '').trim();

  const post = await fetchPublishedBloggerPostBySlug(decodedSlug).catch(() => null);
  if (!post) {
    notFound();
  }

  const [settings, latestPostsResult, videos] = await Promise.all([
    fetchSettings().catch(() => DEFAULT_APP_SETTINGS),
    fetchPublishedBloggerPosts({ limit: 8 }).catch(() => ({ posts: [], total: 0 })),
    fetchVideos().catch(() => CURATED_FALLBACK_VIDEOS),
  ]);

  const relatedPosts = latestPostsResult.posts.filter((item) => item.id !== post.id).slice(0, 6);
  const featuredVideos = videos && videos.length > 0 ? videos : CURATED_FALLBACK_VIDEOS;

  return (
    <BloggerPostDetailClient
      post={post}
      initialSettings={settings}
      relatedPosts={relatedPosts}
      featuredVideos={featuredVideos}
    />
  );
}
