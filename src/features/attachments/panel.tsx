"use client";

import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import type { Attachment } from "@/types/database";
import { maxAttachmentBytes } from "./limits";
import { PdfPreview } from "./pdf-preview";
import "./panel.css";

const fileTypes: Record<string, string> = {
  "application/pdf": "PDF", "image/jpeg": "JPG", "image/png": "PNG", "image/webp": "WebP",
};

async function readMessage(response: Response) {
  const body = await response.json().catch(() => null);
  return typeof body?.message === "string" ? body.message : "操作未完成，请重试。";
}

function AttachmentRow({ file, own }: { file: Attachment; own: boolean }) {
  const router = useRouter();
  const [mode, setMode] = useState<"preview" | "download" | "delete" | null>(null);
  const [error, setError] = useState("");
  const [confirm, setConfirm] = useState(false);
  const [view, setView] = useState<{ image: string } | { pdf: ArrayBuffer } | null>(null);
  const path = `/api/health/attachments/${file.id}`;
  const image = view && "image" in view ? view.image : null;
  useEffect(() => () => { if (image) URL.revokeObjectURL(image); }, [image]);

  async function getFile(use: "preview" | "download") {
    setMode(use);
    setError("");
    if (use === "preview") setView(null);
    try {
      const issued = await fetch(`${path}/access?use=${use}`, { method: "POST", cache: "no-store" });
      if (!issued.ok) throw new Error(await readMessage(issued));
      const { ticket } = await issued.json();
      const content = await fetch(`${path}/content?use=${use}`, {
        headers: { "X-OLH-Attachment-Ticket": ticket }, cache: "no-store", redirect: "error",
      });
      if (!content.ok) throw new Error(await readMessage(content));
      if (use === "preview" && file.mime === "application/pdf") setView({ pdf: await content.arrayBuffer() });
      else {
        const url = URL.createObjectURL(await content.blob());
        if (use === "preview") setView({ image: url });
        else {
          const link = document.createElement("a");
          link.href = url;
          link.download = file.file_name;
          link.click();
          window.setTimeout(() => URL.revokeObjectURL(url), 1500);
        }
      }
    } catch (error) {
      setError(error instanceof Error ? error.message : "无法读取附件。");
    } finally { setMode(null); }
  }

  async function remove() {
    setError("");
    setMode("delete");
    try {
      const response = await fetch(path, { method: "DELETE", cache: "no-store" });
      if (!response.ok) throw new Error(await readMessage(response));
    } catch (error) {
      setError(error instanceof Error ? error.message : "附件删除未完成。");
    } finally {
      setView(null);
      setMode(null);
      setConfirm(false);
      router.refresh();
    }
  }

  return <li className="attachment-row">
    <div>
      <strong>{file.file_name}</strong>
      <p className="attachment-caption">{fileTypes[file.mime]} · {Math.ceil(file.byte_size / 1024)} KiB · {
        file.status === "delete_pending" ? "等待清理" : own ? "本人附件" : "配对方授权 · 只读"
      }</p>
    </div>
    <div className="attachment-actions">
      {file.status === "ready" && <>
        <button type="button" className="text-button" disabled={!!mode} onClick={() => { if (view) setView(null); else void getFile("preview"); }}>
          {mode === "preview" ? "正在读取…" : view ? "关闭预览" : "预览"}
        </button>
        <button type="button" className="text-button" disabled={!!mode} onClick={() => void getFile("download")}>
          {mode === "download" ? "正在下载…" : "下载"}
        </button>
      </>}
      {own && !confirm && <button type="button" className="text-button" disabled={!!mode}
        onClick={() => setConfirm(true)}>{file.status === "delete_pending" ? "重试清理" : "删除附件"}</button>}
    </div>
    {confirm && <div className="attachment-confirm">
      <p>删除后，所有人都将失去对这份附件的访问。</p>
      <div className="attachment-actions">
        <button type="button" className="text-button" disabled={!!mode} onClick={() => void remove()}>{mode === "delete" ? "正在删除…" : "确认删除附件"}</button>
        <button type="button" className="text-button" disabled={!!mode} onClick={() => setConfirm(false)}>取消</button>
      </div>
    </div>}
    {error && <p role="alert">{error}</p>}
    {image && <figure className="attachment-preview">
      {/* eslint-disable-next-line @next/next/no-img-element -- Verified bytes are short-lived local blobs. */}
      <img src={image} alt={file.file_name}/>
    </figure>}
    {view && "pdf" in view && <PdfPreview bytes={view.pdf} name={file.file_name}/>}
  </li>;
}

export function AttachmentPanel({ files, user, record, sharing }: {
  files: Attachment[]; user: string; record?: string; sharing?: "private" | "shared" | "received";
}) {
  const router = useRouter();
  const inputId = useId();
  const progressId = useId();
  const [status, setStatus] = useState("");
  const [error, setError] = useState(false);
  const [uploadStep, setUploadStep] = useState<"sending" | "checking" | null>(null);
  const [progress, setProgress] = useState<number>();
  const activeUpload = useRef<XMLHttpRequest | null>(null);
  useEffect(() => () => {
    const upload = activeUpload.current;
    activeUpload.current = null;
    upload?.abort();
  }, []);

  async function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const file = new FormData(form).get("attachment");
    if (!record || !(file instanceof File) || activeUpload.current) return;
    if (!file.size || file.size > maxAttachmentBytes) {
      setError(true);
      setStatus(file.size ? "单个附件最多 3 MiB。" : "文件为空，请重新选择。");
      return;
    }
    const request = new XMLHttpRequest();
    activeUpload.current = request;
    setError(false);
    setStatus("");
    setProgress(undefined);
    setUploadStep("sending");
    try {
      await new Promise<void>((resolve, reject) => {
        request.upload.onprogress = sent => {
          if (activeUpload.current === request && sent.lengthComputable && sent.total > 0) {
            setProgress(Math.min(100, Math.round(sent.loaded / sent.total * 100)));
          }
        };
        request.upload.onload = () => {
          if (activeUpload.current === request) setUploadStep("checking");
        };
        request.onload = () => {
          if (request.status === 201) resolve();
          else reject(new Error(typeof request.response?.message === "string" ? request.response.message : "附件上传失败，请重试。"));
        };
        request.onerror = () => reject(new Error("上传连接中断，请重试。"));
        request.ontimeout = () => reject(new Error("等待服务确认超时。请刷新附件列表，确认状态后再试。"));
        request.onabort = () => reject(new Error("附件上传已中断。"));
        request.open("POST", `/api/health/records/${record}/attachments`);
        request.responseType = "json";
        request.timeout = 60000;
        request.setRequestHeader("Content-Type", file.type || "application/octet-stream");
        request.setRequestHeader("X-OLH-File-Name", encodeURIComponent(file.name));
        request.send(file);
      });
      if (activeUpload.current !== request) return;
      form.reset();
      setStatus("附件已上传。");
      router.refresh();
    } catch (failure) {
      if (activeUpload.current === request) {
        setError(true);
        setStatus(failure instanceof Error ? failure.message : "上传失败。");
      }
    } finally {
      if (activeUpload.current === request) {
        activeUpload.current = null;
        setUploadStep(null);
      }
    }
  }

  return <section className="attachment-panel" aria-label="附件">
    <h3>{record ? "记录附件" : "健康档案附件"}</h3>
    {sharing && <p className="attachment-caption">{sharing === "shared" ? "配对方可读取这条记录的附件。" :
      sharing === "received" ? "这条记录的附件仅供你查看和下载。" : "这条记录的附件仅本人可见。"}</p>}
    {files.length ? <ul className="attachment-list">
      {files.map(file => <AttachmentRow key={file.id} file={file} own={file.owner_user_id === user}/>)}
    </ul> : <p className="attachment-caption">暂无附件。</p>}
    {record && sharing !== "received" && <form onSubmit={upload} className="attachment-upload">
      <label htmlFor={inputId}>选择附件 <small>PDF、JPG、PNG、WebP，最多 3 MiB</small></label>
      <input id={inputId} name="attachment" type="file" accept="application/pdf,image/jpeg,image/png,image/webp" required disabled={!!uploadStep}/>
      <button type="submit" className="text-button" disabled={!!uploadStep}>{uploadStep ? "处理中…" : "上传附件"}</button>
    </form>}
    {uploadStep && <div className="attachment-progress">
      <p id={progressId} role="status">{uploadStep === "sending" ? "正在上传附件…" : "文件已发送，正在校验…"}</p>
      <progress aria-labelledby={progressId} max={100} value={uploadStep === "sending" ? progress : undefined}/>
      {uploadStep === "sending" && progress !== undefined && <span aria-hidden="true">{progress}%</span>}
    </div>}
    {status && <p role={error ? "alert" : "status"}>{status}</p>}
  </section>;
}
