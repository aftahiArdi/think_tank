import http from "node:http";
import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, Activity, CloudUpload, Download, RotateCw, Share2, TriangleAlert, UserRoundPlus, Users } from "lucide-react";
import { AUTH_COOKIE, verifyToken } from "@/lib/auth-token";

export const metadata: Metadata = {
  title: "Think Tank Admin",
  robots: { index: false, follow: false },
};

type Status = "healthy" | "warning" | "unavailable";
type YouTubeTotals = { downloads: number; bytes: number };
type Day = {
  day: string;
  active_users: number | null;
  upload_bytes: number | null;
  uploads: number | null;
  youtube: YouTubeTotals | null;
  errors: number | null;
};
type Summary = {
  observedAt: string;
  startedAt: string | null;
  registeredUsers: number | null;
  youtubeToday: YouTubeTotals | null;
  publications: { today: number; currentlyShared: number } | null;
  health: {
    database: Status;
    storage: Status;
    storageFreePercent: number | null;
    metrics: Status;
  };
  days: Day[];
  recentErrors: { hour: string; area: string; status: number; events: number }[];
};

const numbers = new Intl.NumberFormat("en-CA");
const dates = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric", timeZone: "UTC" });
const times = new Intl.DateTimeFormat("en-CA", {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  timeZone: "America/Vancouver", timeZoneName: "short",
});
const statuses: Record<Status, string> = {
  healthy: "Healthy",
  warning: "Low space",
  unavailable: "Unavailable",
};

async function loadSummary(): Promise<Summary | null> {
  const key = process.env.INTERNAL_API_KEY;
  if (!key) return null;
  // Fetch rejects port 6000. Use the same Node HTTP transport as the app proxy.
  const url = new URL("/_ops/summary", process.env.API_URL || "http://localhost:6000");
  return new Promise(resolve => {
    const request = http.get(url, {
      headers: { "X-Internal-Key": key, "X-Think-Tank-Ops": "1" },
      signal: AbortSignal.timeout(4500),
    }, async response => {
      if (response.statusCode !== 200) {
        response.resume();
        resolve(null);
        return;
      }
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of response) chunks.push(chunk);
        resolve(JSON.parse(Buffer.concat(chunks).toString()) as Summary);
      } catch {
        resolve(null);
      }
    });
    request.on("error", () => resolve(null));
  });
}

function count(value: number | null | undefined) {
  return value == null ? "—" : numbers.format(value);
}

function bytes(value: number | null | undefined) {
  if (value == null) return "—";
  const units = ["B", "KiB", "MiB", "GiB", "TiB"];
  let unit = 0;
  let amount = value;
  while (amount >= 1024 && unit < units.length - 1) {
    amount /= 1024;
    unit++;
  }
  return new Intl.NumberFormat("en-CA", { maximumFractionDigits: unit === 0 ? 0 : 1 }).format(amount)
    + " " + units[unit];
}

export default async function AdminPage() {
  const token = (await cookies()).get(AUTH_COOKIE)?.value;
  const user = token ? (await verifyToken(token))?.username : undefined;
  if (!user) redirect("/login");
  const admins = (process.env.THINK_TANK_ADMINS ?? "").split(",").map(name => name.trim().toLowerCase());
  if (!admins.includes(user)) notFound();

  const summary = await loadSummary();
  const today = summary?.days[0];
  const health = summary?.health;
  const youtube = summary?.youtubeToday;
  const publications = summary?.publications;
  const checks: { name: string; status: Status; detail?: string }[] = [
    { name: "Web app", status: "healthy" },
    { name: "API", status: summary ? "healthy" : "unavailable" },
    { name: "Database", status: health?.database ?? "unavailable" },
    { name: "Upload storage", status: health?.storage ?? "unavailable",
      detail: health?.storageFreePercent == null ? undefined : health.storageFreePercent + "% free" },
    { name: "Metrics store", status: health?.metrics ?? "unavailable" },
  ];
  const cards = [
    { title: "Total signed-up users", value: count(summary?.registeredUsers), detail: "All registered accounts", icon: UserRoundPlus },
    { title: "Active users", value: count(today?.active_users), detail: "Distinct accounts with successful app requests", icon: Users },
    { title: "Uploaded today", value: bytes(today?.upload_bytes),
      detail: today?.upload_bytes == null ? "Awaiting metrics" : count(today.upload_bytes) + " bytes · " + count(today.uploads) + " files",
      icon: CloudUpload },
    { title: "YouTube downloads today", value: count(youtube?.downloads),
      detail: youtube ? count(youtube.bytes) + " bytes saved" : "Awaiting metrics", icon: Download },
    { title: "Ideas published today", value: count(publications?.today),
      detail: publications ? count(publications.currentlyShared) + " currently shared to the feed" : "Awaiting metrics", icon: Share2 },
    { title: "API errors today", value: count(today?.errors), detail: "Server responses with a 5xx status", icon: TriangleAlert },
  ];

  return (
    <main className="mx-auto min-h-screen max-w-5xl px-4 pb-16 sm:px-8"
      style={{ paddingTop: "calc(var(--tt-top-inset, 0px) + 20px)" }}>
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <Link href="/" className="inline-flex min-h-11 items-center gap-2 text-sm text-muted-foreground hover:text-foreground">
          <ArrowLeft size={16} aria-hidden="true" /> Think Tank
        </Link>
        <form action="/admin" method="get">
          <button type="submit" className="inline-flex min-h-11 items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm hover:bg-muted">
            <RotateCw size={15} aria-hidden="true" /> Refresh
          </button>
        </form>
      </div>
      <header className="mb-6">
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Admin console</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {summary ? "Updated " + times.format(new Date(summary.observedAt)) : "API metrics are unavailable."}
          {" · Vancouver time"}
        </p>
      </header>

      <dl className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
        {cards.map(({ title, value, detail, icon: Icon }) => (
          <div key={title} className="rounded-xl border border-border bg-card p-4">
            <dt className="flex items-center gap-2 text-sm text-muted-foreground">
              <Icon size={16} aria-hidden="true" /> {title}
            </dt>
            <dd className="mt-2 text-3xl font-semibold tabular-nums">{value}</dd>
            <dd className="mt-1 text-xs text-muted-foreground">{detail}</dd>
          </div>
        ))}
      </dl>

      <section aria-labelledby="health" className="mt-5 rounded-xl border border-border bg-card p-4 sm:p-5">
        <h2 id="health" className="flex items-center gap-2 text-lg font-semibold"><Activity size={18} aria-hidden="true" /> Health checks</h2>
        <dl className="mt-2 divide-y divide-border">
          {checks.map(({ name, status, detail }) => (
            <div key={name} className="flex items-center justify-between gap-3 py-2.5 text-sm">
              <dt>{name}</dt>
              <dd className="flex items-center gap-2 text-right">
                {detail && <span className="text-xs text-muted-foreground">{detail}</span>}
                <span className="size-2 rounded-full" aria-hidden="true"
                  style={{ backgroundColor: status === "healthy" ? "#25734c" : status === "warning" ? "#9b6516" : "#c14f54" }} />
                {statuses[status]}
              </dd>
            </div>
          ))}
        </dl>
      </section>

      <section aria-labelledby="activity" className="mt-5 rounded-xl border border-border bg-card p-4 sm:p-5">
        <h2 id="activity" className="text-lg font-semibold">Daily activity</h2>
        <p className="mt-1 text-xs text-muted-foreground">
          {summary?.startedAt
            ? "Collection began " + times.format(new Date(summary.startedAt)) + ". Uploads count accepted file bytes before server processing."
            : "Activity metrics are unavailable."}
        </p>
        {!!summary?.days.length && (
          <div className="mt-3 overflow-x-auto">
            <table className="w-full text-sm tabular-nums">
              <thead className="text-xs text-muted-foreground">
                <tr className="border-b border-border">
                  <th scope="col" className="py-2 text-left font-medium">Day</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">Active users</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">Upload bytes</th>
                  <th scope="col" className="px-2 py-2 text-right font-medium">YouTube downloads</th>
                  <th scope="col" className="py-2 text-right font-medium">API errors</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {summary.days.map((day, index) => (
                  <tr key={day.day}>
                    <th scope="row" className="py-2 text-left font-medium">
                      <time dateTime={day.day}>{index === 0 ? "Today" : dates.format(new Date(day.day))}</time>
                    </th>
                    <td className="px-2 py-2 text-right">{count(day.active_users)}</td>
                    <td className="px-2 py-2 text-right">{count(day.upload_bytes)}</td>
                    <td className="px-2 py-2 text-right">{count(day.youtube?.downloads)}</td>
                    <td className="py-2 text-right">{count(day.errors)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      <section aria-labelledby="errors" className="mt-5 rounded-xl border border-border bg-card p-4 sm:p-5">
        <h2 id="errors" className="text-lg font-semibold">Recent API errors</h2>
        <p className="mt-1 text-xs text-muted-foreground">5xx responses grouped by hour, app area and status code.</p>
        {health?.metrics !== "healthy" ? <p className="mt-3 text-sm">Error metrics are unavailable.</p>
          : !summary?.recentErrors.length ? <p className="mt-3 text-sm">No server errors recorded in the last 24 hours.</p>
          : (
            <ul className="mt-2 divide-y divide-border text-sm">
              {summary.recentErrors.map(error => (
                <li key={[error.hour, error.area, error.status].join("-")} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
                  <div><span className="font-medium">{error.area}</span> · HTTP {error.status}</div>
                  <time className="text-xs text-muted-foreground" dateTime={error.hour}>{times.format(new Date(error.hour))}</time>
                  <span className="tabular-nums">{count(error.events)} {error.events === 1 ? "event" : "events"}</span>
                </li>
              ))}
            </ul>
          )}
      </section>
    </main>
  );
}
