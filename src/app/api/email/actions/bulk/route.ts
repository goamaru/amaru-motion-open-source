import { NextRequest, NextResponse } from "next/server";
import { requireAuth } from "@/lib/auth-guard";
import {
  parseBulkEmailTargets,
  runBulkEmailAction,
} from "@/lib/email-bulk-actions";
import { trashThread, untrashThread } from "@/lib/google-gmail";
import {
  GOOGLE_REAUTH_CODE,
  isGoogleReauthError,
  isGoogleScopeError,
} from "@/lib/google-reauth";
import { googleReauthResponse } from "@/lib/google-reauth-response";

type BulkEmailAction = "trash" | "untrash";

const VALID_ACTIONS = new Set<BulkEmailAction>(["trash", "untrash"]);

/**
 * POST /api/email/actions/bulk — Move up to 100 Gmail conversations to or from Trash.
 * Body: { action: "trash" | "untrash", targets: Array<{ messageId, threadId }> }
 */
export async function POST(req: NextRequest) {
  const authError = await requireAuth();
  if (authError) return authError;

  try {
    const body = await req.json();
    const action = body?.action;
    if (typeof action !== "string" || !VALID_ACTIONS.has(action as BulkEmailAction)) {
      return NextResponse.json(
        { error: "action must be 'trash' or 'untrash'" },
        { status: 400 }
      );
    }

    const parsedTargets = parseBulkEmailTargets(body?.targets);
    if (!parsedTargets.ok) {
      return NextResponse.json({ error: parsedTargets.error }, { status: 400 });
    }

    const result = await runBulkEmailAction(parsedTargets.targets, async (target) => {
      if (action === "trash") {
        await trashThread(target.threadId);
      } else {
        await untrashThread(target.threadId);
      }
    });

    const authFailure = result.failed.find(
      ({ error }) => isGoogleScopeError(error) || isGoogleReauthError(error)
    );

    if (authFailure && result.succeeded.length === 0) {
      if (isGoogleScopeError(authFailure.error)) {
        return NextResponse.json(
          {
            error: "Google permissions are out of date. Reconnect Google to grant Gmail write access.",
            code: GOOGLE_REAUTH_CODE,
          },
          { status: 403 }
        );
      }
      return googleReauthResponse();
    }

    if (result.failed.length > 0) {
      console.error("Some bulk email actions failed", {
        action,
        failedThreadIds: result.failed.map(({ target }) => target.threadId),
      });
    }

    return NextResponse.json({
      ok: result.failed.length === 0,
      action,
      succeededThreadIds: result.succeeded.map((target) => target.threadId),
      failedThreadIds: result.failed.map(({ target }) => target.threadId),
      ...(authFailure ? { code: GOOGLE_REAUTH_CODE } : {}),
    });
  } catch (error) {
    console.error("Bulk email action failed:", error);

    if (isGoogleScopeError(error)) {
      return NextResponse.json(
        {
          error: "Google permissions are out of date. Reconnect Google to grant Gmail write access.",
          code: GOOGLE_REAUTH_CODE,
        },
        { status: 403 }
      );
    }

    if (isGoogleReauthError(error)) {
      return googleReauthResponse();
    }

    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Bulk action failed" },
      { status: 500 }
    );
  }
}
