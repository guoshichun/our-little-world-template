import { removeAttachment } from "@/features/attachments/handlers";

export const dynamic = "force-dynamic";
export async function DELETE(request: Request, context: RouteContext<"/api/health/attachments/[attachmentId]">) {
  return removeAttachment(request, (await context.params).attachmentId);
}
