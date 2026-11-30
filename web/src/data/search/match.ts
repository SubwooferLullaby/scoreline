/**
 * How a query matches a name: the scorer behind the universal search (and
 * Sports' search). Pure, small and tested against real queries
 * (test/unit/search.test.ts), so a fix here is a fix everywhere.
 *
 * A name matches when every word typed matches a word of it (or of its
 * keywords: a team's league, a player's team), in any order. Facets (a
 * player's hometown and college) match like keywords, and can also find
 * it alone: "huntington beach" lists the players from there.
 *
 *   exact word        "lakers"   → Los Angeles Lakers
 *   word start        "lak"      → Los Angeles Lakers
 *   inside a word     "ers"      → 76ers (three letters or more)
 *   close spelling    "lebrn"    → LeBron (one slip in 4–7 letters, two from 8)
 *   initials          "lal"      → Los Angeles Lakers, "psg" → Paris Saint-Germain
 *
 * and scores by how strongly: the whole name typed beats its start, which
 * beats its words in another order, which beat initials, then letters
 * inside a word, then a close spelling; a word typed whole beats the start
 * of a longer one ("messi": Lionel Messi before Messiah Burch). Words matched in the name count more than
 * words matched in its keywords, and a name mostly typed beats a longer one
 * ("Arsenal" over "Arsenal Sarandí"). Accents, case and punctuation never
 * matter: "atletico" finds Atlético, "st louis" finds St. Louis.
 */

/** Lowercase, accents gone, "&" as "and", punctuation as spaces, spaces single. */
export function fold(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/['’.]/g, "")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

export function words(text: string): string[] {
  const f = fold(text);
  return f ? f.split(" ") : [];
}

/** A searchable name, folded once. */
export interface Prepared {
  readonly text: string;
  readonly folded: string;
  readonly words: readonly string[];
  /** The first letter of each word ("lal"), and with the digits kept whole ("76ers" → "7"). */
  readonly initials: string;
}

export function prepare(text: string): Prepared {
  const w = words(text);
  return { text, folded: w.join(" "), words: w, initials: w.map((x) => x[0]).join("") };
}

export interface Query {
  readonly raw: string;
  readonly folded: string;
  readonly words: readonly string[];
}

export function query(text: string): Query {
  const w = words(text);
  return { raw: text, folded: w.join(" "), words: w };
}

/** Typing slips forgiven for a word this long: none under 4 letters, one to 7, two from 8. */
export function slipsAllowed(length: number): number {
  return length < 4 ? 0 : length < 8 ? 1 : 2;
}

/**
 * Edit distance between `a` and the closest start of `b` (so "lebrn" is one
 * slip from "lebron…"), with swaps counted as one (Damerau). Gives up past
 * `max` and returns max + 1.
 */
export function prefixDistance(a: string, b: string, max: number): number {
  const n = a.length;
  const m = Math.min(b.length, n + max);
  if (b.length < n - max) return max + 1;
  // rows[i][j]: a[0..i) against b[0..j).
  let prev2: number[] = [];
  let prev = Array.from({ length: m + 1 }, (_, j) => j);
  for (let i = 1; i <= n; i++) {
    const cur = [i];
    let rowMin = i;
    for (let j = 1; j <= m; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let v = Math.min(prev[j]! + 1, cur[j - 1]! + 1, prev[j - 1]! + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) v = Math.min(v, prev2[j - 2]! + 1);
      cur.push(v);
      if (v < rowMin) rowMin = v;
    }
    if (rowMin > max) return max + 1;
    prev2 = prev;
    prev = cur;
  }
  // The best prefix of b: any column of the last row.
  let best = max + 1;
  for (let j = Math.max(0, n - max); j <= m; j++) best = Math.min(best, prev[j]!);
  return best;
}

/** How one typed word matches one word of a name, 0 to 1 (0: not at all). */
export function wordScore(typed: string, word: string, last: boolean): number {
  if (word === typed) return 1;
  if (word.startsWith(typed)) return typed.length === 1 && !last ? 0.5 : 0.88;
  if (typed.length >= 3 && word.includes(typed)) return 0.5;
  const max = slipsAllowed(typed.length);
  if (max === 0) return 0;
  const d = prefixDistance(typed, word, max);
  return d <= max ? 0.62 - 0.12 * d : 0;
}

export interface Match {
  readonly score: number;
  /** Character ranges of the name that matched, for bold (`[start, end)`, on `Prepared.text`). */
  readonly ranges: readonly (readonly [number, number])[];
  /** Which of the names matched best (0: the title). */
  readonly name: number;
  /** The facet the query found it by, when it wasn't the name ("Huntington Beach, CA" for a player from there). */
  readonly facet: Prepared | null;
}

/**
 * How well a query matches a thing with these names (the first its title,
 * the rest aliases: "LAL", "Man Utd") and keywords (its league, its team,
 * its sport): null when some word typed matches nothing.
 */
export function match(q: Query, names: readonly Prepared[], keywords: readonly Prepared[] = [], facets: readonly Prepared[] = []): Match | null {
  if (q.words.length === 0) return null;
  let best: Match | null = null;
  for (let n = 0; n < names.length; n++) {
    const m = matchName(q, names[n]!, keywords, facets);
    if (m && (!best || m.score > best.score)) best = { ...m, name: n };
  }
  return best;
}

/** How well one typed word matches a list of phrases (a word of one, or the whole of one), 0 to 1. */
function phraseScore(typed: string, phrases: readonly Prepared[], last: boolean): [number, Prepared | null] {
  let best = 0;
  let which: Prepared | null = null;
  for (const k of phrases) {
    let s = k.folded === typed ? 1 : 0;
    for (const w of k.words) if (s < 1) s = Math.max(s, wordScore(typed, w, last));
    if (s > best) {
      best = s;
      which = k;
    }
  }
  return [best, which];
}

function matchName(q: Query, name: Prepared, keywords: readonly Prepared[], facets: readonly Prepared[]): Omit<Match, "name"> | null {
  // The whole name typed: the strongest.
  if (name.folded === q.folded) return { score: 1000, ranges: rangesFor(name, q.words.map(() => 1), q), facet: null };
  // Initials: "lal", "psg", for names of two words or more.
  if (q.words.length === 1 && q.folded.length >= 2 && name.words.length >= 2 && name.initials === q.folded) return { score: 780, ranges: [], facet: null };

  let total = 0;
  let inName = 0;
  let whole = 0;
  let inOrder = true;
  let lastPos = -1;
  let startsName = false;
  const used = new Set<number>();
  const perWord: number[] = [];
  let facet: Prepared | null = null;
  let byFacet = 0;
  for (let i = 0; i < q.words.length; i++) {
    const typed = q.words[i]!;
    const lastWord = i === q.words.length - 1;
    let bestScore = 0;
    let bestPos = -1;
    for (let j = 0; j < name.words.length; j++) {
      if (used.has(j)) continue;
      const s = wordScore(typed, name.words[j]!, lastWord);
      if (s > bestScore || (s === bestScore && s > 0 && j === lastPos + 1)) {
        bestScore = s;
        bestPos = j;
      }
    }
    let kw = 0;
    for (const k of keywords) {
      if (k.folded === typed) kw = Math.max(kw, 0.7);
      for (const w of k.words) kw = Math.max(kw, wordScore(typed, w, lastWord) * 0.6);
    }
    const [fs, f] = facets.length ? phraseScore(typed, facets, lastWord) : [0, null];
    const viaFacet = fs * 0.6 > kw;
    if (viaFacet) kw = fs * 0.6;
    if (bestScore === 0 && kw === 0) return null;
    if (bestScore >= kw) {
      used.add(bestPos);
      if (bestPos < lastPos) inOrder = false;
      if (i === 0 && bestPos === 0) startsName = true;
      lastPos = bestPos;
      inName++;
      if (bestScore === 1) whole++;
      total += bestScore;
      perWord.push(bestScore);
    } else {
      total += kw;
      perWord.push(0);
      if (viaFacet) {
        facet ??= f;
        byFacet++;
      }
    }
  }
  const n = q.words.length;
  // Keywords narrow a name ("boyd ohio state"); a facet can find it alone ("huntington beach": who's from there).
  if (inName === 0 && byFacet < n) return null;
  const score =
    300 +
    400 * (total / n) +
    // A name mostly typed beats a longer one ("Arsenal" over "Arsenal Sarandí").
    80 * (used.size / name.words.length) +
    (inOrder ? 30 : 0) +
    (inName === n ? 40 : 0) +
    // Typed from the name's start ("los ang"), and words typed whole ("messi" is Messi, not Messiah).
    (startsName && inOrder ? 60 : 0) +
    60 * (whole / n);
  return { score, ranges: rangesFor(name, perWord, q), facet };
}

/** The ranges of `name.text` its matched words cover (each word's typed length, at its start). */
function rangesFor(name: Prepared, perWord: readonly number[] | null, q: Query): [number, number][] {
  const text = name.text;
  const lower = text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  // Word starts in the display text (the same words `prepare` folds, accents aside).
  const starts: { at: number; word: string }[] = [];
  const re = /[\p{L}\p{N}][\p{L}\p{N}'’.]*/gu;
  for (let m = re.exec(lower); m; m = re.exec(lower)) starts.push({ at: m.index, word: m[0].replace(/['’.]/g, "") });
  const out: [number, number][] = [];
  if (perWord == null) {
    // The name's start: through as many characters as were typed.
    let left = q.folded.replace(/ /g, "").length;
    for (const s of starts) {
      if (left <= 0) break;
      const take = Math.min(left, s.word.length);
      out.push([s.at, s.at + take]);
      left -= take;
    }
    return out;
  }
  const used = new Set<number>();
  q.words.forEach((typed, i) => {
    if ((perWord[i] ?? 0) < 0.85) return;
    const k = starts.findIndex((s, j) => !used.has(j) && s.word.startsWith(typed));
    if (k < 0) return;
    used.add(k);
    out.push([starts[k]!.at, starts[k]!.at + typed.length]);
  });
  return out.sort((a, b) => a[0] - b[0]);
}
