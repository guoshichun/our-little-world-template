"use client";

import { useRef, useState, type FormEvent } from "react";

function localNs(value: FormDataEntryValue | null) {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(value)) return null;
  const instant = new Date(value);
  if (Number.isNaN(instant.getTime())) return null;
  const parts = [instant.getMonth() + 1, instant.getDate(), instant.getHours(), instant.getMinutes()];
  const [month, day, hour, minute] = parts.map(part => String(part).padStart(2, "0"));
  const local = String(instant.getFullYear()).padStart(4, "0") + "-" + month + "-" + day + "T" + hour + ":" + minute;
  if (local !== value) return null;
  return (BigInt(instant.getTime()) * BigInt(1000000)).toString();
}

export function ManualSleepForm({ profileId }: { profileId: string }) {
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<string>();
  const [notice, setNotice] = useState<{ error: boolean; text: string }>();
  const inflight = useRef(false);
  const path = "/api/health/profiles/" + profileId + "/manual-sleep";

  async function post(payload: object) {
    const response = await fetch(path, {
      method: "POST", credentials: "same-origin", cache: "no-store", redirect: "error",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(20000),
      body: JSON.stringify(payload),
    });
    const json = await response.json();
    return { ok: response.ok, status: response.status, json };
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (inflight.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    inflight.current = true;
    setBusy(true);
    setNotice(undefined);
    try {
      let intent = pending;
      if (!intent) {
        const startNs = localNs(data.get("start"));
        const endNs = localNs(data.get("end"));
        if (!startNs || !endNs || BigInt(endNs) <= BigInt(startNs)) {
          setNotice({ error: true, text: "请输入有效的开始和结束时间，结束时间须晚于开始时间。" });
          return;
        }
        const prepared = await post({ action: "prepare", change: { operation: "create", startNs, endNs } });
        if (!prepared.ok || typeof prepared.json.intent !== "string") {
          setNotice({ error: true, text: prepared.json.message ?? "暂时无法准备提交。" });
          return;
        }
        intent = prepared.json.intent;
        setPending(intent);
      }
      const committed = await post({ action: "commit", intent });
      if (committed.ok && typeof committed.json.result?.entry_id === "string") {
        setPending(undefined);
        form.reset();
        setNotice({ error: false, text: "手填睡眠记录已保存。" });
      } else {
        if (committed.status < 500 && committed.status !== 401) setPending(undefined);
        setNotice({ error: true, text: committed.json.message ?? "暂时无法确认提交结果。" });
      }
    } catch {
      setNotice({ error: true, text: "连接中断。可使用下方按钮重试同一次提交。" });
    } finally {
      inflight.current = false;
      setBusy(false);
    }
  }

  return <section className="card health-setting-card" aria-labelledby="manual-sleep-heading">
    <h2 id="manual-sleep-heading">手填睡眠</h2>
    <p>按设备当前时区输入，记录归入档案的报告时区。</p>
    <form onSubmit={submit} className="health-sleep-filter">
      <div><label htmlFor="manual-sleep-start">开始时间</label>
        <input id="manual-sleep-start" name="start" type="datetime-local" required disabled={busy || Boolean(pending)}/></div>
      <div><label htmlFor="manual-sleep-end">结束时间</label>
        <input id="manual-sleep-end" name="end" type="datetime-local" required disabled={busy || Boolean(pending)}/></div>
      <button className="text-button" type="submit" disabled={busy}>{busy ? "正在提交…" : pending ? "重试提交" : "保存记录"}</button>
    </form>
    {notice && <p role={notice.error ? "alert" : "status"}>{notice.text}</p>}
  </section>;
}
