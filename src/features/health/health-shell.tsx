import type { ReactNode } from "react";
import Link from "next/link";
import { Icon } from "@/components/ui/icon";
import "./health.css";

export type HealthView = "overview" | "settings";
export type HealthProfileParameter = string | string[] | undefined;

export function healthHref(view: HealthView, profile?: HealthProfileParameter) {
  const path = view === "settings" ? "/profile" : "/";
  const query = new URLSearchParams();
  for (const value of Array.isArray(profile) ? profile : profile === undefined ? [] : [profile]) {
    query.append("profile", value);
  }
  const search = query.toString();
  return search ? `${path}?${search}` : path;
}

export function HealthLoading() {
  return <p className="health-loading" role="status">正在加载健康档案…</p>;
}

export function HealthShell({ view, footer, children, profile, onNavigate, accountAction }: {
  view: HealthView;
  footer: string;
  children: ReactNode;
  profile?: HealthProfileParameter;
  onNavigate?: (destination: HealthView) => void;
  accountAction?: ReactNode;
}) {
  return <div className="health-root">
    <Link prefetch={false} className="skip-link" href="#health-content">跳到主要内容</Link>
    <header className="health-header">
      <Link prefetch={false} className="brand" href="/" aria-label="Our Little Health 首页">
        <span className="brand-mark" aria-hidden="true">h</span>
        <span className="brand-title">Our Little Health</span>
      </Link>
      {accountAction}
    </header>
    <div className="health-content">
      <nav className="health-nav" aria-label="健康应用导航">
        <span><Icon name="clock"/>健康</span>
        <div>
          <Link prefetch={false} href={healthHref("overview", profile)} aria-current={view === "overview" ? "page" : undefined}
            onNavigate={onNavigate && (event => { event.preventDefault(); onNavigate("overview"); })}>睡眠总览</Link>
          <Link prefetch={false} href={healthHref("settings", profile)} aria-current={view === "settings" ? "page" : undefined}
            onNavigate={onNavigate && (event => { event.preventDefault(); onNavigate("settings"); })}>我的档案</Link>
        </div>
      </nav>
      <main id="health-content" tabIndex={-1}>{children}</main>
      <footer className="health-footer">Our Little Health<span>{footer}</span></footer>
    </div>
  </div>;
}
