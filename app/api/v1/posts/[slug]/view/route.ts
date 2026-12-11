import { NextRequest, NextResponse } from 'next/server';
import {
  fetchPublishedBloggerPostBySlug,
  incrementPublishedBloggerPostViews,
} from '@/lib/blogger-service';
import { recordAnalyticsEvent } from '@/lib/data-service';
import { parseTelegramUser } from '@/lib/telegram-verify';

export const dynamic = 'force-dynamic';

/**
 * Public Blogger Post View Counter API
 * POST /api/v1/posts/:slug/view
 */
export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const { slug } = await params;

  try {
    const decodedSlug = decodeURIComponent(slug || '').trim();
    const post = await fetchPublishedBloggerPostBySlug(decodedSlug);
    if (!post) {
      return NextResponse.json(
        { success: false, error: 'Post not found' },
        { status: 404 }
      );
    }

    const viewsCount = await incrementPublishedBloggerPostViews(decodedSlug);
    if (viewsCount === null) {
      return NextResponse.json(
        { success: false, error: 'Post not found' },
        { status: 404 }
      );
    }

    const initDataHeader =
      req.headers.get('x-telegram-init-data') ||
      req.headers.get('authorization')?.replace(/^Telegram\s+/i, '');
    const tgUser = parseTelegramUser(initDataHeader);
    const ip =
      req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
      req.headers.get('x-real-ip') ||
      '127.0.0.1';
    const userAgent = req.headers.get('user-agent') || 'WebBrowser';

    recordAnalyticsEvent({
      event: 'content_view',
      userId: tgUser?.id ? String(tgUser.id) : 'guest',
      contentId: `post:${post.id}`,
      source: 'blogger_post',
      placement: 'post_details_page',
      ip,
      userAgent,
      metadata: { slug: post.slug, contentType: 'post' },
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      viewsCount,
    });
  } catch (error: any) {
    console.error('[Public Blogger Post View POST Error]:', error?.message);
    return NextResponse.json(
      { success: false, error: 'Failed to record post view' },
      { status: 500 }
    );
  }
}
