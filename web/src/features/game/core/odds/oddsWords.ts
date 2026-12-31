import type { GameContext } from "../sport";

/** The chart's title and caption, said by its placeholder too so the two are one height. */
export function oddsWords(state: GameContext["event"]["state"], threeWay: boolean): { title: string; caption: string } {
  const what = threeWay ? "a line per outcome" : "a line per team";
  if (state === "final") return { title: "How the Odds Moved", caption: `Polymarket's market through the game, ${what}.` };
  return { title: "Win Probability", caption: state === "live" ? `Polymarket's live market, ${what}.` : `Polymarket's market over the last day, ${what}.` };
}
