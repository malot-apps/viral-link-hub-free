import { NextRequest, NextResponse } from 'next/server';
import { fetchPublishedBloggerPostBySlug } from '@/lib/blogger-service';
import { recordVisitorHeartbeat } from '@/lib/data-service';
import { parseTelegramUser } from '@/lib/telegram-verify';

export const dynamic = 'force-dynamic';

/**
 * Public Blogger Post Detail API
 * GET /api/v1/posts/:slug
 *
 * Strictly returns ONLY published posts. Unpublished, archived, or unknown slugs return 404.
 */
export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ slug: string }> }
) {
  const initDataHeader =
    req.headers.get('x-telegram-init-data') ||
    req.headers.get('authorization')?.replace(/^Telegram\s+/i, '');
  const tgUser = parseTelegramUser(initDataHeader);
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    '127.0.0.1';

  recordVisitorHeartbeat({
    userId: tgUser?.id ? String(tgUser.id) : null,
    ip,
  }).catch(() => {});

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

    return NextResponse.json(
      {
        success: true,
        data: post,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    console.error('[Public Blogger Post Detail GET Error]:', error?.message);
    return NextResponse.json(
      { success: false, error: 'Failed to load post details' },
      { status: 500 }
    );
  }
}
