import http from "node:http";
import type { Metadata } from "next";
import Link from "next/link";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft, Activity, Eye, Lock, MessageSquareReply, Music, RotateCw, Share2, Sparkles, UserRoundPlus, Users } from "lucide-react";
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
  views?: number | null;
  writers?: number;
  activity?: Record<string, number>;
};
type Cell = { weekday: number; hour: number; value: number; views?: number };
type Summary = {
  observedAt: string;
  startedAt: string | null;
  viewsStartedAt: string | null;
  startedHourly?: string | null;
  registeredUsers: number | null;
  publications: { today: number; currentlyShared: number } | null;
  health: { database: Status; storage: Status; storageFreePercent: number | null; metrics: Status };
  days: Day[];
  hours: { hour: number; active_users: number; views: number; activity: number }[];
  usageHeatmap: Cell[];
  writingHeatmap: Cell[];
  heatmapDays: number;
  screens: { screen: string; week: number; today: number }[];
  activityKinds: { key: string; label: string }[];
  recentErrors: { hour: string; area: string; status: number; events: number }[];
};

const numbers = new Intl.NumberFormat("en-CA");
const dayLabel = new Intl.DateTimeFormat("en-CA", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
const shortDay = new Intl.DateTimeFormat("en-CA", { month: "short", day: "numeric", timeZone: "UTC" });
const times = new Intl.DateTimeFormat("en-CA", {
  month: "short", day: "numeric", hour: "numeric", minute: "2-digit",
  timeZone: "America/Vancouver", timeZoneName: "short",
});
const statuses: Record<Status, string> = { healthy: "Healthy", warning: "Low space", unavailable: "Unavailable" };
const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];
const WEEKDAY_W = [1, 2, 3, 4, 5, 6, 0]; // SQLite %w numbering, Monday first
const SCREEN_NAMES: Record<string, string> = {
  ideas: "Ideas", search: "Search", feed: "Feed", library: "Library", rewind: "Rewind",
  stats: "Stats", note: "A note", post: "A feed post", day: "A day page", wrapped: "Wrapped",
};
// Kinds that count as "writing" in the headline (the rest are listed below it).
const REPLY_KINDS = ["threadReplies", "rewindReplies"];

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

const count = (value: number | null | undefined) => (value == null ? "—" : numbers.format(value));
const total = (activity?: Record<string, number>, skip: string[] = ["signups"]) =>
  activity ? Object.entries(activity).reduce((sum, [k, v]) => (skip.includes(k) ? sum : sum + v), 0) : null;
const hourName = (h: number) => (h === 0 ? "12 am" : h < 12 ? `${h} am` : h === 12 ? "12 pm" : `${h - 12} pm`);

function bytes(value: number | null | undefined) {
  if (value == null) return "—";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let unit = 0;
  let amount = value;
  while (amount >= 1024 && unit < units.length - 1) { amount /= 1024; unit++; }
  return new Intl.NumberFormat("en-CA", { maximumFractionDigits: unit === 0 ? 0 : 1 }).format(amount) + " " + units[unit];
}

/** One-hue ramp: the theme's text colour at increasing strength. */
function shade(value: number, max: number) {
  if (!value || !max) return "transparent";
  const step = Math.ceil((value / max) * 4); // 1..4
  return `color-mix(in oklab, var(--foreground) ${[0, 22, 42, 66, 92][step]}%, transparent)`;
}

function Section({ id, title, note, icon: Icon, children }: {
  id: string; title: string; note?: React.ReactNode; icon?: typeof Activity; children: React.ReactNode;
}) {
  return (
    <section aria-labelledby={id} className="mt-5 rounded-xl border border-border bg-card p-4 sm:p-5">
      <h2 id={id} className="flex items-center gap-2 text-lg font-semibold">
        {Icon && <Icon size={18} aria-hidden="true" />} {title}
      </h2>
      {note && <p className="mt-1 text-xs text-muted-foreground">{note}</p>}
      <div className="mt-3">{children}</div>
    </section>
  );
}

/** 24 thin bars, one per hour; hover (or long-press) shows the exact count. */
function HourBars({ values, unit, now }: { values: number[]; unit: string; now: number }) {
  const max = Math.max(1, ...values);
  return (
    <div>
      <div className="flex h-24 items-end gap-[2px]" role="img"
        aria-label={`${unit} by hour today: ` + values.map((v, h) => `${hourName(h)} ${v}`).join(", ")}>
        {values.map((v, h) => (
          <div key={h} className="group relative flex h-full flex-1 items-end" title={`${hourName(h)}: ${numbers.format(v)} ${unit}`}>
            <div className="w-full rounded-t-[4px]"
              style={{
                height: v ? `max(3px, ${(v / max) * 100}%)` : "1px",
                background: v ? "var(--foreground)" : "var(--border)",
                opacity: h > now ? 0.25 : 1,
              }} />
          </div>
        ))}
      </div>
      <div className="mt-1 flex justify-between text-[10px] text-muted-foreground tabular-nums">
        <span>12 am</span><span>6 am</span><span>12 pm</span><span>6 pm</span><span>11 pm</span>
      </div>
    </div>
  );
}

/** Weekday × hour grid, Monday first, Vancouver time. */
function Heatmap({ cells, unit, empty }: { cells: Cell[]; unit: string; empty: string }) {
  const grid = new Map(cells.map(c => [`${c.weekday}-${c.hour}`, c.value]));
  const max = Math.max(0, ...cells.map(c => c.value));
  if (!max) return <p className="text-sm text-muted-foreground">{empty}</p>;
  // One swatch per distinct shade (a max of 1 or 2 has fewer than four).
  const legend = [...new Set([1, 2, 3, 4].map(step => Math.max(1, Math.round((max * step) / 4))))];
  return (
    <div className="overflow-x-auto">
      <div className="min-w-[520px]">
        <div className="grid gap-[2px]" style={{ gridTemplateColumns: "2.5rem repeat(24, minmax(0, 1fr))" }}>
          {WEEKDAY_W.map((w, row) => (
            <div key={w} className="contents">
              <div className="pr-1 text-[11px] leading-[18px] text-muted-foreground">{WEEKDAYS[row]}</div>
              {Array.from({ length: 24 }, (_, h) => {
                const v = grid.get(`${w}-${h}`) ?? 0;
                return (
                  <div key={h} className="h-[18px] rounded-[3px] border border-border/40"
                    style={{ background: shade(v, max) }}
                    title={`${WEEKDAYS[row]} ${hourName(h)}: ${numbers.format(v)} ${unit}`} />
                );
              })}
            </div>
          ))}
          <div />
          {Array.from({ length: 24 }, (_, h) => (
            <div key={h} className="text-center text-[10px] text-muted-foreground tabular-nums">
              {h % 3 === 0 ? (h === 0 ? "12a" : h < 12 ? `${h}a` : h === 12 ? "12p" : `${h - 12}p`) : ""}
            </div>
          ))}
        </div>
        <div className="mt-2 flex items-center justify-end gap-1.5 text-[11px] text-muted-foreground">
          <span>Fewer</span>
          {legend.map((v, i) => (
            <span key={i} className="inline-block size-3 rounded-[3px] border border-border/40"
              style={{ background: shade(v, max) }} title={`up to ${numbers.format(v)} ${unit}`} />
          ))}
          <span>More (up to {numbers.format(max)} {unit} in one hour)</span>
        </div>
      </div>
    </div>
  );
}

/** Horizontal bars with the value written beside them. */
function BarList({ rows, unit }: { rows: { label: string; value: number; detail?: string }[]; unit: string }) {
  const max = Math.max(1, ...rows.map(r => r.value));
  return (
    <ul className="space-y-3">
      {rows.map(r => (
        <li key={r.label} className="text-sm" title={`${r.label}: ${numbers.format(r.value)} ${unit}`}>
          <div className="flex items-baseline justify-between gap-3">
            <span className="truncate">{r.label}</span>
            <span className="shrink-0 text-right tabular-nums">
              <span className="font-medium">{numbers.format(r.value)}</span>
              {r.detail && <span className="ml-1.5 text-xs text-muted-foreground">{r.detail}</span>}
            </span>
          </div>
          <div className="mt-1 h-2 rounded-full bg-border/50">
            <div className="h-full rounded-full" style={{ width: `${(r.value / max) * 100}%`, background: "var(--foreground)", minWidth: r.value ? 4 : 0 }} />
          </div>
        </li>
      ))}
    </ul>
  );
}

export default async function AdminPage() {
  const token = (await cookies()).get(AUTH_COOKIE)?.value;
  const user = token ? (await verifyToken(token))?.username : undefined;
  if (!user) redirect("/login");
  const admins = (process.env.THINK_TANK_ADMINS ?? "").split(",").map(name => name.trim().toLowerCase());
  if (!admins.includes(user)) notFound();

  const summary = await loadSummary();
  // People counts recorded before the admins were left out (Dec 6, 2026)
  // include them, so those days fall back to "other people who wrote".
  const cleanFrom = summary?.startedHourly ? summary.startedHourly.slice(0, 10) : "9999";
  const days = (summary?.days ?? []).map(d => (d.day < cleanFrom ? { ...d, active_users: null } : d));
  const today = days[0];
  const yesterday = days[1];
  const health = summary?.health;
  const kinds = summary?.activityKinds ?? [];
  const nowHour = summary ? new Date(summary.observedAt).toLocaleString("en-US", { hour: "numeric", hour12: false, timeZone: "America/Vancouver" }) : "23";
  const week = days.slice(0, 7);
  const weekSum = (key: string) => week.reduce((s, d) => s + (d.activity?.[key] ?? 0), 0);
  const monthSum = (key: string) => days.reduce((s, d) => s + (d.activity?.[key] ?? 0), 0);
  const replies = (d?: Day) => (d?.activity ? REPLY_KINDS.reduce((s, k) => s + (d.activity![k] ?? 0), 0) : null);
  const vsYesterday = (a: number | null | undefined, b: number | null | undefined) =>
    a == null || b == null ? undefined : `${numbers.format(b)} yesterday`;
  const newAccountsWeek = weekSum("signups");
  const viewsSince = summary?.viewsStartedAt ? shortDay.format(new Date(summary.viewsStartedAt)) : null;

  const cards = [
    { title: "People active today", value: count(today?.active_users), icon: Users,
      detail: today?.writers != null
        ? [`${numbers.format(today.writers)} wrote something`, vsYesterday(today.active_users, yesterday?.active_users)].filter(Boolean).join(" · ")
        : "Accounts that used the app" },
    { title: "Things done today", value: count(total(today?.activity)), icon: Sparkles,
      detail: vsYesterday(total(today?.activity), total(yesterday?.activity)) ?? "Notes, replies, shares, songs…" },
    { title: "Screen visits today", value: count(today?.views), icon: Eye,
      detail: viewsSince ? vsYesterday(today?.views, yesterday?.views) ?? `Counted since ${viewsSince}` : "Counting starts with this update" },
    { title: "Notes · replies today", value: `${count(today?.activity?.notes)} · ${count(replies(today))}`, icon: MessageSquareReply,
      detail: `${numbers.format(weekSum("notes"))} notes, ${numbers.format(week.reduce((s, d) => s + (replies(d) ?? 0), 0))} replies this week` },
    { title: "Shared to feed today", value: count(today?.activity?.published), icon: Share2,
      detail: summary?.publications ? `${count(summary.publications.currentlyShared)} on the feed now` : "" },
    { title: "Songs downloaded today", value: count(today?.activity?.songs), icon: Music,
      detail: `${numbers.format(weekSum("songs"))} this week` },
    { title: "Accounts", value: count(summary?.registeredUsers), icon: UserRoundPlus,
      detail: `${numbers.format(newAccountsWeek)} new this week` },
  ];

  const checks: { name: string; status: Status; detail?: string }[] = [
    { name: "Web app", status: "healthy" },
    { name: "API", status: summary ? "healthy" : "unavailable" },
    { name: "Database", status: health?.database ?? "unavailable" },
    { name: "Upload storage", status: health?.storage ?? "unavailable",
      detail: health?.storageFreePercent == null ? undefined : health.storageFreePercent + "% free" },
    { name: "Metrics store", status: health?.metrics ?? "unavailable" },
  ];
  const errorsToday = today?.errors ?? 0;
  const monthMax = Math.max(1, ...days.map(d => total(d.activity) ?? 0));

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
      <header className="mb-5">
        <h1 className="text-3xl font-bold tracking-tight sm:text-4xl">Admin console</h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {summary ? "Updated " + times.format(new Date(summary.observedAt)) : "API metrics are unavailable."}
          {" · all times Vancouver"}
        </p>
        <p className="mt-2 flex items-start gap-1.5 text-xs text-muted-foreground">
          <Lock size={13} className="mt-px shrink-0" aria-hidden="true" />
          Everything here is pooled across all other accounts: your own use is left out. No names, note text, links or which note was opened are stored or shown.
        </p>
      </header>

      <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        {cards.map(({ title, value, detail, icon: Icon }) => (
          <div key={title} className="rounded-xl border border-border bg-card p-4">
            <dt className="flex items-center gap-2 text-xs text-muted-foreground sm:text-sm">
              <Icon size={15} aria-hidden="true" /> {title}
            </dt>
            <dd className="mt-2 text-2xl font-semibold tabular-nums sm:text-3xl">{value}</dd>
            <dd className="mt-1 text-xs text-muted-foreground">{detail}</dd>
          </div>
        ))}
      </dl>

      {summary && (
        <>
          <Section id="today" title="Today, hour by hour" icon={Activity}
            note="Each bar is one hour. Hover a bar for its number; later hours are faded.">
            <div className="grid gap-6 sm:grid-cols-2">
              <div>
                <h3 className="mb-2 text-sm font-medium">Things done <span className="font-normal text-muted-foreground">· {count(total(today?.activity))}</span></h3>
                <HourBars values={summary.hours.map(h => h.activity)} unit="things done" now={Number(nowHour)} />
              </div>
              <div>
                <h3 className="mb-2 text-sm font-medium">People active <span className="font-normal text-muted-foreground">· {count(today?.active_users)} today</span></h3>
                {summary.startedHourly && <p className="-mt-1 mb-2 text-xs text-muted-foreground">Counted by hour since {times.format(new Date(summary.startedHourly))}</p>}
                <HourBars values={summary.hours.map(h => h.active_users)} unit="people" now={Number(nowHour)} />
              </div>
            </div>
          </Section>

          <Section id="when" title="When Think Tank gets used"
            note={`Last ${summary.heatmapDays} days, by weekday and hour. Darker = busier. Hover a square for its count.`}>
            <h3 className="mb-2 text-sm font-medium">Everything people did</h3>
            <Heatmap cells={summary.writingHeatmap} unit="things done" empty="No activity in this period." />
            <h3 className="mb-1 mt-6 text-sm font-medium">People with the app open</h3>
            {summary.startedHourly && <p className="mb-2 text-xs text-muted-foreground">Counted since {times.format(new Date(summary.startedHourly))}, so this fills in over the next weeks.</p>}
            <Heatmap cells={summary.usageHeatmap} unit="person-hours"
              empty="Nobody else has had the app open since counting started." />
          </Section>

          <Section id="kinds" title="Activity by kind"
            note="Count for the last 7 days, with today and the last 30 days beside it.">
            <BarList unit="in the last 7 days" rows={kinds.map(k => ({
              label: k.label, value: weekSum(k.key),
              detail: `${numbers.format(today?.activity?.[k.key] ?? 0)} today · ${numbers.format(monthSum(k.key))} in 30 days`,
            }))} />
          </Section>

          <Section id="screens" title="Screens visited"
            note={viewsSince ? `Times each screen was opened in the last 7 days (counted since ${viewsSince}).` : "Starts counting once people open the updated app."}>
            {summary.screens.length
              ? <BarList unit="visits in the last 7 days" rows={summary.screens.map(s => ({
                  label: SCREEN_NAMES[s.screen] ?? s.screen, value: s.week, detail: `${numbers.format(s.today)} today`,
                }))} />
              : <p className="text-sm text-muted-foreground">No visits recorded yet.</p>}
          </Section>

          <Section id="month" title="Last 30 days"
            note="Bars show everything done each day. The table has the details; — means it wasn't being counted yet.">
            <div className="flex h-20 items-end gap-[2px]" role="img" aria-label="Things done per day for the last 30 days">
              {[...days].reverse().map(d => {
                const v = total(d.activity) ?? 0;
                return (
                  <div key={d.day} className="flex h-full flex-1 items-end" title={`${dayLabel.format(new Date(d.day))}: ${numbers.format(v)} things done`}>
                    <div className="w-full rounded-t-[4px]"
                      style={{ height: v ? `max(3px, ${(v / monthMax) * 100}%)` : "1px", background: v ? "var(--foreground)" : "var(--border)" }} />
                  </div>
                );
              })}
            </div>
            <div className="mt-1 flex justify-between text-[10px] text-muted-foreground">
              <span>{days.length ? shortDay.format(new Date(days[days.length - 1].day)) : ""}</span><span>Today</span>
            </div>
            <div className="mt-4 max-h-[26rem] overflow-auto">
              <table className="w-full text-sm tabular-nums">
                <thead className="sticky top-0 bg-card text-xs text-muted-foreground">
                  <tr className="border-b border-border">
                    <th scope="col" className="py-2 pr-2 text-left font-medium">Day</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">People</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">Visits</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">Notes</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">Replies</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">Shared</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">Songs</th>
                    <th scope="col" className="px-2 py-2 text-right font-medium">Media</th>
                    <th scope="col" className="py-2 pl-2 text-right font-medium">All</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-border">
                  {days.map((d, i) => (
                    <tr key={d.day}>
                      <th scope="row" className="whitespace-nowrap py-1.5 pr-2 text-left font-medium">
                        <time dateTime={d.day}>{i === 0 ? "Today" : dayLabel.format(new Date(d.day))}</time>
                      </th>
                      <td className="px-2 py-1.5 text-right" title={d.writers != null ? `${d.writers} wrote something` : undefined}>
                        {d.active_users ?? (d.writers ? <span className="text-muted-foreground" title="Before visit counting began: people who wrote">{d.writers}*</span> : "—")}
                      </td>
                      <td className="px-2 py-1.5 text-right">{count(d.views)}</td>
                      <td className="px-2 py-1.5 text-right">{count(d.activity?.notes)}</td>
                      <td className="px-2 py-1.5 text-right">{count(replies(d))}</td>
                      <td className="px-2 py-1.5 text-right">{count(d.activity?.published)}</td>
                      <td className="px-2 py-1.5 text-right">{count(d.activity?.songs)}</td>
                      <td className="px-2 py-1.5 text-right">{count(d.activity?.uploads)}</td>
                      <td className="py-1.5 pl-2 text-right font-medium">{count(total(d.activity))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <p className="mt-2 text-xs text-muted-foreground">
              * Days before Dec 6 show how many other people wrote something (people weren't counted separately from you yet).
              “All” also includes stars, moods, stickers and time capsules.
            </p>
          </Section>
        </>
      )}

      <Section id="health" title="Health" icon={Activity}
        note={`Uploaded today: ${bytes(today?.upload_bytes)} in ${count(today?.uploads)} files · server errors today: ${count(errorsToday)}`}>
        <dl className="divide-y divide-border">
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
        <h3 className="mt-4 text-sm font-medium">Server errors, last 24 hours</h3>
        {health?.metrics !== "healthy" ? <p className="mt-2 text-sm">Error metrics are unavailable.</p>
          : !summary?.recentErrors.length ? <p className="mt-2 text-sm text-muted-foreground">None.</p>
          : (
            <ul className="mt-1 divide-y divide-border text-sm">
              {summary.recentErrors.map(error => (
                <li key={[error.hour, error.area, error.status].join("-")} className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 py-2">
                  <div><span className="font-medium">{error.area}</span> · HTTP {error.status}</div>
                  <time className="text-xs text-muted-foreground" dateTime={error.hour}>{times.format(new Date(error.hour))}</time>
                  <span className="tabular-nums">{count(error.events)} {error.events === 1 ? "time" : "times"}</span>
                </li>
              ))}
            </ul>
          )}
      </Section>
    </main>
  );
}
