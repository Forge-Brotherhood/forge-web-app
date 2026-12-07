/**
 * A church's town from its address (heartbeat-agent-contract.md §12). The address is the city, region and
 * country the app's Places search gave when the church was confirmed. The key is the lower-cased
 * "name|region|country", spelt one way however the address spelt it, so churches in one town share it.
 */

export type TownAddress = { key: string; name: string; region: string; country: string };

const COUNTRY_ALIASES: Record<string, string> = {
  us: "united states",
  usa: "united states",
  "united states of america": "united states",
  uk: "united kingdom",
  gb: "united kingdom",
  "great britain": "united kingdom",
};

/** Trimmed, one space between words, "(…)" and "not stated" dropped, as the knowledge pipeline reads a city. */
const tidy = (text: string | null | undefined) => {
  const t = String(text ?? "").split("(")[0].replace(/\s+/g, " ").trim();
  return /^(not stated|unknown|n\/a)$/i.test(t) ? "" : t;
};

/** Lower case, no accents or full stops, one space between words. */
export const keyPart = (text: string) =>
  text
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[.,]/g, "")
    .replace(/\s+/g, " ")
    .trim();

/** Null when the address has no city or no country: a town is never guessed. */
export function townFromAddress(city: string | null | undefined, region: string | null | undefined, country: string | null | undefined): TownAddress | null {
  const name = tidy(city);
  const reg = tidy(region);
  const ctry = tidy(country);
  if (!name || !ctry) return null;
  const countryKey = COUNTRY_ALIASES[keyPart(ctry)] ?? keyPart(ctry);
  return { key: `${keyPart(name)}|${keyPart(reg)}|${countryKey}`, name, region: reg, country: ctry };
}
