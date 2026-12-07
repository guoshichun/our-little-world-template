"use client";
export default function HealthError({ reset }: { reset: () => void }) {
  return <section className="card" style={{ margin: 32, padding: 32 }}><h1 className="serif">健康页面暂时无法显示</h1><button className="action-button" onClick={reset}>重试</button></section>;
}
