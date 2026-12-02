// The claim check (church-knowledge-plan.md §3 step 4) and the right-church test (§3.1). Code only, no
// model. A sentence's checkable tokens (times, weekdays, dates, numbers, proper names) must each appear
// in the text of at least one source it cites; a sentence that fails is dropped. Pure functions.

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];
const MONTH_RE = "(jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?)";
const SPANISH_DAYS: Record<string, number> = { domingo: 0, lunes: 1, martes: 2, "miércoles": 3, miercoles: 3, jueves: 4, viernes: 5, "sábado": 6, sabado: 6 };
const SPANISH_MONTHS = ["enero", "febrero", "marzo", "abril", "mayo", "junio", "julio", "agosto", "septiembre", "octubre", "noviembre", "diciembre"];
const NUM_WORDS: Record<string, number> = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, hundred: 100,
  first: 1, second: 2, third: 3, fourth: 4, fifth: 5, sixth: 6, seventh: 7, eighth: 8, ninth: 9, tenth: 10, eleventh: 11, twelfth: 12 };
const UNITS = "weeks?|days?|months?|years?|hours?|hrs?|minutes?|mins?|sessions?|nights?|classes|class|campuses|campus|locations?|services?|groups?|people|members|miles?|percent|%";
const AP = String.raw`([ap])\.?\s?m\b\.?`;

// Capitalised words that are not names of anything checkable.
const STOP = new Set(("i the a an and or but our we you your they their it its this that these those he she his her my me us them " +
  "god god's jesus jesus' christ christ's lord lord's holy spirit father son bible scripture scriptures gospel word church christian christians amen " +
  "suits in short if when each every all everyone anyone there here what who where how why rsvp faq " +
  "pastor pastors rev reverend dr fr deacon elder bishop mr mrs ms st saint").split(" "));
const CONNECTORS = new Set(["of", "the", "and", "&", "for", "de", "del", "la", "los", "las", "y"]);
const LIST_JOINERS = /\s+(?:and|&|y)\s+/i; // "Kids and Students" may be two names
const ABBR = new Set(["jan", "feb", "mar", "apr", "jun", "jul", "aug", "sep", "sept", "oct", "nov", "dec", "mon", "tue", "tues", "wed", "thu", "thur", "thurs", "fri", "sat", "sun", "st", "mt", "dr", "rev", "fr", "mr", "mrs", "ms", "jr", "sr", "no", "vs", "etc", "ave", "rd", "blvd", "hwy", "inc", "ft", "e.g", "i.e", "a.m", "p.m", "u.s", "approx", "dept"]);

// US states and Canadian provinces: "WI" in a source supports "Wisconsin" in a sentence, and back.
const STATES: Record<string, string> = {
  al: "alabama", ak: "alaska", az: "arizona", ar: "arkansas", ca: "california", co: "colorado", ct: "connecticut", de: "delaware", fl: "florida", ga: "georgia",
  hi: "hawaii", id: "idaho", il: "illinois", in: "indiana", ia: "iowa", ks: "kansas", ky: "kentucky", la: "louisiana", me: "maine", md: "maryland",
  ma: "massachusetts", mi: "michigan", mn: "minnesota", ms: "mississippi", mo: "missouri", mt: "montana", ne: "nebraska", nv: "nevada", nh: "new hampshire",
  nj: "new jersey", nm: "new mexico", ny: "new york", nc: "north carolina", nd: "north dakota", oh: "ohio", ok: "oklahoma", or: "oregon", pa: "pennsylvania",
  ri: "rhode island", sc: "south carolina", sd: "south dakota", tn: "tennessee", tx: "texas", ut: "utah", vt: "vermont", va: "virginia", wa: "washington",
  wv: "west virginia", wi: "wisconsin", wy: "wyoming", dc: "district of columbia",
  ab: "alberta", bc: "british columbia", mb: "manitoba", nb: "new brunswick", nl: "newfoundland and labrador", ns: "nova scotia", on: "ontario", pe: "prince edward island", qc: "quebec", sk: "saskatchewan",
};
const STATE_CODE = new Map(Object.entries(STATES).map(([code, name]) => [name, code]));
// Lines of a source at most this long count as one place for the words of a name (a heading, a field).
const NAME_LINE = 120;

/** Unicode quotes and dashes to ASCII; non-breaking spaces to spaces. */
export function prep(s: string): string {
  return String(s).replace(/[‘’ʼ′]/g, "'").replace(/[“”]/g, '"').replace(/[‐-―−]/g, "-").replace(/[   ]/g, " ");
}

/** Lowercase, no accents, apostrophes gone, & -> and, other punctuation -> space. Padded with spaces. */
export function normWords(s: string): string {
  return " " + prep(s).normalize("NFKD").replace(/[̀-ͯ]/g, "").toLowerCase()
    .replace(/&/g, " and ").replace(/'s\b/g, "").replace(/'/g, "").replace(/[^a-z0-9]+/g, " ").trim() + " ";
}

// ---------- token extraction (shared by sentences and sources) ----------

export type Time = { h: number; m: number; ap: "am" | "pm" | null; text: string };

/** Times. `ap` is null when the text does not say. */
export function extractTimes(text: string): Time[] {
  const s = prep(text);
  const out: Array<Time & { at: number }> = [];
  const re = new RegExp(String.raw`\b(\d{1,2})(?:[:.](\d{2}))?\s*${AP}|\b(\d{1,2}):(\d{2})\b|\b(noon|midnight)\b`, "gi");
  for (const m of s.matchAll(re)) {
    if (m[6]) out.push({ at: m.index!, h: 12, m: 0, ap: m[6].toLowerCase() === "noon" ? "pm" : "am", text: m[0] });
    else if (m[1]) {
      const h = Number(m[1]);
      if (h > 12 || h === 0) continue;
      out.push({ at: m.index!, h, m: Number(m[2] ?? 0), ap: (m[3].toLowerCase() + "m") as "am" | "pm", text: m[0] });
    } else {
      let h = Number(m[4]);
      const mi = Number(m[5]);
      if (h > 23 || mi > 59) continue;
      let ap: Time["ap"] = null;
      if (h > 12) {
        h -= 12; // 24-hour clock
        ap = "pm";
      }
      out.push({ at: m.index!, h, m: mi, ap, text: m[0] });
    }
  }
  // A range's first end takes its half of the day from the second: "6:30-8:00 PM" is 6:30 pm,
  // "11-1 pm" is 11 am. "9-10:30 am" also gives the bare "9".
  const range = new RegExp(String.raw`\b(\d{1,2})(?:[:.](\d{2}))?\s*(?:-|to|until)\s*(\d{1,2})(?:[:.](\d{2}))?\s*${AP}`, "gi");
  for (const m of s.matchAll(range)) {
    const h = Number(m[1]);
    const mi = Number(m[2] ?? 0);
    if (h < 1 || h > 12) continue;
    const endAp = (m[5].toLowerCase() + "m") as "am" | "pm";
    const before = (h % 12) * 60 + mi < (Number(m[3]) % 12) * 60 + Number(m[4] ?? 0);
    const ap = before ? endAp : endAp === "pm" ? "am" : "pm";
    const hit = out.find((t) => t.at === m.index);
    if (hit) {
      if (!hit.ap) hit.ap = ap;
    } else out.push({ at: m.index!, h, m: mi, ap, text: m[1] + (m[2] ? `:${m[2]}` : "") });
  }
  return out.map(({ at: _at, ...t }) => t);
}

export const timeMatches = (t: Time, pool: Time[]) => pool.some((p) => p.h === t.h && p.m === t.m && (!t.ap || !p.ap || p.ap === t.ap));

/** Weekdays (0-6). Sources also count abbreviations ("Wed") and Spanish names. */
export function extractWeekdays(text: string, { source = false } = {}): Set<number> {
  const s = prep(text);
  const out = new Set<number>();
  for (const m of s.matchAll(/\b(sun|mon|tues|wednes|thurs|fri|satur)days?\b/gi)) out.add(DAYS.findIndex((d) => d.startsWith(m[1].toLowerCase())));
  if (source) {
    for (const m of s.matchAll(/\b(Sun|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat|SUN|MON|TUE|TUES|WED|THU|THUR|THURS|FRI|SAT)\b/g)) out.add(DAYS.findIndex((d) => d.startsWith(m[1].toLowerCase().slice(0, 3))));
    for (const m of s.toLowerCase().matchAll(/(domingo|lunes|martes|mi[ée]rcoles|jueves|viernes|s[áa]bado)s?\b/g)) out.add(SPANISH_DAYS[m[1]]);
  }
  return out;
}

const monthNum = (name: string) => MONTHS.findIndex((m) => m.startsWith(name.toLowerCase().slice(0, 3))) + 1;

export type DateToken = { keys: Set<string>; text: string };

/** Dates as sets of "M-D" keys. A numeric date that could be either order yields both. */
export function extractDates(text: string, { source = false } = {}): DateToken[] {
  const s = prep(text);
  const out: DateToken[] = [];
  const add = (keys: Array<string | null>, t: string) => {
    const k = keys.filter((x): x is string => Boolean(x));
    if (k.length) out.push({ keys: new Set(k), text: t });
  };
  const md = (m: number, d: number) => (m >= 1 && m <= 12 && d >= 1 && d <= 31 ? `${m}-${d}` : null);
  for (const m of s.matchAll(new RegExp(String.raw`\b${MONTH_RE}\.?\s+(\d{1,2})(?:st|nd|rd|th)?\b(?:\s*(?:-|to|through|&|and)\s*(\d{1,2})(?:st|nd|rd|th)?\b(?!:))?`, "gi"))) {
    const mo = monthNum(m[1]);
    add([md(mo, Number(m[2]))], m[0]);
    if (m[3]) add([md(mo, Number(m[3]))], m[0]);
  }
  for (const m of s.matchAll(new RegExp(String.raw`\b(\d{1,2})(?:st|nd|rd|th)?\s+(?:of\s+)?${MONTH_RE}\b`, "gi"))) add([md(monthNum(m[2]), Number(m[1]))], m[0]);
  for (const m of s.matchAll(/\b(\d{4})-(\d{2})-(\d{2})\b/g)) add([md(Number(m[2]), Number(m[3]))], m[0]);
  // 12/24, 12/24/2026, 11.29.2026, 24.12.26 (a dotted date needs its year: "10.30" is a time or a decimal).
  for (const m of s.matchAll(/(?<![\d/.:])(\d{1,2})\/(\d{1,2})(?:\/(\d{2,4}))?(?![\d/])|(?<![\d.:])(\d{1,2})\.(\d{1,2})\.(\d{2,4})(?!\d|\.\d)/g)) {
    const a = Number(m[1] ?? m[4]);
    const b = Number(m[2] ?? m[5]);
    add([md(a, b), md(b, a)], m[0]);
  }
  if (source) {
    const lower = s.toLowerCase();
    for (const m of lower.matchAll(new RegExp(String.raw`(\d{1,2})\s+de\s+(${SPANISH_MONTHS.join("|")})`, "g"))) add([md(SPANISH_MONTHS.indexOf(m[2]) + 1, Number(m[1]))], m[0]);
  }
  return out;
}

type NumberToken = { kind: "money" | "unit" | "number"; key: string; num?: string; unit?: string; text: string };

/** Numbers left after times, dates and citations are taken out: money, number + unit, and bare numbers. */
export function extractNumbers(text: string): NumberToken[] {
  let s = prep(text);
  const out: NumberToken[] = [];
  s = s.replace(/[$£€]\s?(\d[\d,]*)(?:\.(\d{1,2}))?/g, (all, n: string, c?: string) => {
    out.push({ kind: "money", key: `${all[0]}${n.replace(/,/g, "")}${c && c !== "00" ? "." + c : ""}`, text: all });
    return " ";
  });
  const wordRe = new RegExp(String.raw`\b(${Object.keys(NUM_WORDS).filter((w) => NUM_WORDS[w] && !/(st|nd|rd|th)$/.test(w)).join("|")})(?=[\s-]+(?:${UNITS})\b)`, "gi");
  s = s.replace(wordRe, (w) => String(NUM_WORDS[w.toLowerCase()]));
  s = s.replace(new RegExp(String.raw`\b(\d[\d,]*)(?:\.\d+)?\s*-?\s*(${UNITS})(?![\w])`, "gi"), (all, n: string, u: string, at: number, str: string) => {
    if (/\b\p{Lu}[\p{L}'-]*\s+$/u.test(str.slice(0, at))) return all; // "Stage 123 services": a label number, read below as a number
    out.push({ kind: "unit", key: `${n.replace(/,/g, "")} ${unitStem(u)}`, num: n.replace(/,/g, ""), unit: unitStem(u), text: all });
    return " ";
  });
  for (const m of s.matchAll(/(?<![\w.])(\d[\d,]*\d|\d)(?:st|nd|rd|th|s)?(?![\w])/g)) out.push({ kind: "number", key: m[1].replace(/,/g, ""), text: m[0] });
  return out;
}

const unitStem = (u: string) => {
  u = u.toLowerCase();
  if (u === "%" || u === "percent") return "%";
  if (/^hrs?$/.test(u)) return "hour";
  if (/^mins?$/.test(u)) return "minute";
  if (u === "people" || u === "members") return u;
  if (u === "classes") return "class";
  if (u === "campuses") return "campus";
  return u.replace(/s$/, "");
};

/** Source numbers: every number (number words and ordinals included) and every number + unit pair. */
function sourceNumbers(text: string) {
  let s = prep(text).replace(/(\d),(\d{3})\b/g, "$1$2");
  const nums = new Set<string>();
  const units = new Set<string>();
  const money = new Set<string>();
  for (const m of s.matchAll(/[$£€]\s?(\d+)(?:\.(\d{1,2}))?/g)) money.add(`${m[0][0]}${m[1]}${m[2] && m[2] !== "00" ? "." + m[2] : ""}`);
  s = s.replace(new RegExp(String.raw`\b(${Object.keys(NUM_WORDS).join("|")})\b`, "gi"), (w) => String(NUM_WORDS[w.toLowerCase()]));
  // Bare numbers, not counting the minutes of a clock time ("6:30" does not give 30).
  for (const m of s.replace(/\b\d{1,2}[:.]\d{2}\b/g, " ").matchAll(/(?<!\d)(\d+)(?!\d)/g)) nums.add(String(Number(m[1])));
  for (const m of s.matchAll(new RegExp(String.raw`(?<!\d)(\d+)(?:\.\d+)?\s*-?\s*(${UNITS})(?![\w])`, "gi"))) units.add(`${Number(m[1])} ${unitStem(m[2])}`);
  for (const m of s.matchAll(new RegExp(String.raw`\b(${UNITS})\s*:\s*(\d+)\b`, "gi"))) units.add(`${Number(m[2])} ${unitStem(m[1])}`); // "Locations: 6"
  return { nums, units, money };
}

/**
 * Proper names: capitalised runs that do not start the sentence, minus stop words, weekday and month
 * names, and the church's own name words at either end of a run.
 */
export function extractNames(sentence: string, churchName = ""): string[] {
  const churchWords = new Set(normWords(churchName).trim().split(" ").filter(Boolean));
  const s = prep(sentence).replace(/\b[A-Z][a-z]?\.(?=\s)/g, (m) => m.replace(".", "")); // "St." -> "St"
  const words = [...s.matchAll(/[\p{L}\p{N}][\p{L}\p{N}'&-]*|[^\s\p{L}\p{N}]+/gu)].map((m) => m[0]);
  const runs: string[] = [];
  let run: string[] = [];
  let first = true;
  const edge = (w: string) => CONNECTORS.has(w.toLowerCase()) || churchWords.has(normWords(w).trim());
  const flush = () => {
    while (run.length && edge(run[0])) run.shift();
    while (run.length && edge(run[run.length - 1])) run.pop();
    if (run.length && run.join(" ").length > 1) runs.push(run.join(" "));
    run = [];
  };
  for (let i = 0; i < words.length; i++) {
    const w = words[i];
    if (!/[\p{L}\p{N}]/u.test(w)) {
      // Punctuation breaks a run; "Suits: Families" starts afresh.
      if (w !== "'") flush();
      if (/:/.test(w)) first = true;
      continue;
    }
    const isFirst = first;
    first = false;
    const lower = w.toLowerCase().replace(/'s$/, "");
    const cap = /^\p{Lu}/u.test(w);
    const plainDay = /^(?:(sun|mon|tues|wednes|thurs|fri|satur)days?|Sun|Mon|Tue|Tues|Wed|Thu|Thur|Thurs|Fri|Sat)$/i.test(w);
    const isMonth = MONTHS.includes(lower) || /^(jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)$/i.test(lower);
    if (isFirst || !cap || STOP.has(w.toLowerCase()) || STOP.has(lower) || plainDay || isMonth) {
      if (run.length && CONNECTORS.has(w.toLowerCase()) && /^\p{Lu}/u.test(words[i + 1] ?? "")) {
        run.push(w);
        continue;
      }
      flush();
      continue;
    }
    // "English-language", "Gospel-centered": only the capitalised head is a name, and it ends the run.
    const head = w.match(/^(\p{Lu}[\p{L}\p{N}'&]*)-\p{Ll}/u);
    if (head) {
      run.push(head[1]);
      flush();
      continue;
    }
    run.push(w);
  }
  flush();
  return runs;
}

export type SourceIndex = {
  times: Time[];
  days: Set<number>;
  dates: Set<string>;
  nums: Set<string>;
  units: Set<string>;
  money: Set<string>;
  /** normWords of the whole text. */
  words: string;
  /** normWords of each short line (a heading or a field), for names whose words are together on one. */
  lines: string[];
  /** Initials of the source's capitalised runs ("Presbyterian Church in America" -> "pca"). */
  initials: Set<string>;
  /** Initialisms written in the source ("PCA"), lowercased. */
  acronyms: Set<string>;
  /** The text, for names in another script (e.g. Chinese). */
  raw: string;
};

/** Initials of a run of words, skipping connectors: "Presbyterian Church in America" -> "pca". */
const initialsOf = (name: string) =>
  name
    .split(/\s+/)
    .filter((w) => w && !CONNECTORS.has(w.toLowerCase()) && w.toLowerCase() !== "in")
    .map((w) => w[0].toLowerCase())
    .join("");

/** Text of one source, indexed for the token tests. */
export function indexSource(text: string): SourceIndex {
  const initials = new Set<string>();
  for (const m of prep(text).matchAll(/\p{Lu}[\p{L}'-]*(?:\s+(?:(?:of|in|the|and|for|de)\s+)*\p{Lu}[\p{L}'-]*)+/gu)) initials.add(initialsOf(m[0]));
  return {
    times: extractTimes(text),
    days: extractWeekdays(text, { source: true }),
    dates: new Set(extractDates(text, { source: true }).flatMap((d) => [...d.keys])),
    ...sourceNumbers(text),
    words: normWords(text) + (/espa[ñn]ol/i.test(text) ? "spanish " : ""),
    lines: text.split("\n").filter((l) => l.length <= NAME_LINE).map(normWords),
    initials,
    acronyms: new Set([...prep(text).matchAll(/\b[A-Z]{2,6}\b/g)].map((m) => m[0].toLowerCase())),
    raw: prep(text).toLowerCase(),
  };
}

/** Markdown links -> their text; bold/italic/code marks and citation markers removed. */
export function stripMarkup(s: string): string {
  return String(s).replace(/\[([^\]]*)\]\((?:[^()]|\([^)]*\))*\)/g, "$1").replace(/\[(?:s\d+|inferred)\]/gi, " ").replace(/<https?:[^>]+>/g, " ").replace(/https?:\/\/\S+/g, " ").replace(/[*_`]+/g, "").replace(/\s+/g, " ").trim();
}

// A run of another script (Chinese, Korean, Arabic, Cyrillic, …): a name in the page's own language.
const OTHER_SCRIPT = /[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Arabic}\p{Script=Cyrillic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}\p{Script=Greek}][\p{L}\p{M}\p{N}]*(?:\s+[\p{Script=Han}\p{Script=Hangul}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Arabic}\p{Script=Cyrillic}\p{Script=Hebrew}\p{Script=Thai}\p{Script=Devanagari}\p{Script=Greek}][\p{L}\p{M}\p{N}]*)*/gu;

/**
 * Whether a name is supported by a source: its words in sequence; or, for a list ("Kids and Students"),
 * each part; or a state written as its code (or back); or an initialism and the words it stands for (or
 * back); or all its words together on one short line ("Vigil" and "Mass" in "Saturday Vigil Mass: 4 pm").
 */
function nameIn(name: string, src: SourceIndex): boolean {
  const key = normWords(name);
  if (src.words.includes(key)) return true;
  const parts = name.split(LIST_JOINERS).map(normWords);
  if (parts.length > 1 && parts.every((k) => src.words.includes(k))) return true;
  const bare = key.trim();
  if (/^[A-Z]{2}$/.test(name) && STATES[bare] && src.words.includes(` ${STATES[bare]} `)) return true;
  if (STATE_CODE.has(bare) && src.acronyms.has(STATE_CODE.get(bare)!)) return true; // "OR" in capitals, never the word "or"
  if (/^[A-Z]{3,6}$/.test(name) && src.initials.has(name.toLowerCase())) return true;
  const words = bare.split(" ");
  if (words.length >= 3 && src.acronyms.has(initialsOf(name))) return true;
  if (words.length >= 2) return src.lines.some((l) => words.every((w) => l.includes(` ${w} `)));
  return false;
}

export type Token = { kind: string; token: string; test: (src: SourceIndex) => boolean };

/** Everything checkable in a sentence. */
export function sentenceTokens(sentence: string, churchName: string): Token[] {
  const clean = stripMarkup(sentence);
  const tokens: Token[] = [];
  const times = extractTimes(clean);
  for (const t of times) tokens.push({ kind: "time", token: t.text.trim(), test: (src) => timeMatches(t, src.times) });
  for (const d of extractWeekdays(clean)) tokens.push({ kind: "weekday", token: DAYS[d], test: (src) => src.days.has(d) });
  const dates = extractDates(clean);
  for (const d of dates) tokens.push({ kind: "date", token: d.text, test: (src) => [...d.keys].some((k) => src.dates.has(k)) });
  // Numbers: take out what was already read as a time or date.
  let rest = clean;
  for (const t of [...dates.map((d) => d.text), ...times.map((t) => t.text)].sort((a, b) => b.length - a.length)) rest = rest.split(t).join(" ");
  for (const n of extractNumbers(rest)) {
    if (n.kind === "money") tokens.push({ kind: "money", token: n.text.trim(), test: (src) => src.money.has(n.key) });
    else if (n.kind === "unit") tokens.push({ kind: "unit", token: n.text.trim(), test: (src) => src.units.has(`${Number(n.num)} ${n.unit}`) });
    else tokens.push({ kind: "number", token: n.text.trim(), test: (src) => src.nums.has(String(Number(n.key))) });
  }
  // A name written beside its own-language form ("the Chinese (中文) congregation") is supported by
  // that form being in the source.
  const ownLanguage = [...clean.matchAll(OTHER_SCRIPT)].map((m) => m[0].toLowerCase());
  for (const name of extractNames(clean, churchName)) {
    const besideOwn = ownLanguage.filter((o) => new RegExp(`${escape(name)}\\s*\\(\\s*${escape(o)}|${escape(o)}\\s*\\(\\s*${escape(name)}`, "i").test(clean));
    tokens.push({ kind: "name", token: name, test: (src) => nameIn(name, src) || besideOwn.some((o) => src.raw.includes(o)) });
  }
  return tokens;
}

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// ---------- sentences ----------

const CITE_GROUP = /(?:\s*\[(?:s\d+|inferred)\])+/gi;

/** Splits a line's body into sentences, each with the citation group that ends it ("" when none). */
export function splitSentences(body: string): Array<{ text: string; cite: string }> {
  const pieces: Array<{ text: string; cite: string }> = [];
  let last = 0;
  for (const m of body.matchAll(CITE_GROUP)) {
    pieces.push({ text: body.slice(last, m.index), cite: m[0] });
    last = m.index! + m[0].length;
  }
  const tail = body.slice(last);
  if (/[\p{L}\p{N}]/u.test(tail)) pieces.push({ text: tail, cite: "" });
  else if (pieces.length) pieces[pieces.length - 1].cite += tail; // a trailing "." after the citation
  const out: Array<{ text: string; cite: string }> = [];
  for (const p of pieces) {
    const parts = splitPlain(p.text);
    parts.forEach((t, i) => out.push({ text: t, cite: i === parts.length - 1 ? p.cite : "" }));
  }
  return out.filter((x) => /[\p{L}\p{N}]/u.test(x.text));
}

function splitPlain(text: string): string[] {
  const parts: string[] = [];
  let start = 0;
  for (const m of text.matchAll(/[.!?]["'”’)\]]?\s+(?=["'“‘(]?[\p{Lu}\p{N}])/gu)) {
    if ((text.slice(0, m.index! + m[0].length).match(/["“”]/g) ?? []).length % 2) continue; // inside a quotation
    const before = text.slice(start, m.index).match(/([\p{L}.]+)$/u)?.[1] ?? "";
    const word = before.toLowerCase().replace(/\.$/, "");
    if (ABBR.has(word) || /^\p{L}$/u.test(word) || /^(?:\p{L}\.)+\p{L}$/u.test(word)) continue; // "St.", "J.", "U.S."
    parts.push(text.slice(start, m.index! + m[0].length).trim());
    start = m.index! + m[0].length;
  }
  parts.push(text.slice(start).trim());
  return parts.filter(Boolean);
}

const citedIds = (cite: string) => [...cite.matchAll(/\[(s\d+)\]/gi)].map((m) => m[1].toLowerCase());

export type CheckReport = {
  sentences: number;
  kept: number;
  dropped: Array<{ sentence: string; reason: string; failing: Array<{ kind: string; token: string }>; cited: string[] }>;
  inferred: number;
  inferredDropped: number;
  droppedSensitive: number;
  cited: number;
  untested: number;
  unknownIds: string[];
};

/**
 * Checks one page. sources: ref -> indexSource(text). opts.sensitive: a sentence matching it is dropped
 * (outside pages). Returns the page rebuilt from the kept sentences, and the report.
 */
export function checkPage(markdown: string, sources: Map<string, SourceIndex>, churchName: string, opts: { sensitive?: RegExp } = {}): { markdown: string; report: CheckReport } {
  const lines = markdown.split("\n");
  const report: CheckReport = { sentences: 0, kept: 0, dropped: [], inferred: 0, inferredDropped: 0, droppedSensitive: 0, cited: 0, untested: 0, unknownIds: [] };
  // Sources cited anywhere on the page (for inferred sentences).
  const pageIds = new Set([...markdown.matchAll(/\[(s\d+)\]/gi)].map((m) => m[1].toLowerCase()).filter((id) => sources.has(id)));
  const out: string[] = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      out.push(line);
      continue;
    }
    if (inFence || /^\s*(#|<!--|$)/.test(line) || /^\s*(-{3,}|\|[\s:|-]+\|)\s*$/.test(line)) {
      out.push(line);
      continue;
    }
    const prefix = line.match(/^\s*(?:>\s*)?(?:[-*+]\s+|\d+[.)]\s+)?/)![0];
    const body = line.slice(prefix.length);
    const keptParts: string[] = [];
    for (const sent of splitSentences(body)) {
      report.sentences++;
      const ids = citedIds(sent.cite);
      const known = ids.filter((id) => sources.has(id));
      for (const id of ids) if (!sources.has(id) && !report.unknownIds.includes(id)) report.unknownIds.push(id);
      const inferred = /\[inferred\]/i.test(sent.cite);
      const full = (sent.text + sent.cite).trim();
      const drop = (reason: string, failing: Array<{ kind: string; token: string }> = []) => report.dropped.push({ sentence: full, reason, failing, cited: ids });
      if (opts.sensitive?.test(sent.text)) {
        report.droppedSensitive++;
        drop("sensitive");
        continue;
      }
      if (!known.length && !inferred) {
        drop(ids.length ? "unknown-source" : "uncited");
        continue;
      }
      const tokens = sentenceTokens(sent.text, churchName);
      const pool = known.length ? known : [...pageIds];
      const failing = tokens.filter((t) => !pool.some((id) => t.test(sources.get(id)!))).map((t) => ({ kind: t.kind, token: t.token }));
      if (failing.length) {
        if (!known.length) report.inferredDropped++;
        drop(known.length ? "token" : "inferred-token", failing);
        continue;
      }
      report.kept++;
      if (known.length) {
        report.cited++;
        if (!tokens.length) report.untested++;
      } else report.inferred++;
      keptParts.push(full);
    }
    if (keptParts.length) out.push(prefix + keptParts.join(" "));
    else if (!splitSentences(body).length) out.push(line); // nothing checkable on the line (e.g. a lone link)
  }
  return { markdown: dropEmptyHeadings(out).join("\n").replace(/\n{3,}/g, "\n\n"), report };
}

/** A heading left with nothing under it (before the next heading of the same or a higher level) goes. */
function dropEmptyHeadings(lines: string[]): string[] {
  const level = (l: string) => l.match(/^(#{1,6})\s/)?.[1].length ?? 0;
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const lv = level(lines[i]);
    if (lv > 1) {
      let j = i + 1;
      while (j < lines.length && (/^\s*$/.test(lines[j]) || /^\s*<!--/.test(lines[j]))) j++;
      if (j >= lines.length || (level(lines[j]) && level(lines[j]) <= lv)) {
        i = j - 1;
        continue;
      }
    }
    out.push(lines[i]);
  }
  return out;
}

// ---------- right church ----------

export type KnowledgeChurch = { name: string; website: string; city?: string | null; region?: string | null; country?: string | null };

export function siteKey(website: string): string {
  try {
    const u = new URL(website);
    const path = u.pathname.replace(/\/+$/, "");
    return (u.host.replace(/^www\./, "") + path).toLowerCase();
  } catch {
    return "";
  }
}

export const townOf = (church: KnowledgeChurch) => {
  const t = String(church.city ?? "").split("(")[0].trim();
  return /not stated|unknown/i.test(t) ? "" : t;
};

/** Street addresses on the church's own pages, as "number firstword" keys ("1400 chattanooga"). */
export function extractAddresses(text: string): Set<string> {
  const keys = new Set<string>();
  const re = /\b(\d{2,6})\s+(?:[NSEW]\.?\s+)?([A-Z][\w'.-]*)(?:\s+[A-Z0-9][\w'.-]*){0,3}\s+(Street|St|Road|Rd|Avenue|Ave|Highway|Hwy|Drive|Dr|Boulevard|Blvd|Lane|Ln|Way|Pike|Parkway|Pkwy|Court|Ct|Circle|Cir|Place|Pl|Trail|Trl|Terrace|Bypass|Byp)\b/g;
  for (const m of prep(text).matchAll(re)) keys.add(normWords(`${m[1]} ${m[2]}`).trim());
  // "Hwy 41" style: number after the street word.
  for (const m of prep(text).matchAll(/\b(\d{2,6})\s+(Highway|Hwy|US|Route|Rte|State Route)\s+(\d{1,4})\b/g)) keys.add(normWords(m[0]).trim());
  return keys;
}

const coreName = (name: string) => {
  const words = normWords(name).trim().split(" ").filter(Boolean);
  while (words[0] === "the") words.shift();
  while (words.length && ["church", "community", "chapel", "fellowship"].includes(words[words.length - 1])) words.pop();
  return words.length >= 2 ? ` ${words.join(" ")} ` : null;
};

/** Whether an outside page is about this church. addresses: from extractAddresses over its own pages. */
export function rightChurch(page: { body?: string; text?: string }, church: KnowledgeChurch, addresses = new Set<string>()): { ok: boolean; why: string } {
  const key = siteKey(church.website);
  if (key && String(page.body ?? "").toLowerCase().includes(key)) return { ok: true, why: "website" };
  const words = normWords(page.text ?? "");
  for (const a of addresses) if (words.includes(` ${a} `)) return { ok: true, why: "address" };
  const town = townOf(church);
  if (town && words.includes(normWords(town))) {
    const full = normWords(church.name);
    const core = coreName(church.name);
    if (words.includes(full) || (core && words.includes(core))) return { ok: true, why: "name+town" };
  }
  return { ok: false, why: "no website, address or name with town" };
}
