import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminSession } from '@/lib/admin-auth';
import { isAdminMutationOriginValid } from '@/lib/security';
import { logAdminAction } from '@/lib/data-service';
import {
  fetchBloggerPostCounts,
  runBloggerSync,
  updateBloggerSettings,
} from '@/lib/blogger-service';

export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/**
 * Admin Manual Blogger Sync Endpoint
 * POST /api/v1/admin/blogger/sync
 */
export async function POST(req: NextRequest) {
  const admin = verifyAdminSession(req);
  if (!admin) {
    return NextResponse.json(
      { success: false, error: 'Unauthorized: Administrator session required' },
      { status: 401 }
    );
  }

  if (!isAdminMutationOriginValid(req.headers)) {
    return NextResponse.json(
      { success: false, error: 'Forbidden: Invalid request origin' },
      { status: 403 }
    );
  }

  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    '127.0.0.1';
  const userAgent = req.headers.get('user-agent') || 'AdminBrowser/1.0';

  try {
    const body = await req.json().catch(() => ({}));

    // If admin edited settings right before clicking Sync Now, validate & persist them first
    if (
      body &&
      typeof body === 'object' &&
      (body.feedUrl !== undefined ||
        body.autoSyncEnabled !== undefined ||
        body.syncIntervalMinutes !== undefined)
    ) {
      await updateBloggerSettings({
        ...(typeof body.feedUrl === 'string' ? { feedUrl: body.feedUrl } : {}),
        ...(typeof body.autoSyncEnabled === 'boolean'
          ? { autoSyncEnabled: body.autoSyncEnabled }
          : {}),
        ...(body.syncIntervalMinutes !== undefined
          ? { syncIntervalMinutes: Number(body.syncIntervalMinutes) }
          : {}),
      });
    }

    const result = await runBloggerSync({
      trigger: 'manual',
      triggeredBy: admin.username,
      force: true,
    });

    const counts = await fetchBloggerPostCounts().catch(() => ({
      total: 0,
      published: 0,
      unpublished: 0,
      archived: 0,
    }));

    await logAdminAction({
      admin: admin.username,
      action: 'blogger_sync_triggered',
      target: result.feedUrl || 'Unconfigured feed',
      metadata: {
        status: result.status,
        imported: result.importedCount,
        updated: result.updatedCount,
        skipped: result.skippedCount,
        failed: result.failedCount,
        durationMs: result.durationMs,
      },
      ip,
      userAgent,
    }).catch(() => {});

    return NextResponse.json(
      {
        ...result,
        counts,
      },
      { status: result.success ? 200 : 422 }
    );
  } catch (error: any) {
    console.error('[Admin Blogger Sync POST Error]:', error?.message);
    return NextResponse.json(
      {
        success: false,
        status: 'failed',
        error: error?.message || 'Failed to execute Blogger feed synchronization',
      },
      { status: 400 }
    );
  }
}
