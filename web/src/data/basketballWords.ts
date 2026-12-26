/**
 * ESPN's basketball plays, read as words (Basketball.swift `NBADetail`): what
 * the scores list and a game's page both say of them. A module of its own, so
 * the list doesn't load the game page's. Pure.
 */

/** ESPN's play text tidied: one line, no assist, no stray space before "'s". */
export function plain(text: string): string {
  let s = text.split(/\s+/).filter(Boolean).join(" ");
  const open = s.lastIndexOf(" (");
  if (open >= 0 && s.endsWith(")") && s.slice(open + 2).includes("assist")) s = s.slice(0, open);
  return s.replaceAll(" 's ", "'s ");
}

/**
 * Plays worth a line in the scores list on their own: shots and free
 * throws, turnovers, fouls, goaltending, ejections, and anything that
 * scored. Rebounds, timeouts, substitutions, reviews and period ends aren't.
 */
export function isNotable(type: number | null, scoreValue: number | null): boolean {
  if ((scoreValue ?? 0) > 0) return true;
  if (type == null) return true;
  const fouls = new Set([22, 24, 29, 30, 31, 32, 33, 35, 40, 42, 43, 44, 45, 48]);
  return (type >= 91 && type <= 153) || type === 282 || (type >= 61 && type <= 90) || fouls.has(type) || type === 9 || type === 517;
}
