import { uploadAttachment } from "@/features/attachments/handlers";

export const dynamic = "force-dynamic";
export async function POST(request: Request, context: RouteContext<"/api/health/records/[recordId]/attachments">) {
  return uploadAttachment(request, (await context.params).recordId);
}
