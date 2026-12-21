import { useEffect, useState } from "react";

export function useSession() {
  const [session, setSession] = useState<{ name: string } | null>(null);
  useEffect(() => {
    fetch("/api/session")
      .then((r) => r.json())
      .then(setSession);
  }, []);
  return session;
}
