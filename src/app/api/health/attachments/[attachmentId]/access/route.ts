import { requestAccess } from "@/features/attachments/handlers";

export const dynamic = "force-dynamic";
export async function POST(request: Request, context: RouteContext<"/api/health/attachments/[attachmentId]/access">) {
  return requestAccess(request, (await context.params).attachmentId);
}
