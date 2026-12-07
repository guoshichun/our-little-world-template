import { handleManualSleep } from "@/features/health/manual-sleep-api";

export const runtime = "nodejs";

type Context = { params: Promise<{ profileId: string }> };

export async function GET(request: Request, { params }: Context) {
  return handleManualSleep(request, (await params).profileId);
}

export async function POST(request: Request, { params }: Context) {
  return handleManualSleep(request, (await params).profileId);
}
