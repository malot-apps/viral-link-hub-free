import { NextRequest, NextResponse } from 'next/server';
import { runBloggerSync, verifyCronAuthorization } from '@/lib/blogger-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Secure Scheduled Blogger Auto-Sync Endpoint
 *
 * - GET  /api/v1/cron/blogger-sync (invoked automatically by Vercel Cron)
 * - POST /api/v1/cron/blogger-sync (invoked by external schedulers / GitHub Actions)
 *
 * Authentication:
 *   Authorization: Bearer <CRON_SECRET | BLOGGER_SYNC_SECRET>
 *   (or x-cron-secret: <secret> header). Query-string tokens are intentionally rejected.
 *
 * Optional query param:
 *   ?force=true — bypasses the auto-sync toggle and interval gate (still requires valid auth header).
 */
async function handleScheduledSync(req: NextRequest, method: 'GET' | 'POST') {
  // Never accept secrets in URL query parameters
  if (req.nextUrl.searchParams.has('secret') || req.nextUrl.searchParams.has('token')) {
    return NextResponse.json(
      {
        success: false,
        error: 'Secrets must be passed in the Authorization Bearer header, never in the query string.',
      },
      { status: 400 }
    );
  }

  const auth = verifyCronAuthorization(req.headers);
  if (!auth.authorized) {
    return NextResponse.json(
      { success: false, error: auth.reason || 'Unauthorized' },
      { status: auth.statusCode || 401 }
    );
  }

  const force = req.nextUrl.searchParams.get('force') === 'true';
  const triggeredBy = req.headers.get('user-agent')?.toLowerCase().includes('vercel-cron')
    ? 'vercel-cron'
    : `cron-${method.toLowerCase()}`;

  try {
    const result = await runBloggerSync({
      trigger: 'cron',
      triggeredBy,
      force,
    });

    return NextResponse.json(
      {
        success: result.success,
        skipped: Boolean(result.skipped),
        reason: result.reason,
        status: result.status,
        totalFetched: result.totalFetched,
        importedCount: result.importedCount,
        updatedCount: result.updatedCount,
        skippedCount: result.skippedCount,
        failedCount: result.failedCount,
        durationMs: result.durationMs,
        message: result.message,
        nextSyncAt: result.nextSyncAt,
      },
      {
        status: result.success ? 200 : 502,
        headers: { 'Cache-Control': 'no-store' },
      }
    );
  } catch (error: any) {
    console.error('[Cron Blogger Sync Error]:', error?.message);
    return NextResponse.json(
      { success: false, error: 'Scheduled Blogger sync encountered an unexpected error' },
      { status: 500, headers: { 'Cache-Control': 'no-store' } }
    );
  }
}

export async function GET(req: NextRequest) {
  return handleScheduledSync(req, 'GET');
}

export async function POST(req: NextRequest) {
  return handleScheduledSync(req, 'POST');
}
