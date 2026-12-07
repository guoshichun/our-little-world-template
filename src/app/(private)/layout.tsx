import type { ReactNode } from "react";
import { requireAllowedUser } from "@/lib/server/auth";

export default async function PrivateHealthLayout({ children }: { children: ReactNode }) {
  await requireAllowedUser();
  return children;
}
