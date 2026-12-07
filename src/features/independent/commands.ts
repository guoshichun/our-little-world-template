"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";
import { attachmentActor } from "@/features/attachments/session";
import { reconcileAttachments } from "@/features/attachments/handlers";
import { independentSession } from "./session";
import { recordKinds } from "./record-kinds";

export type CommandState = { message: string; code?: string; ok?: boolean };
export type IndependentCommand = "profile" | "invite" | "accept" | "decline" | "cancel" | "unpair" |
  "save" | "delete" | "share" | "revoke";

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const invalid = { message: "请核对输入后重试。" };

function value(data: FormData, field: string) {
  const input = data.get(field);
  return typeof input === "string" ? input.trim() : "";
}

export async function executeCommand(command: IndependentCommand, _previous: CommandState, data: FormData): Promise<CommandState> {
  const session = await independentSession();
  if (!session) return { message: "请重新登录后重试。" };
  const { client } = session;
  const id = value(data, "id");
  const signal = AbortSignal.timeout(8000);
  try {
    const result = await (async () => {
      switch (command) {
        case "profile": {
          const displayName = value(data, "displayName");
          if (!displayName || displayName.length > 80) return null;
          return client.rpc("olh_update_profile", { p_display_name: displayName }).abortSignal(signal);
        }
        case "invite": {
          const email = value(data, "email");
          if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
          return client.rpc("olh_create_invitation", { p_email: email }).abortSignal(signal);
        }
        case "accept":
        case "decline": {
          const code = value(data, "code");
          if (!/^[a-f0-9]{64}$/.test(code)) return null;
          return client.rpc("olh_respond_invitation", { p_code: code, p_accept: command === "accept" }).abortSignal(signal);
        }
        case "save": {
          const kind = value(data, "kind");
          const title = value(data, "title");
          const notes = value(data, "notes");
          const date = value(data, "date");
          if ((id && !uuid.test(id)) || !Object.hasOwn(recordKinds, kind) || !title || title.length > 120 ||
              notes.length > 4000 || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return null;
          return client.rpc("olh_save_record", { p_id: id || null, p_kind: kind, p_title: title, p_notes: notes,
            p_recorded_on: date }).abortSignal(signal);
        }
        case "cancel": return uuid.test(id) ? client.rpc("olh_cancel_invitation", { p_invitation: id }).abortSignal(signal) : null;
        case "unpair": return uuid.test(id) ? client.rpc("olh_end_pairing", { p_pairing: id }).abortSignal(signal) : null;
        case "delete": return uuid.test(id) ? client.rpc("olh_remove_record", { p_record: id }).abortSignal(signal) : null;
        case "share": return uuid.test(id) ? client.rpc("olh_share_record", { p_record: id }).abortSignal(signal) : null;
        case "revoke": return uuid.test(id) ? client.rpc("olh_revoke_share", { p_grant: id }).abortSignal(signal) : null;
        default: return null;
      }
    })();
    if (!result) return invalid;
    if (result.error) {
      const code = result.error.code;
      if (code === "DEMO") return { message: "演示数据只供预览，不会保存。" };
      if (code === "PT400" || code.startsWith("22") || code === "23514") return invalid;
      if (code === "PT401") return { message: "请重新登录后重试。" };
      if (code === "PT404") return { message: "这项内容不存在、已失效或不属于当前账号。" };
      if (code === "PT409") return { message: "目前有未处理的邀请，或当前配对状态已改变。请刷新后重试。" };
      return { message: "操作暂未完成，请稍后重试。" };
    }
    if (command === "delete") {
      const actor = await attachmentActor();
      if (actor) after(async () => { await reconcileAttachments(actor).catch(() => undefined); });
    }
    for (const path of ["/", "/profile", "/pairing", "/records", "/sleep"]) revalidatePath(path);
    if (command === "invite" && typeof result.data === "string") {
      return { message: "请把邀请码私下发给受邀人。此处只显示一次。", code: result.data, ok: true };
    }
    return { message: "已保存。", ok: true };
  } catch {
    return { message: "操作暂未完成，请稍后重试。" };
  }
}
