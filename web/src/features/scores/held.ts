/**
 * Places held while the leagues answer, so nothing jumps as they do. Each
 * feed answers in its own time; before, a section appeared when its did and
 * pushed the ones under it down, several times a load. Now every section
 * stands in its place from the first paint, with as many rows as it had the
 * last time on this device (else a sensible few), and its games take those
 * places as they arrive. What turns out not to be needed (an idle league,
 * a row too many) is given back once, when every league has answered, or
 * HOLD_LIMIT after the first did if one hangs.
 *
 * A device with nothing remembered can only guess at the rows, so games
 * arriving in a guess would push the rest about. There the whole list stays
 * placeholders for a moment (FIRST_HOLD_LIMIT at most) and is swapped for
 * the real one once; a league later than that joins at the end.
 *
 * Tiles are held the same way, a tier at a time.
 *
 * It's this browser's memory of a layout, not a setting: league IDs and row
 * shapes, on their own keys, never synced.
 */
import { contextLine } from "../../data/format";
import { leagueWithID } from "../../data/leagues";
import type { ScoreEvent } from "../../data/models";
import { MY_TEAMS, type Section, type TierKind, type TierPlan } from "../../data/scoreboard";
import type { Settings } from "../../state/settings";

/** What a row's height comes from: two teams or a titled event, and the line under them. */
export type RowShape = "match" | "match+" | "field" | "field+";

export interface ListShape {
  /** The leagues followed at the time: one of these without a section had nothing on. */
  readonly leagues: readonly string[];
  /** In the order shown. */
  readonly sections: readonly { readonly id: string; readonly rows: readonly RowShape[] }[];
}

export interface HeldSection extends Section {
  /** Rows still held after the games that have arrived. */
  readonly held: readonly RowShape[];
  /** Not answered, or answered with nothing: the held rows draw as placeholders. */
  readonly pending: boolean;
}

/** The longest places are held after the first answer (ms): past it, a late league just arrives. */
export const HOLD_LIMIT = 4000;
/** The same with nothing remembered, where games that have arrived wait too. */
export const FIRST_HOLD_LIMIT = 1200;

/** A league never seen here: a couple of rows. */
const FIRST_ROWS = 2;

export function rowShape(event: ScoreEvent): RowShape {
  const line = contextLine(event) != null;
  return event.content.kind === "field" ? (line ? "field+" : "field") : line ? "match+" : "match";
}

export function listShape(sections: readonly Section[], leagues: readonly string[]): ListShape {
  return { leagues, sections: sections.filter((s) => s.events.length > 0).map((s) => ({ id: s.id, rows: s.events.map(rowShape) })) };
}

type Prefs = Pick<Settings, "enabledLeagues" | "followed" | "editions" | "liveFirst">;

/** The sections to draw: as they are once settled; until then, each with its place held. */
export function holdSections(sections: readonly Section[], prefs: Prefs, shape: ListShape | null, settled: boolean): HeldSection[] {
  if (settled) return sections.map((s) => ({ ...s, held: [], pending: false }));
  if (!shape) sections = [];
  const listed = [...new Set([MY_TEAMS, ...prefs.enabledLeagues, ...prefs.editions.map((e) => e.source)])];
  // Live leagues first is an order only the answers know: last time's holds until they're all in.
  const last = shape?.sections.map((s) => s.id).filter((id) => listed.includes(id)) ?? [];
  const order = prefs.liveFirst ? [...new Set([...last, ...listed])] : listed;
  return order.flatMap((id): HeldSection[] => {
    const rows = heldRows(id, prefs, shape);
    const section = sections.find((s) => s.id === id);
    if (section) return [{ ...section, held: section.failed ? [] : rows.slice(section.events.length), pending: false }];
    if (rows.length === 0) return [];
    const league = leagueWithID(id);
    if (!league && id !== MY_TEAMS) return [];
    return [{ id, title: league?.name ?? "My Teams", sport: league?.sport ?? null, events: [], failed: false, liveCount: 0, held: rows, pending: true }];
  });
}

/** Leagues that missed the first visit's swap go last, so they push nothing already being read. */
export function lateLast<T extends { readonly id: string }>(sections: readonly T[], late: ReadonlySet<string>): readonly T[] {
  return late.size === 0 ? sections : [...sections.filter((s) => !late.has(s.id)), ...sections.filter((s) => late.has(s.id))];
}

function heldRows(id: string, prefs: Prefs, shape: ListShape | null): readonly RowShape[] {
  if (id === MY_TEAMS && prefs.followed.length === 0) return [];
  const last = shape?.sections.find((s) => s.id === id);
  if (last) return last.rows;
  if (id === MY_TEAMS) return shape ? [] : Array<RowShape>(Math.min(prefs.followed.length, FIRST_ROWS)).fill("match");
  if (shape?.leagues.includes(id)) return [];
  return Array<RowShape>(FIRST_ROWS).fill(leagueWithID(id)?.sport === "climbing" ? "field+" : "match");
}

// MARK: - Tiles

export type BoardShape = readonly { readonly kind: TierKind; readonly large: number; readonly small: number }[];

export interface HeldTier extends TierPlan {
  /** Tiles still held after the ones that have arrived. */
  readonly held: { readonly large: number; readonly small: number };
}

const TIERS: readonly TierKind[] = ["live", "mine", "next", "final"];
const NOTHING = { large: 0, small: 0 };

const sizes = (plan: TierPlan | undefined) => {
  const large = plan?.tiles.filter((t) => t.size === "large").length ?? 0;
  return { large, small: (plan?.tiles.length ?? 0) - large };
};

export function boardShape(plans: readonly TierPlan[]): BoardShape {
  return plans.map((p) => ({ kind: p.tier.kind, ...sizes(p) }));
}

export function holdTiers(plans: readonly TierPlan[], shape: BoardShape | null, settled: boolean): HeldTier[] {
  if (settled || !shape) return plans.map((p) => ({ ...p, held: NOTHING }));
  return TIERS.flatMap((kind): HeldTier[] => {
    const plan = plans.find((p) => p.tier.kind === kind);
    const last = shape.find((t) => t.kind === kind);
    if (!plan && !last) return [];
    const have = sizes(plan);
    const held = { large: Math.max(0, (last?.large ?? 0) - have.large), small: Math.max(0, (last?.small ?? 0) - have.small) };
    return [{ ...(plan ?? { tier: { kind, events: [] }, tiles: [], heroFirst: false }), held }];
  });
}

// MARK: - Kept on this device

const LIST_KEY = "scoreline.shape.list";
const BOARD_KEY = "scoreline.shape.tiles";

function read<T>(key: string, valid: (value: unknown) => value is T): T | null {
  try {
    const value: unknown = JSON.parse(localStorage.getItem(key) ?? "null");
    return valid(value) ? value : null;
  } catch {
    return null;
  }
}

function write(key: string, value: unknown): void {
  try {
    const text = JSON.stringify(value);
    if (localStorage.getItem(key) !== text) localStorage.setItem(key, text);
  } catch {
    // Private windows may refuse storage: the next visit holds the usual few.
  }
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null;

export const readListShape = () =>
  read(LIST_KEY, (v): v is ListShape => isRecord(v) && Array.isArray(v.leagues) && Array.isArray(v.sections) && v.sections.every((s) => isRecord(s) && typeof s.id === "string" && Array.isArray(s.rows)));
export const writeListShape = (shape: ListShape) => write(LIST_KEY, shape);

const count = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < 200;
export const readBoardShape = () =>
  read(BOARD_KEY, (v): v is BoardShape => Array.isArray(v) && v.every((t) => isRecord(t) && TIERS.includes(t.kind as TierKind) && count(t.large) && count(t.small)));
export const writeBoardShape = (shape: BoardShape) => write(BOARD_KEY, shape);
