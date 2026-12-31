import { competitors, type FollowedTeam, type ScoreEvent } from "./models";
import { teamSource } from "./providers/schedule";
import type { ListPreferences } from "./scoreboard";

/** An individual edition, never a subscription to every event in its sport. */
export interface EditionFollow { readonly source: "cs2" | "ifsc"; readonly key: string; readonly name: string }
export const editionID = (e: EditionFollow) => `${e.source}:${e.key}`;
export function sanitizeEditions(raw: unknown): EditionFollow[] {
  if (!Array.isArray(raw)) return [];
  const out = new Map<string, EditionFollow>();
  for (const e of raw) {
    if (!e || typeof e !== "object" || typeof e.name !== "string" || !e.name.trim() || typeof e.key !== "string") continue;
    if (e.source === "cs2" ? !/^[a-z0-9][a-z0-9-]{0,199}$/.test(e.key) : e.source !== "ifsc" || !/^[1-9][0-9]{0,9}$/.test(e.key)) continue;
    const item = {source:e.source, key:e.key, name:e.name.slice(0,200)} as EditionFollow;
    out.set(editionID(item), item);
  }
  return [...out.values()];
}
export function matchesEdition(event: ScoreEvent, edition: EditionFollow): boolean {
  return edition.source === "cs2" ? event.ref?.kind === "counterStrike" && event.ref.tournament === edition.key
    : event.ref?.kind === "climbing" && String(event.ref.eventID) === edition.key;
}
export function followedEdition(event: ScoreEvent, prefs: Pick<ListPreferences, "editions">): boolean {
  return (prefs.editions ?? []).some(e => matchesEdition(event, e));
}
export function pollingIDs(prefs: ListPreferences): string[] {
  const ids = [...prefs.enabledLeagues, ...(prefs.editions ?? []).map(e => e.source)];
  // Team follows are independent of competition follows. Poll their home boards as well.
  for (const team of prefs.followed) {
    // Soccer has no one board: its next game says which competition to watch.
    const source = teamSource(team.id);
    const id = team.id.startsWith("cs-") ? "cs2" : source && source.sport !== "soccer" ? source.league : null;
    if (id) ids.push(id);
  }
  return [...new Set(ids)];
}
/** Followed teams as stored, made safe: malformed entries drop out. */
export function sanitizeFollowed(raw: unknown): FollowedTeam[] {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((t): FollowedTeam[] => {
    if (!t || typeof t !== "object") return [];
    const { id, name, logo } = t as Record<string, unknown>;
    // Teams from sports no longer offered (hockey) drop out, as on the Mac.
    if (typeof id !== "string" || typeof name !== "string" || id.startsWith("espn-hockey-")) return [];
    return [{ id, name, logo: typeof logo === "string" ? logo : null }];
  });
}
/** Muted teams as stored: only those followed. */
export function sanitizeMuted(raw: unknown, followed: readonly FollowedTeam[]): string[] {
  if (!Array.isArray(raw) || !raw.every((x) => typeof x === "string")) return [];
  return [...new Set(raw as string[])].filter(id => followed.some(t => t.id === id));
}
type AlertPreferences = Pick<ListPreferences, "followed"> & {readonly notifyFollowed: boolean; readonly mutedTeams: readonly string[]};
/**
 * The teams whose games earn this person an alert: followed, not muted, with
 * alerts on. The one rule, for the open tab (`alertsFor`) and for the Worker's
 * pushes (worker/push/subscriptions.ts), which keeps this list per account.
 */
export function alertTeams(prefs: AlertPreferences): string[] {
  return prefs.notifyFollowed ? prefs.followed.map(t => t.id).filter(id => !prefs.mutedTeams.includes(id)) : [];
}
export function alertsFor(event: ScoreEvent, prefs: AlertPreferences): boolean {
  const teams = alertTeams(prefs);
  return competitors(event).some(c => c.id != null && teams.includes(c.id));
}
export function inclusionReasons(event: ScoreEvent, prefs: ListPreferences): string[] {
  const reasons = prefs.followed.filter(t => competitors(event).some(c => c.id === t.id)).map(t => `Following ${t.name} · All competitions`);
  reasons.push(...(prefs.editions ?? []).filter(e => matchesEdition(event,e)).map(e => `Following ${e.name}`));
  return reasons;
}
