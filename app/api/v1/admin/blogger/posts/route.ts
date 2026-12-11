import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminSession } from '@/lib/admin-auth';
import { fetchAdminBloggerPosts } from '@/lib/blogger-service';
import { BloggerPostStatus } from '@/lib/types';

export const dynamic = 'force-dynamic';

/**
 * Admin Imported Blogger Posts Listing API
 * GET /api/v1/admin/blogger/posts?status=all|published|unpublished|archived&search=&limit=50&offset=0
 */
export async function GET(req: NextRequest) {
  const admin = verifyAdminSession(req);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized: Administrator session required' },
      { status: 401 }
    );
  }

  try {
    const { searchParams } = req.nextUrl;
    const rawStatus = searchParams.get('status') || 'all';
    const status: BloggerPostStatus | 'all' = ['published', 'unpublished', 'archived'].includes(
      rawStatus
    )
      ? (rawStatus as BloggerPostStatus)
      : 'all';
    const search = searchParams.get('search') || undefined;
    const rawLimit = Number.parseInt(searchParams.get('limit') || '50', 10);
    const rawOffset = Number.parseInt(searchParams.get('offset') || '0', 10);

    const limit = Number.isNaN(rawLimit) ? 50 : Math.max(1, Math.min(100, rawLimit));
    const offset = Number.isNaN(rawOffset) ? 0 : Math.max(0, rawOffset);

    const result = await fetchAdminBloggerPosts({ status, search, limit, offset });

    return NextResponse.json(
      {
        success: true,
        count: result.posts.length,
        total: result.total,
        counts: result.counts,
        data: result.posts,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    console.error('[Admin Blogger Posts GET Error]:', error?.message);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to retrieve imported posts' },
      { status: 500 }
    );
  }
}
