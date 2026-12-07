import type { Metadata } from "next";
import { HealthRoute, type HealthSearchParams } from "@/features/health/health-route";
import { independentAccounts } from "@/lib/server/auth-session";
import { IndependentHome } from "@/features/independent/home";

export const metadata: Metadata = { title: "健康总览" };
export default function HealthPage({ searchParams }: { searchParams: HealthSearchParams }) {
  if (independentAccounts()) return <IndependentHome/>;
  return <HealthRoute view="overview" searchParams={searchParams}/>;
}
