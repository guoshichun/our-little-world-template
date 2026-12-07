import type { ReactNode } from "react";
import Link from "next/link";
import { logout } from "@/features/auth/actions";
import { demoMode } from "@/lib/server/demo-mode.mjs";
import "@/features/health/health.css";
import "./standalone.css";

export function IndependentShell({ page, title, children }: {
  page: "/" | "/records" | "/profile" | "/pairing" | "/sleep"; title: string; children: ReactNode;
}) {
  return <div className="health-root">
    <Link prefetch={false} className="skip-link" href="#independent-main">跳到主要内容</Link>
    <header className="health-header">
      <Link prefetch={false} className="brand" href="/"><span className="brand-mark" aria-hidden="true">h</span><span className="brand-title">Our Little Health</span></Link>
      <form action={logout}><button type="submit" className="text-button">退出登录</button></form>
    </header>
    <div className="health-content">
      <nav className="health-nav independent-nav" aria-label="健康应用导航">
        <div>{([["/", "首页"], ["/records", "健康记录"], ["/sleep", "睡眠"], ["/profile", "我的档案"], ["/pairing", "双人配对"]] as const)
          .map(([href, label]) => <Link key={href} href={href} prefetch={false} aria-current={page === href ? "page" : undefined}>{label}</Link>)}</div>
      </nav>
      <main id="independent-main" tabIndex={-1} className="independent-content" data-page={page}>
        {demoMode(process.env) && <p className="demo-banner" role="status">本地演示 · 虚构数据 · 未连接数据库</p>}
        <h1 className="serif">{title}</h1>
        {children}
      </main>
    </div>
  </div>;
}
