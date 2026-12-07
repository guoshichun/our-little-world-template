import "server-only";
import { privateApiContext } from "@/lib/server/private-data";
import { boundedJson, privateJson } from "@/lib/server/http";
import { healthMode } from "./health-mode";
import { manualSleepConfig } from "./manual-sleep-config";
import { readManualSleep, writeManualSleep } from "./manual-sleep-db";
import { isObject, isUuid, issueSleepIntent, parseSleepChange, verifySleepIntent } from "./manual-sleep-intent";

const errors: Record<number, string> = {
  400: "请求格式错误。", 401: "请先登录。", 403: "没有访问此档案的权限。",
  404: "记录或入口不可用。", 409: "记录已更新，请重新读取后再编辑。",
  410: "本次提交已过期。", 413: "请求内容过大。", 503: "睡眠服务暂时不可用。",
};
const errorResponse = (status: number) => privateJson({ message: errors[status] }, status);

function databaseError(error: unknown) {
  const code = isObject(error) ? error.code : undefined;
  switch (code) {
    case "PT400": case "23514": return 400;
    case "PT403": case "42501": return 403;
    case "PT404": return 404;
    case "PT409": return 409;
    case "PT410": return 410;
    default: return 503;
  }
}

export async function handleManualSleep(request: Request, profileId: string) {
  if (healthMode() !== "v2") return errorResponse(404);
  const config = manualSleepConfig();
  if (!config) return errorResponse(503);
  if (!isUuid(profileId)) return errorResponse(400);
  if (request.method === "POST") {
    const site = request.headers.get("sec-fetch-site");
    if (request.headers.get("origin") !== config.origin || (site !== null && site !== "same-origin")) return errorResponse(403);
  }
  try {
    const context = await privateApiContext();
    if (!context) return errorResponse(401);
    const accountId = context.user.id;
    const allowed = await context.client.from("authorized_users").select("user_id").eq("user_id", accountId)
      .abortSignal(AbortSignal.timeout(5000)).retry(false).maybeSingle();
    if (allowed.error) return errorResponse(503);
    if (allowed.data?.user_id !== accountId) return errorResponse(403);
    const profiles = await context.client.rpc("list_health_profiles").abortSignal(AbortSignal.timeout(5000)).retry(false);
    if (profiles.error) return errorResponse(profiles.error.code === "PT403" ? 403 : 503);
    if (!Array.isArray(profiles.data)) return errorResponse(503);
    if (!profiles.data.some(profile => profile.profile_id === profileId)) return errorResponse(403);
    const scope = { accountId, profileId };

    if (request.method === "GET") {
      const entry = new URL(request.url).searchParams.get("entry");
      if (!isUuid(entry)) return errorResponse(400);
      const row = await readManualSleep(config.db, scope, entry);
      return row ? privateJson({ entry: row }) : errorResponse(404);
    }
    let payload: unknown;
    try {
      if (!/^application\/json(?:\s*;|$)/i.test(request.headers.get("content-type") ?? "")) return errorResponse(400);
      payload = await boundedJson(request, 4096);
    } catch (error) {
      return errorResponse(isObject(error) && error.message === "TOO_LARGE" ? 413 : 400);
    }
    if (!isObject(payload) || Object.keys(payload).length !== 2) return errorResponse(400);
    if (payload.action === "prepare") {
      const change = parseSleepChange(payload.change);
      if (!change) return errorResponse(400);
      return privateJson({ intent: issueSleepIntent(scope, change, config.key) });
    }
    if (payload.action !== "commit") return errorResponse(400);
    const checked = verifySleepIntent(payload.intent, scope, config.key);
    if ("status" in checked) return errorResponse(checked.status);
    const result = await writeManualSleep(config.db, checked.intent);
    return result ? privateJson({ result }) : errorResponse(503);
  } catch (error) {
    return errorResponse(databaseError(error));
  }
}
