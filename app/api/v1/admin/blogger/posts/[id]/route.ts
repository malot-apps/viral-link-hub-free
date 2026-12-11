import { NextRequest, NextResponse } from 'next/server';
import { verifyAdminSession } from '@/lib/admin-auth';
import { isAdminMutationOriginValid } from '@/lib/security';
import { logAdminAction } from '@/lib/data-service';
import {
  deleteAdminBloggerPost,
  updateAdminBloggerPost,
} from '@/lib/blogger-service';
import { BloggerPostStatus } from '@/lib/types';

export const dynamic = 'force-dynamic';

/**
 * Admin Individual Imported Blogger Post Management API
 * PATCH  /api/v1/admin/blogger/posts/:id — Update title, thumbnailUrl, or status
 * DELETE /api/v1/admin/blogger/posts/:id — Remove an imported post
 */
export async function PATCH(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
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

  const { id } = await params;
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    '127.0.0.1';
  const userAgent = req.headers.get('user-agent') || 'AdminBrowser/1.0';

  try {
    const body = await req.json();
    const updates: {
      title?: string;
      thumbnailUrl?: string | null;
      status?: BloggerPostStatus;
    } = {};

    if (body.title !== undefined) {
      updates.title = String(body.title);
    }
    if (body.thumbnailUrl !== undefined) {
      updates.thumbnailUrl = body.thumbnailUrl === null ? null : String(body.thumbnailUrl);
    }
    if (body.status !== undefined) {
      if (!['published', 'unpublished', 'archived'].includes(body.status)) {
        return NextResponse.json(
          { success: false, error: 'Status must be published, unpublished, or archived' },
          { status: 400 }
        );
      }
      updates.status = body.status as BloggerPostStatus;
    }

    if (Object.keys(updates).length === 0) {
      return NextResponse.json(
        { success: false, error: 'No valid update fields supplied' },
        { status: 400 }
      );
    }

    const updated = await updateAdminBloggerPost(id, updates);
    if (!updated) {
      return NextResponse.json(
        { success: false, error: 'Imported post not found' },
        { status: 404 }
      );
    }

    await logAdminAction({
      admin: admin.username,
      action: 'blogger_post_updated',
      target: `${updated.title} (${updated.slug})`,
      metadata: { fields: Object.keys(updates), status: updated.status },
      ip,
      userAgent,
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      message: 'Post updated successfully',
      data: updated,
    });
  } catch (error: any) {
    const msg = error?.message || 'Failed to update imported post';
    const isValidation =
      msg.includes('empty') || msg.includes('Invalid') || msg.includes('Status');
    return NextResponse.json(
      { success: false, error: msg },
      { status: isValidation ? 400 : 500 }
    );
  }
}

export async function DELETE(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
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

  const { id } = await params;
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    '127.0.0.1';
  const userAgent = req.headers.get('user-agent') || 'AdminBrowser/1.0';

  try {
    const removed = await deleteAdminBloggerPost(id);
    if (!removed) {
      return NextResponse.json(
        { success: false, error: 'Imported post not found' },
        { status: 404 }
      );
    }

    await logAdminAction({
      admin: admin.username,
      action: 'blogger_post_deleted',
      target: `${removed.title} (${removed.slug})`,
      metadata: { bloggerPostId: removed.bloggerPostId },
      ip,
      userAgent,
    }).catch(() => {});

    return NextResponse.json({
      success: true,
      message: 'Imported post deleted successfully',
      data: { id: removed.id },
    });
  } catch (error: any) {
    console.error('[Admin Blogger Post DELETE Error]:', error?.message);
    return NextResponse.json(
      { success: false, error: error?.message || 'Failed to delete imported post' },
      { status: 500 }
    );
  }
}
