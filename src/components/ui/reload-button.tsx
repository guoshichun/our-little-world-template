"use client";

export function ReloadButton() {
  return <button type="button" className="text-button" onClick={() => window.location.reload()}>重新加载</button>;
}
