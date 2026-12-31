/**
 * Sharing a game: the system's share sheet where a finger is the pointer
 * (a phone, a tablet), the link on the clipboard everywhere else. The link
 * is the game's plain address, and works for anyone who signs in.
 */
import { scoreLine } from "../../data/format";
import { eventHref } from "../../data/gameHref";
import type { ScoreEvent } from "../../data/models";

export function canShare(): boolean {
  return typeof navigator.share === "function" && matchMedia("(pointer: coarse)").matches;
}

/** True once the link is copied: the button says so. */
export async function shareGame(event: ScoreEvent): Promise<boolean> {
  const url = new URL(eventHref(event), location.origin).href;
  // Closing the sheet rejects: nothing to say about it.
  try {
    if (canShare()) await navigator.share({ title: scoreLine(event, false), url });
    else {
      await navigator.clipboard.writeText(url);
      return true;
    }
  } catch {
    return false;
  }
  return false;
}
