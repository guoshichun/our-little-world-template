"use server";

import { revalidatePath } from "next/cache";
import { independentSession } from "@/features/independent/session";
import { uuid } from "@/features/attachments/limits";

function input(form: FormData, field: string) {
  const value = form.get(field);
  return typeof value === "string" ? value.trim() : "";
}

export async function saveSleep(_previous: { message: string; ok: boolean }, form: FormData) {
  const session = await independentSession();
  if (!session) return { ok: false, message: "请重新登录。" };
  const id = input(form, "id");
  const version = input(form, "version");
  const title = input(form, "title");
  const notes = input(form, "notes");
  const category = input(form, "category");
  const minutes = input(form, "asleep");
  const invalid = { ok: false, message: "请核对日期、时间、时区和睡眠时长。" };
  if ((id && (!uuid.test(id) || !/^[1-9][0-9]{0,8}$/.test(version))) || !title || title.length > 120 ||
      notes.length > 4000 || (minutes && !/^\d{1,6}$/.test(minutes)) ||
      !["night","nap","unspecified"].includes(category)) return invalid;
  try {
    const { error } = await session.client.rpc("olh_save_sleep", {
      p_id: id || null, p_version: version ? Number(version) : null,
      p_title: title, p_notes: notes, p_category: category,
      p_zone: input(form, "zone") || null, p_local_start: input(form, "start") || null, p_local_end: input(form, "end") || null,
      p_start_fold: input(form, "startFold"), p_end_fold: input(form, "endFold"),
      p_asleep_minutes: minutes ? Number(minutes) : null,
    }).abortSignal(AbortSignal.timeout(8000));
    if (error) {
      if (error.code === "PT422") return { ok: false, message: "该本地时间在时区跳时期间不存在，请重新选择时间。" };
      if (error.code === "PT409") return { ok: false, message: "该本地时间因时区回拨出现两次。请在夏令时选项里选择第一次或第二次。" };
      if (error.code === "PT412") return { ok: false, message: "记录已更新，请刷新页面后再编辑。" };
      if (error.code === "PT404") return { ok: false, message: "当前账号不能编辑这条记录。" };
      if (error.code === "PT400" || error.code === "23514" || error.code.startsWith("22")) return invalid;
      return { ok: false, message: "睡眠记录保存失败，请重试。" };
    }
    for (const path of ["/","/sleep","/records","/profile"]) revalidatePath(path);
    return { ok: true, message: "睡眠记录已保存。" };
  } catch { return { ok: false, message: "睡眠记录保存失败，请重试。" }; }
}
