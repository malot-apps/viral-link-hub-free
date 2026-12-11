import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminSession } from '@/lib/admin-auth';
import { fetchBloggerSyncLogs } from '@/lib/blogger-service';

export const dynamic = 'force-dynamic';

/**
 * Admin Blogger Sync Logs API
 * GET /api/v1/admin/blogger/logs?limit=25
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
    const rawLimit = Number.parseInt(req.nextUrl.searchParams.get('limit') || '25', 10);
    const limit = Number.isNaN(rawLimit) ? 25 : Math.max(1, Math.min(100, rawLimit));
    const logs = await fetchBloggerSyncLogs(limit);

    return NextResponse.json(
      {
        success: true,
        count: logs.length,
        data: logs,
      },
      { headers: { 'Cache-Control': 'no-store' } }
    );
  } catch (error: any) {
    console.error('[Admin Blogger Logs GET Error]:', error?.message);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to retrieve sync logs' },
      { status: 500 }
    );
  }
}
