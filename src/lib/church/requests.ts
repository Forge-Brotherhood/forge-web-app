import { isIP } from "node:net";
import { z } from "zod";

/**
 * The bodies of the church routes. A church id only ever travels in a body, never in an address, so
 * access logs cannot pair it with whoever asked.
 */

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : undefined));

/** A church website as the reader may fetch it: http(s), a public-looking host name, no credentials. */
export function normalizeWebsite(raw: string): { website: string; host: string } | null {
  let u: URL;
  try {
    u = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(raw.trim()) ? raw.trim() : `https://${raw.trim()}`);
  } catch {
    return null;
  }
  if (!/^https?:$/.test(u.protocol) || u.username || u.password || u.port) return null;
  const hostname = u.hostname.toLowerCase().replace(/\.$/, "");
  if (isIP(hostname.replace(/^\[|\]$/g, "")) || !hostname.includes(".") || /(^|\.)(localhost|local|internal|test|invalid)$/.test(hostname)) return null;
  u.hash = "";
  return { website: u.href, host: hostname.replace(/^www\./, "") };
}

export const resolveBodySchema = z.object({
  name: z.string().trim().min(1).max(200),
  website: text(500).refine((w) => w === undefined || normalizeWebsite(w) !== null, "not a usable website"),
  city: text(100),
  region: text(100),
  country: text(100),
  placeId: text(300),
});

export const summaryBodySchema = z.object({ churchId: z.string().trim().min(1).max(64) });
