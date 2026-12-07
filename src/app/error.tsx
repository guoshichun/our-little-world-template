"use client";

import Link from "next/link";

export default function ErrorPage({ reset }: { reset: () => void }) {
  return <main className="loading-screen"><span className="eyebrow">A LITTLE PAUSE</span><h1 className="serif">暂时没能打开这一页</h1><p>请稍后重试，或返回首页。</p><button type="button" className="action-button" onClick={reset}>重新打开</button><Link className="text-link" href="/">回到首页</Link></main>;
}
