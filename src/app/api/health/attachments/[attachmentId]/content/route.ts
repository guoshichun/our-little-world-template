import { getAttachment } from "@/features/attachments/handlers";

export const dynamic = "force-dynamic";
export async function GET(request: Request, context: RouteContext<"/api/health/attachments/[attachmentId]/content">) {
  return getAttachment(request, (await context.params).attachmentId);
}
export const HEAD = GET;
