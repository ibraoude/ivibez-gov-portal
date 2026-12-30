// app/api/contractor-bids/attachments — private bid attachments.
//
// POST   multipart { file, opportunityId } -> upload to private
//        storage against the company's OWN submitted bid (submit the
//        bid first; files can be added/removed until the deadline).
// GET    ?id=<attachmentId>&mode=preview|download -> 10-minute
//        signed URL. Own bid files + opportunity documents only;
//        another company's attachment is a 404.
// DELETE ?id=<attachmentId> { captchaToken } -> remove own file
//        before the deadline. Opportunity documents are read-only.
import { NextRequest } from "next/server";
import { secureRoute, RouteError } from "@/lib/security/secure-route";
import { isUuid } from "@/lib/security/validate";
import {
  attachmentSignedUrl,
  deleteAttachment,
  findVisibleOpportunity,
  getBidContext,
  uploadAttachment,
} from "../_shared";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function POST(req: NextRequest) {
  return secureRoute(
    req,
    {
      expectedAction: "contractor_bid_attachment",
      requiredRoles: ["vendor"],
      requireOrg: true,
      logCaptcha: true,
    },
    async ({ user, profile, body, formData }) => {
      const opportunityId = String(
        body?.opportunityId ?? body?.opportunity_id ?? ""
      );
      if (!isUuid(opportunityId)) {
        throw new RouteError("opportunityId is required.", 400);
      }
      const file = formData?.get("file");
      if (!(file instanceof File)) {
        throw new RouteError("Choose a file to upload.", 400);
      }
      const bc = await getBidContext(user, profile);
      const { board, opp, ownBid } = await findVisibleOpportunity(bc, opportunityId);
      if (!ownBid) {
        throw new RouteError(
          "Submit your bid first, then add attachments to it.",
          409
        );
      }
      const attachment = await uploadAttachment(bc, opp, ownBid, file, board);
      return { ok: true, attachment };
    }
  );
}

export async function GET(req: NextRequest) {
  return secureRoute(
    req,
    { requireCaptcha: false, requireOrg: true, requiredRoles: ["vendor"] },
    async ({ user, profile }) => {
      const id = req.nextUrl.searchParams.get("id") ?? "";
      if (!isUuid(id)) throw new RouteError("Attachment not found.", 404);
      const mode =
        req.nextUrl.searchParams.get("mode") === "download"
          ? "download"
          : "preview";
      const bc = await getBidContext(user, profile);
      const result = await attachmentSignedUrl(bc, id, mode);
      return { ok: true, ...result };
    }
  );
}

export async function DELETE(req: NextRequest) {
  return secureRoute(
    req,
    {
      expectedAction: "contractor_bid_attachment_delete",
      requiredRoles: ["vendor"],
      requireOrg: true,
      logCaptcha: true,
    },
    async ({ user, profile }) => {
      const id = req.nextUrl.searchParams.get("id") ?? "";
      if (!isUuid(id)) throw new RouteError("Attachment not found.", 404);
      const bc = await getBidContext(user, profile);
      await deleteAttachment(bc, id);
      return { ok: true };
    }
  );
}
