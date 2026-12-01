import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import type { FetchLike } from "./fetcher";

/**
 * Node's fetch, for public hosts only. A church website comes from whoever set it, so an address
 * that names or resolves to this machine, a private network or a cloud metadata address is refused
 * before any request is made.
 */
export const publicFetch: FetchLike = async (url, init) => {
  const host = new URL(url).hostname.replace(/^\[|\]$/g, "");
  const addresses = isIP(host) ? [{ address: host }] : await lookup(host, { all: true });
  if (!addresses.length || addresses.some((a) => isPrivateAddress(a.address))) throw new Error("not a public address");
  return fetch(url, init);
};

export function isPrivateAddress(address: string): boolean {
  const v4 = address.replace(/^::ffff:/i, "");
  if (isIP(v4) === 4) {
    const [a, b] = v4.split(".").map(Number);
    return a === 0 || a === 10 || a === 127 || (a === 100 && b >= 64 && b <= 127) || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || a >= 224;
  }
  const v6 = address.toLowerCase();
  return v6 === "::" || v6 === "::1" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) || /^ff/.test(v6);
}
