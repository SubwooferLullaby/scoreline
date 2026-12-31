/**
 * The tree, whole: round names over their columns, a card for each matchup
 * (its status or time over two teams), and a line from each to the one its
 * winner plays in. Pointing at a team lights its way through the rounds,
 * and nothing else moves. Columns share the width up to 240pt each; when
 * they can't have 128pt (a phone) the tree scrolls sideways by whole
 * columns, two at a time, opening on the round being played, and the lines
 * run on into the gutter and fade wherever there's more.
 *
 * Every matchup is its own focusable element, in reading order (round by
 * round, top to bottom), labeled in words; one with a game opens it. The
 * geometry is worked out once per bracket, never on a hover: a hover
 * re-renders the cards the team is on and one line.
 */
import { memo, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { Link } from "react-router";
import { Icon, LiveDot, TeamLogo } from "../../design/components";
import { useWidth } from "../../design/useWidth";
import {
  BRACKET,
  bracketLayout,
  cellWidth,
  focusColumn,
  hasTeam,
  isRinged,
  maxTreeWidth,
  readingOrder,
  spokenBracket,
  spokenMatch,
  treeWidth,
  type Bracket,
  type BracketLayout,
  type BracketMatch,
  type BracketSide,
  type BracketTeam,
} from "../../data/brackets";
import styles from "./Brackets.module.css";

/** A scrolled tree shows whole columns only, sharing the width between the gutters. */
function wholeColumns(width: number): number {
  return Math.max(1, Math.floor((width + BRACKET.gap) / (BRACKET.minCell + BRACKET.gap)));
}

/** Which ends have more past them: those edges fade. Written straight to the element, so a scroll never re-renders the tree. */
function markEnds(el: HTMLElement) {
  el.dataset.before = String(el.scrollLeft > 1);
  el.dataset.after = String(el.scrollLeft < el.scrollWidth - el.clientWidth - 1);
}

const px = (n: number) => `calc(${n} * var(--pt))`;

export function BracketView({ bracket, ring }: { bracket: Bracket; ring: ReadonlySet<string> }) {
  const frame = useRef<HTMLDivElement>(null);
  const width = useWidth(frame);
  const layout = useMemo(() => bracketLayout(bracket), [bracket]);
  const order = useMemo(() => readingOrder(layout), [layout]);
  // The team pointed at.
  const [lit, setLit] = useState<string | null>(null);
  const rounds = bracket.rounds.length;
  const fitted = cellWidth(width, rounds);
  const scrolls = fitted < BRACKET.minCell;
  const whole = wholeColumns(width);
  const cell = scrolls ? Math.min(cellWidth(width, whole), BRACKET.maxCell) : fitted;
  const codes = useMemo(() => usesCodes(bracket, cell), [bracket, cell]);
  const anyRinged = useMemo(() => Object.values(bracket.matches).some((m) => isRinged(m, ring)), [bracket, ring]);
  const scroller = useRef<HTMLDivElement>(null);

  // A scrolled tree opens on the round being played: once per bracket, and again if more or fewer columns come to fit.
  const opened = useRef<{ bracket: Bracket; whole: number } | null>(null);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!scrolls || !el || (opened.current?.bracket === bracket && opened.current.whole === whole)) return;
    opened.current = { bracket, whole };
    // That round in the middle of the columns in view, starting on a column's edge, instantly: arriving never animates a scroll.
    const first = Math.max(0, Math.min(focusColumn(bracket, layout) - Math.floor(whole / 2), rounds - whole));
    // Points to pixels (1pt is a 13th of the root size).
    const point = parseFloat(getComputedStyle(document.documentElement).fontSize) / 13 || 1;
    el.scrollLeft = first * (cell + BRACKET.gap) * point;
  }, [scrolls, bracket, layout, cell, whole, rounds]);
  // After that, and whenever its width changes.
  useLayoutEffect(() => {
    if (scrolls && scroller.current) markEnds(scroller.current);
  }, [scrolls, bracket, cell, width]);

  const tree = (
    <div className={styles.tree} style={{ width: px(treeWidth(cell, rounds)), height: px(BRACKET.header + layout.height) }}>
      {bracket.rounds.map((name, i) => (
        <span key={i} className={styles.roundName} style={{ width: px(cell), transform: `translateX(${px(i * (cell + BRACKET.gap))})` }} aria-hidden="true">
          {name}
        </span>
      ))}
      {layout.labels.map(({ name, top }) => (
        <span key={name} className={styles.half} style={{ transform: `translateY(${px(BRACKET.header + top)})` }} aria-hidden="true">
          {name}
        </span>
      ))}
      <Connectors bracket={bracket} layout={layout} cell={cell} />
      {lit ? <TeamPath team={lit} bracket={bracket} layout={layout} cell={cell} /> : null}
      {order.map((id) => {
        const match = bracket.matches[id];
        const slot = layout.slots[id];
        if (!match || !slot) return null;
        return (
          <BracketCell
            key={id}
            match={match}
            round={bracket.rounds[slot.column] ?? ""}
            ringed={isRinged(match, ring)}
            lit={lit != null && hasTeam(match, lit) ? lit : null}
            codes={codes}
            final={id === bracket.finalID}
            width={cell}
            x={slot.column * (cell + BRACKET.gap)}
            y={BRACKET.header + slot.center - BRACKET.cellHeight / 2}
            onLight={setLit}
          />
        );
      })}
    </div>
  );

  return (
    <div className={styles.bracket} style={{ maxWidth: px(maxTreeWidth(rounds)) }} role="group" aria-label={spokenBracket(bracket)}>
      <div ref={frame} className={styles.frame}>
        {scrolls ? (
          <div ref={scroller} className={styles.scroller} onScroll={(e) => markEnds(e.currentTarget)}>
            {tree}
          </div>
        ) : (
          tree
        )}
      </div>
      {anyRinged ? (
        <p className={styles.legend}>
          <span className={styles.ringSwatch} />
          This matchup
        </p>
      ) : null}
      {bracket.extra.length > 0 ? (
        <>
          {bracket.extraTitle ? <h3 className={styles.extraHeading}>{bracket.extraTitle}</h3> : null}
          <div className={styles.extras} style={{ maxWidth: px(treeWidth(cell, 3)) }}>
            {bracket.extra.map(({ title, match }) => (
              <div key={match.id} className={styles.extra}>
                <span className={styles.extraTitle}>{title}</span>
                <BracketCell match={match} round={title} ringed={isRinged(match, ring)} lit={lit != null && hasTeam(match, lit) ? lit : null} codes={codes} width={cell} onLight={setLit} />
              </div>
            ))}
          </div>
        </>
      ) : null}
    </div>
  );
}

interface Line {
  readonly d: string;
  readonly from: BracketMatch;
  readonly to: BracketMatch;
}

/** A line from each matchup to the one its winner plays in, its corners rounded. */
function linesOf(bracket: Bracket, layout: BracketLayout, cell: number): Line[] {
  const x = (column: number) => column * (cell + BRACKET.gap);
  const lines: Line[] = [];
  for (const [id, slot] of Object.entries(layout.slots)) {
    const to = bracket.matches[id];
    for (const feeder of to?.feeders ?? []) {
      const start = layout.slots[feeder];
      const from = bracket.matches[feeder];
      if (!to || !start || !from) continue;
      const through = from.winner && from[from.winner];
      if (to.loose && !(through && hasTeam(to, through.id))) continue;
      const [sx, sy] = [x(start.column) + cell, BRACKET.header + start.center];
      const [ex, ey] = [x(slot.column), BRACKET.header + slot.center];
      const mid = sx + BRACKET.gap / 2;
      const down = Math.sign(ey - sy);
      const r = Math.min(6, Math.abs(ey - sy) / 2);
      lines.push({ d: down === 0 ? `M${sx} ${sy}H${ex}` : `M${sx} ${sy}H${mid - r}Q${mid} ${sy} ${mid} ${sy + down * r}V${ey - down * r}Q${mid} ${ey} ${mid + r} ${ey}H${ex}`, from, to });
    }
  }
  return lines;
}

function Lines({ bracket, layout, cell, children }: { bracket: Bracket; layout: BracketLayout; cell: number; children: ReactNode }) {
  const [w, h] = [treeWidth(cell, bracket.rounds.length), BRACKET.header + layout.height];
  return (
    <svg className={styles.lines} viewBox={`0 0 ${w} ${h}`} style={{ width: px(w), height: px(h) }} aria-hidden="true" focusable="false">
      {children}
    </svg>
  );
}

/** The lines, drawn once per bracket and width: hovering never redraws them. A decided matchup's carries its winner forward. */
const Connectors = memo(function Connectors({ bracket, layout, cell }: { bracket: Bracket; layout: BracketLayout; cell: number }) {
  return (
    <Lines bracket={bracket} layout={layout} cell={cell}>
      {linesOf(bracket, layout, cell).map((line) => (
        <path key={line.from.id} d={line.d} className={line.from.winner ? styles.path : styles.line} />
      ))}
    </Lines>
  );
});

/** The way the pointed-at team has come, over the lines. */
function TeamPath({ team, bracket, layout, cell }: { team: string; bracket: Bracket; layout: BracketLayout; cell: number }) {
  const way = linesOf(bracket, layout, cell).filter(({ from, to }) => from.winner && from[from.winner]?.id === team && hasTeam(to, team));
  return way.length === 0 ? null : (
    <Lines bracket={bracket} layout={layout} cell={cell}>
      {way.map((line) => (
        <path key={line.from.id} d={line.d} className={styles.lit} />
      ))}
    </Lines>
  );
}

/** One matchup: when it is or how it stands, then two teams (crest, seed, name, score), the loser stepping back. */
const BracketCell = memo(function BracketCell({
  match,
  round,
  ringed,
  lit,
  codes,
  final = false,
  width,
  x,
  y,
  onLight,
}: {
  match: BracketMatch;
  round: string;
  ringed: boolean;
  /** The pointed-at team, when it's on this card. */
  lit: string | null;
  /** Every team by its code ("POR"): a name on this tree wouldn't fit. */
  codes: boolean;
  /** The title: its winner has a trophy. */
  final?: boolean;
  /** Points. With `x` and `y`, placed in the tree; without, in the flow (a 3rd-place match). */
  width: number;
  x?: number;
  y?: number;
  onLight: (team: string | null) => void;
}) {
  const size: CSSProperties = { width: px(width), height: px(BRACKET.cellHeight) };
  const cell = {
    className: styles.cell,
    style: x != null && y != null ? { ...size, transform: `translate(${px(x)}, ${px(y)})` } : { ...size, position: "relative" as const },
    "data-ringed": ringed,
    "data-pending": match.pending || undefined,
    "aria-label": spokenMatch(match, round),
    onPointerLeave: () => onLight(null),
  };
  const side = (which: BracketSide) => (
    <Side team={match[which]} score={which === "top" ? match.topScore : match.bottomScore} won={match.winner === which} lost={match.winner != null && match.winner !== which} lit={lit != null && match[which]?.id === lit} codes={codes} champion={final && match.winner === which} onLight={onLight} />
  );
  const content = match.pending ? (
    <span className={styles.pending}>Draw pending</span>
  ) : (
    <>
      {match.note || match.live ? (
        <span className={styles.note} data-live={match.live || undefined} title={match.note ?? undefined}>
          {match.live ? <LiveDot /> : null}
          <span>{match.note ?? "Live"}</span>
        </span>
      ) : null}
      {side("top")}
      {side("bottom")}
    </>
  );
  return match.href ? (
    <Link to={match.href} {...cell}>
      {content}
    </Link>
  ) : (
    <div tabIndex={0} role="group" {...cell}>
      {content}
    </div>
  );
});

/** Past this many letters a name is cut on a phone's card: every team goes by its code instead, so the tree never mixes the two. */
const NARROW_NAME = 11;
const usesCodes = (bracket: Bracket, cell: number) => cell < 150 && [...Object.values(bracket.matches), ...bracket.extra.map((e) => e.match)].some((m) => [m.top, m.bottom].some((t) => t?.abbreviation != null && t.name.length > NARROW_NAME));

function Side({ team, score, won, lost, lit, codes, champion, onLight }: { team: BracketTeam | null; score: number | null; won: boolean; lost: boolean; lit: boolean; codes: boolean; champion: boolean; onLight: (team: string | null) => void }) {
  return (
    <span
      className={styles.side}
      data-won={won}
      data-lost={lost}
      data-tbd={team == null}
      data-lit={lit || undefined}
      title={team?.name}
      // A finger opens the game: only a pointer that hovers lights a team.
      onPointerEnter={(e) => (e.pointerType === "touch" ? undefined : onLight(team?.id ?? null))}
    >
      {team ? <TeamLogo url={team.logo} size={16} /> : <span className={styles.placeholder} />}
      {team?.seed != null ? <span className={styles.seed}>{team.seed}</span> : null}
      <span className={styles.team}>{team == null ? "TBD" : codes && team.abbreviation ? team.abbreviation : team.name}</span>
      {champion ? <Icon name="trophy" size={11} className={styles.trophy} /> : null}
      {score != null ? <span className={styles.score}>{score}</span> : null}
    </span>
  );
}
