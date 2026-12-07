"use client";

export default function GlobalError({ reset }: { reset: () => void }) {
  return <html lang="zh-CN"><head><title>暂时无法打开 · Our Little Health</title><meta name="robots" content="noindex,nofollow"/></head>
    <body style={{ margin: 0, background: "#f7f4ee", color: "#302923", fontFamily: 'Arial,"PingFang SC","Microsoft YaHei",sans-serif' }}>
      <main style={{ maxWidth: 640, margin: "12vh auto", padding: 28 }}>
        <h1 style={{ fontSize: 28, fontWeight: 500 }}>暂时无法打开健康应用</h1>
        <p role="alert" style={{ lineHeight: 1.8 }}>请稍后重新打开。当前页面未能确认操作结果，如正在保存或上传，请先核对资料后再重试。</p>
        <button type="button" onClick={reset} style={{ padding: "12px 20px", marginRight: 20, borderRadius: 8, border: "1px solid #704c3e", background: "#704c3e", color: "white", font: "inherit", cursor: "pointer" }}>重新打开</button>
        {/* Full navigation must still work when the root layout or router fails. */}
        {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
        <a href="/" style={{ color: "#704c3e", textUnderlineOffset: 4 }}>回到首页</a>
      </main>
    </body></html>;
}
