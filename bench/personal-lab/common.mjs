import {createHmac} from "node:crypto";
export function token(id) {
  if (!process.env.TT_LAB_COOKIE) throw new Error("Missing lab cookie secret");
  const exp = Math.floor(Date.now() / 1000) + 31535900;
  const payload = "v2.demo" + id + "." + exp;
  return payload + "." + createHmac("sha256", process.env.TT_LAB_COOKIE).update(payload).digest("hex");
}
export const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
export function stats(values) {
  const sorted = values.toSorted((a,b) => a-b);
  const percentile = p => Math.round(sorted[Math.ceil(sorted.length * p) - 1]);
  return { samples: sorted.length, p50: percentile(0.5), p95: percentile(0.95), max: percentile(1) };
}
