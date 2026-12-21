"use client";

import { useSession } from "@/hooks/useSession";

export function NavBar() {
  const session = useSession();
  return <nav>{session ? session.name : "Guest"}</nav>;
}
