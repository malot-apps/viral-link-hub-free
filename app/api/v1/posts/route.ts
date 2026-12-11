import { NextRequest, NextResponse } from 'next/server';
import { fetchPublishedBloggerPosts } from '@/lib/blogger-service';

export const dynamic = 'force-dynamic';

/**
 * Public Blogger Posts Listing API
 * GET /api/v1/posts?search=&limit=30&offset=0
 *
 * Strictly returns ONLY published Blogger posts (metadata only — never HTML/body).
 */
export async function GET(req: NextRequest) {
  try {
    const { searchParams } = req.nextUrl;
    const search = searchParams.get('search') || undefined;
    const rawLimit = Number.parseInt(searchParams.get('limit') || '30', 10);
    const rawOffset = Number.parseInt(searchParams.get('offset') || '0', 10);

    const limit = Number.isNaN(rawLimit) ? 30 : Math.max(1, Math.min(100, rawLimit));
    const offset = Number.isNaN(rawOffset) ? 0 : Math.max(0, rawOffset);

    const { posts, total } = await fetchPublishedBloggerPosts({ search, limit, offset });

    return NextResponse.json(
      {
        success: true,
        count: posts.length,
        total,
        limit,
        offset,
        data: posts,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    console.error('[Public Blogger Posts GET Error]:', error?.message);
    return NextResponse.json(
      { success: false, error: 'Failed to load published posts' },
      { status: 500 }
    );
  }
}
