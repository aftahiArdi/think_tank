"use client";

import useSWR from "swr";
import { toast } from "sonner";

interface Status {
  configured: boolean;
  email: string | null;
  can_unlink: boolean;
}

async function load(url: string): Promise<Status> {
  const res = await fetch(url);
  if (!res.ok) throw new Error("status");
  return res.json();
}

export function GoogleLink() {
  const { data, mutate } = useSWR("/api/auth/google/account", load);
  if (!data?.configured) return null;

  async function disconnect() {
    const res = await fetch("/api/auth/google/account", { method: "DELETE" });
    if (res.ok) mutate();
    else toast.error("Couldn't disconnect Google");
  }

  return (
    <div className="text-sm space-y-1" style={{ color: "var(--foreground)" }}>
      {data.email ? (
        <>
          <p className="break-all">Google: {data.email}</p>
          {data.can_unlink && (
            <button onClick={disconnect} className="underline" style={{ color: "var(--muted-foreground)" }}>
              Disconnect
            </button>
          )}
        </>
      ) : (
        <a href="/api/auth/google?mode=link" className="block underline">
          Connect your Google account
        </a>
      )}
    </div>
  );
}
