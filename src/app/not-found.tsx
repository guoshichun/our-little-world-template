import Link from "next/link";

export default function NotFound() {
  return <main className="loading-screen"><h1 className="serif">找不到这个页面</h1><Link className="action-button" href="/">回到健康首页</Link></main>;
}
