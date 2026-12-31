/**
 * Welcome (/welcome): the first thing a new account sees, and Settings' Set
 * Up Again. Four short steps set the app up (sports and their competitions,
 * teams, alerts and look), each answered on a stage the game pages' own
 * players act out (stage.ts): a sport picked sends its player out of the
 * tunnel with its ball, a team followed sends one out in its colors under
 * its crest, alerts and scoring banners play over them as they will in a
 * game, and the last step is everyone celebrating.
 *
 * The panel and the stage answer each other: a sport's row under the pointer
 * shows its player (faintly, until it's picked), a team's turns the crowd
 * its color, a followed team's picks its player out; the stands fill step by
 * step and wear what's picked, and the boards name the competitions.
 *
 * Every choice writes the setting at once (the same actions Settings uses),
 * so leaving at any point keeps what's chosen; Skip leaves with the defaults
 * plus whatever was picked. It ends at `?next=` (the page the visitor was
 * going to; `/` by default).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { useNavigate, useSearchParams } from "react-router";
import { safeNext } from "../../../shared/routes";
import { useDocumentTitle } from "../../app/useDocumentTitle";
import { Button, Icon, SegmentedControl, SPORT_ICON, TeamLogo, Toggle } from "../../design/components";
import { CATALOG } from "../../data/leagues";
import type { FollowedTeam, League, Sport } from "../../data/models";
import { SPORTS, SPORT_NAME } from "../../data/models";
import type { TeamOption } from "../../data/providers/teams";
import { track } from "../../state/analytics";
import { homeScreenFirst, requestNotificationPermission, useNotificationPermission } from "../../state/notifications";
import { usePush } from "../../state/push";
import { settings, useSettings, type CelebrationLevel, type Theme } from "../../state/settings";
import { loadTeams, useSportsDirectory } from "../../state/sportsDirectory";
import { useColorScheme } from "../../state/theme";
import { SLAB, Stage, teamKit, type Prop, type StageCamera, type StageMember } from "./stage";
import styles from "./Welcome.module.css";

const STEPS = ["hello", "sports", "teams", "alerts", "done"] as const;
type Step = (typeof STEPS)[number];

/** Where each step's camera looks. */
const CAMERAS: Record<Step, StageCamera> = {
  hello: { x: 0.3, y: 0.1, zoom: 1.55 },
  sports: { x: 0.6, y: 0, zoom: 1.02 },
  teams: { x: 0, y: -1.1, zoom: 1.5 },
  alerts: { x: 0, y: -1.1, zoom: 1.35 },
  done: { x: 0.4, y: -0.3, zoom: 0.92 },
};

/** The step's camera; the team steps pull back as the line of teams grows (six at most). */
const cameraFor = (step: Step, teams: number): StageCamera =>
  step === "teams" || step === "alerts" ? { ...CAMERAS[step], zoom: CAMERAS[step].zoom - 0.09 * Math.max(Math.min(teams, 6) - 1, 0) } : CAMERAS[step];

/** Each sport's player: its spot on the turf and its kit before any team is picked. */
const SPORT_CAST: Record<Sport, { spot: { x: number; y: number }; color: string }> = {
  soccer: { spot: { x: -3.9, y: 0.5 }, color: "0a84ff" },
  football: { spot: { x: -2.0, y: -1.5 }, color: "ff9f0a" },
  baseball: { spot: { x: 0.2, y: 1.4 }, color: "ff375f" },
  basketball: { spot: { x: 1.6, y: -1.6 }, color: "bf5af2" },
  esports: { spot: { x: 3.4, y: 0.9 }, color: "32ade6" },
  climbing: { spot: { x: 5.0, y: -1.0 }, color: "34c759" },
};

/** A sport switched on with nothing in it: its main competition. */
const MAIN: Record<Sport, string> = { soccer: "eng.1", football: "nfl", baseball: "mlb", basketball: "nba", esports: "cs2", climbing: "ifsc" };

const YOU: StageMember = { id: "you", kit: teamKit("8e8e93", "636366"), spot: { x: 0, y: 0 }, prop: "juggle", label: null };

/** The sport a followed team plays, from its ID (data/teams.ts `espnTeamID`). */
function sportOf(id: string): Sport | null {
  if (id.startsWith("cs-")) return "esports";
  if (id.startsWith("country-")) return "climbing";
  const kind = /^espn-([a-z]+)-/.exec(id)?.[1];
  if (kind === "wnba") return "basketball";
  if (kind === "ncaaf") return "football";
  return (SPORTS as readonly string[]).includes(kind ?? "") ? (kind as Sport) : null;
}

/** A color for a team ESPN gives none for: steady per team. */
function fallbackColor(id: string): string {
  const palette = ["0a84ff", "ff9f0a", "ff375f", "bf5af2", "32ade6", "34c759", "ff453a", "5e5ce6"];
  let h = 0;
  for (const c of id) h = (h * 31 + c.charCodeAt(0)) | 0;
  return palette[Math.abs(h) % palette.length]!;
}

/** The leagues a step lists teams for: each sport's leagues and circuits, or its tournaments when it has nothing else. */
function teamLeagues(enabled: readonly string[]): League[] {
  const on = CATALOG.filter((l) => enabled.includes(l.id) && l.sport !== "climbing");
  return on.filter((l) => l.kind === "league" || l.kind === "circuit" || !on.some((o) => o.sport === l.sport && o.kind === "league"));
}

export function WelcomePage() {
  useDocumentTitle("Welcome");
  const [params] = useSearchParams();
  const next = safeNext(params.get("next")) ?? "/";
  const navigate = useNavigate();
  const [index, setIndex] = useState(0);
  const step = STEPS[index]!;
  const [instant, setInstant] = useState(false);
  const enabled = useSettings((s) => s.enabledLeagues);
  const followed = useSettings((s) => s.followed);
  const celebration = useSettings((s) => s.celebrationLevel);
  const directory = useSportsDirectory();
  const heading = useRef<HTMLHeadingElement>(null);
  const panel = useRef<HTMLElement>(null);
  const reached = useRef(0);
  // What the pointer's on in the panel: a sport's row, a team's button.
  const [peek, setPeek] = useState<Peek | null>(null);

  // Each step's heading takes focus, so a screen reader starts there.
  useEffect(() => {
    reached.current = Math.max(reached.current, index);
    heading.current?.focus({ preventScroll: true });
  }, [index]);

  const go = (to: number, viaKeyboard: boolean) => {
    setInstant(viaKeyboard);
    setPeek(null);
    setIndex(Math.max(0, Math.min(STEPS.length - 1, to)));
  };

  const leave = (skipped: boolean) => {
    track("welcome", { step: STEPS[reached.current]!, skipped, sports: sportsOn(enabled).length, teams: followed.length });
    navigate(next, { replace: true });
  };

  // ⏎ moves on from anywhere that isn't a control of its own.
  const onKeyDown = (event: ReactKeyboardEvent) => {
    if (event.key !== "Enter" || event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    const target = event.target as HTMLElement;
    if (target.closest("button, input, a, [role='switch'], [role='radio']")) return;
    event.preventDefault();
    if (step === "done") leave(false);
    else go(index + 1, true);
  };

  const colors = useMemo(() => {
    const map = new Map<string, TeamOption>();
    for (const list of Object.values(directory.teams)) for (const t of list) if (!map.has(t.id)) map.set(t.id, t);
    return map;
  }, [directory.teams]);

  const camera = useMemo(() => cameraFor(step, followed.length), [step, followed.length]);
  const cast = useMemo(() => castFor(step, enabled, followed, colors, celebration, peek), [step, enabled, followed, colors, celebration, peek]);
  const crowd = useMemo(() => crowdFor(step, enabled, followed, colors), [step, enabled, followed, colors]);
  const boards = useMemo(() => CATALOG.filter((l) => enabled.includes(l.id)).map((l) => l.shortName.toUpperCase()), [enabled]);
  const picked = peek?.kind === "sport" ? `sport-${peek.sport}` : peek?.kind === "team" && peek.followed ? `team-${peek.id}` : null;
  const tint = peek?.kind === "team" && !peek.followed ? `#${peek.color}` : null;

  return (
    <div className={styles.welcome} data-step={step} onKeyDown={onKeyDown}>
      <StageView
        cast={cast}
        camera={camera}
        followed={followed}
        colors={colors}
        celebrate={step === "done" && celebration === "full"}
        panel={panel}
        fill={FILL[step]}
        crowd={crowd}
        boards={boards}
        highlight={picked}
        tint={tint}
        celebration={step === "alerts" ? celebration : null}
      />
      {step === "alerts" ? <AlertPreview team={followed[0] ?? null} color={followed[0] ? (colors.get(followed[0].id)?.color ?? fallbackColor(followed[0].id)) : null} /> : null}
      {step === "hello" ? <p className={styles.hint} aria-hidden="true">The pitch is live: point at a player, click one, or click the grass.</p> : null}
      <header className={styles.top}>
        <span className={styles.brand}>
          <img src="/icon-64.png" alt="" width={20} height={20} />
          Scoreline
        </span>
        {step !== "done" ? (
          <button type="button" className={styles.skip} onClick={() => leave(true)}>
            Skip
          </button>
        ) : null}
      </header>
      <section ref={panel} className={styles.panel} aria-labelledby="welcome-title">
        <div key={step} className={styles.page} data-instant={instant || undefined}>
          <Copy step={step} index={index} heading={heading} />
          <div className={styles.body}>
            {step === "sports" ? <SportsStep enabled={enabled} onPeek={setPeek} /> : null}
            {step === "teams" ? <TeamsStep enabled={enabled} followed={followed} onPeek={setPeek} /> : null}
            {step === "alerts" ? <AlertsStep /> : null}
            {step === "done" ? <Summary enabled={enabled} followed={followed} /> : null}
          </div>
        </div>
        <footer className={styles.footer}>
          {index > 0 && step !== "done" ? (
            <Button className={styles.back} onClick={(e) => go(index - 1, e.detail === 0)}>
              Back
            </Button>
          ) : (
            <span />
          )}
          {step === "done" ? (
            <Button tone="accent" className={styles.primary} onClick={() => leave(false)}>
              Open Scoreline
            </Button>
          ) : (
            <Button tone="accent" className={styles.primary} onClick={(e) => go(index + 1, e.detail === 0)}>
              {step === "hello" ? "Get Started" : step === "teams" && followed.length === 0 ? "Not Now" : "Continue"}
            </Button>
          )}
        </footer>
      </section>
    </div>
  );
}

const sportsOn = (enabled: readonly string[]): Sport[] => SPORTS.filter((sport) => CATALOG.some((l) => l.sport === sport && enabled.includes(l.id)));

/** What the pointer's on in the panel. */
type Peek = { readonly kind: "sport"; readonly sport: Sport } | { readonly kind: "team"; readonly id: string; readonly color: string; readonly followed: boolean };

/** How full the stands are at each step. */
const FILL: Record<Step, number> = { hello: 0.3, sports: 0.5, teams: 0.72, alerts: 0.86, done: 1 };

/** The colors the crowd wears: the followed teams' once there are any, the picked sports' before. */
function crowdFor(step: Step, enabled: readonly string[], followed: readonly FollowedTeam[], options: ReadonlyMap<string, TeamOption>): { colors: string[]; share: number } {
  if (step === "hello") return { colors: [], share: 0 };
  if (followed.length > 0 && step !== "sports") return { colors: followed.slice(-6).map((t) => `#${options.get(t.id)?.color ?? fallbackColor(t.id)}`), share: 0.62 };
  return { colors: sportsOn(enabled).map((sport) => `#${SPORT_CAST[sport].color}`), share: 0.34 };
}

/** Who's on the stage at each step. */
function castFor(step: Step, enabled: readonly string[], followed: readonly FollowedTeam[], options: ReadonlyMap<string, TeamOption>, celebration: CelebrationLevel, peek: Peek | null): StageMember[] {
  const sports = sportsOn(enabled).map(
    (sport): StageMember => ({ id: `sport-${sport}`, kit: teamKit(SPORT_CAST[sport].color, null), spot: SPORT_CAST[sport].spot, prop: sport as Prop, label: SPORT_NAME[sport] }),
  );
  // The newest six teams, in a line across the front.
  const shown = followed.slice(-6);
  const teams = shown.map((team, i): StageMember => {
    const option = options.get(team.id);
    const color = option?.color ?? fallbackColor(team.id);
    return {
      id: `team-${team.id}`,
      kit: teamKit(color, option?.alternate ?? null),
      spot: { x: (i - (shown.length - 1) / 2) * 1.55, y: -1.3 + (i % 2) * 0.35 },
      prop: (sportOf(team.id) ?? "soccer") as Prop,
      label: null,
      name: team.name,
      crest: team.logo,
    };
  });
  switch (step) {
    case "hello":
      return [YOU];
    case "sports": {
      // A sport's row under the pointer, not picked yet: its player, faintly, where it'll stand.
      const sport = peek?.kind === "sport" && !sports.some((m) => m.id === `sport-${peek.sport}`) ? peek.sport : null;
      const ghost: StageMember[] = sport ? [{ id: `ghost-${sport}`, kit: teamKit(SPORT_CAST[sport].color, null), spot: SPORT_CAST[sport].spot, prop: sport as Prop, label: SPORT_NAME[sport], ghost: true }] : [];
      return [...(sports.length > 0 ? sports : [{ ...YOU, label: "Pick a sport" }]), ...ghost];
    }
    case "teams":
    case "alerts":
      return teams.length > 0 ? teams : [{ ...YOU, spot: { x: 0, y: -1.3 } }];
    case "done": {
      const cheer = celebration !== "off";
      // The sports at the back, the teams in front, everyone celebrating.
      const back = sports.map((m) => ({ ...m, label: null, name: m.label, spot: { x: m.spot.x * 0.85, y: Math.max(m.spot.y, 0.4) + 0.9 }, cheer }));
      return [...back, ...(teams.length > 0 ? teams : [{ ...YOU, spot: { x: 0, y: -1.3 } }]).map((m) => ({ ...m, cheer }))].filter((m) => Math.abs(m.spot.y) < SLAB.d);
    }
  }
}

function StageView({
  cast,
  camera,
  followed,
  colors,
  celebrate,
  panel,
  fill,
  crowd,
  boards,
  highlight,
  tint,
  celebration,
}: {
  readonly cast: readonly StageMember[];
  readonly camera: StageCamera;
  readonly followed: readonly FollowedTeam[];
  readonly colors: ReadonlyMap<string, TeamOption>;
  readonly celebrate: boolean;
  readonly panel: React.RefObject<HTMLElement | null>;
  readonly fill: number;
  readonly crowd: { readonly colors: readonly string[]; readonly share: number };
  readonly boards: readonly string[];
  readonly highlight: string | null;
  readonly tint: string | null;
  /** Celebrations, while its step is up: a change is tried out on the stage. */
  readonly celebration: CelebrationLevel | null;
}) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const stage = useRef<Stage | null>(null);
  const scheme = useColorScheme();
  const initial = useRef(true);
  // Teams followed during this visit: their players get confetti when they reach their spots.
  const fresh = useRef(new Set<string>());
  const known = useRef<Set<string> | null>(null);
  const placing = useRef(() => {});
  const alert = celebration !== null;
  const latest = useRef({ colors, cast, alert });
  latest.current = { colors, cast, alert };

  useLayoutEffect(() => {
    const el = canvas.current!;
    const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const s = new Stage(el, scheme, reduce);
    stage.current = s;
    const wide = matchMedia("(min-width: 760px)");
    // The stage frames what the panel leaves clear (Welcome.module.css): right of its column on a wide
    // window, above its sheet on a phone (a short sheet leaves more), and under the alert's preview there.
    const place = () => {
      const box = panel.current?.getBoundingClientRect();
      const w = el.clientWidth || 1;
      const h = el.clientHeight || 1;
      if (wide.matches) s.setView(box ? Math.min(box.right / w, 0.5) : 0.28, 0.08, 1, 1);
      else s.setView(0, latest.current.alert ? 0.17 : 0.07, 1, box ? Math.max(box.top / h, 0.3) : 0.42);
    };
    const observer = new ResizeObserver(() => {
      s.resize(el.clientWidth, el.clientHeight, devicePixelRatio || 1);
      place();
    });
    observer.observe(el);
    placing.current = place;
    s.resize(el.clientWidth, el.clientHeight, devicePixelRatio || 1);
    place();
    wide.addEventListener("change", place);
    const visibility = () => (document.hidden ? s.stop() : s.start());
    document.addEventListener("visibilitychange", visibility);
    s.onArrive = (id) => {
      const team = id.startsWith("team-") ? id.slice(5) : null;
      if (!team || !fresh.current.has(team)) return;
      fresh.current.delete(team);
      const option = latest.current.colors.get(team);
      const member = latest.current.cast.find((m) => m.id === id);
      s.burst(id, [member?.kit.jersey ?? "#0a84ff", option?.alternate ? `#${option.alternate}` : "#ffffff", "#ffffff"]);
    };
    // The pointer over the stage: the players and a light follow it; a click is theirs too.
    const at = (e: PointerEvent) => ({ x: e.offsetX, y: e.offsetY });
    const move = (e: PointerEvent) => s.pointerMove(at(e));
    const out = () => s.pointerMove(null);
    const down = (e: PointerEvent) => s.pointerDown(at(e));
    el.addEventListener("pointermove", move);
    el.addEventListener("pointerleave", out);
    el.addEventListener("pointerdown", down);
    s.start();
    return () => {
      s.stop();
      el.removeEventListener("pointermove", move);
      el.removeEventListener("pointerleave", out);
      el.removeEventListener("pointerdown", down);
      observer.disconnect();
      wide.removeEventListener("change", place);
      document.removeEventListener("visibilitychange", visibility);
      stage.current = null;
    };
    // The stage is made once; the effects below feed it.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // The panel's own size (its ref isn't set yet when the stage is made): a taller sheet leaves the stage less.
  useEffect(() => {
    if (!panel.current) return;
    const observer = new ResizeObserver(() => placing.current());
    observer.observe(panel.current);
    return () => observer.disconnect();
  }, [panel]);

  useEffect(() => placing.current(), [alert]);

  useEffect(() => stage.current?.setScheme(scheme), [scheme]);
  useEffect(() => stage.current?.setFill(fill), [fill]);
  useEffect(() => stage.current?.setFanColors(crowd.colors, crowd.share), [crowd]);
  useEffect(() => stage.current?.setBoards(boards), [boards]);
  useEffect(() => stage.current?.setHighlight(highlight), [highlight]);
  useEffect(() => stage.current?.setTint(tint), [tint]);

  // Celebrations, changed on its step: the stage shows what Full and Subtle mean.
  const tried = useRef<CelebrationLevel | null>(null);
  useEffect(() => {
    if (celebration && tried.current && tried.current !== celebration && celebration !== "off") stage.current?.cheer(celebration === "full");
    tried.current = celebration;
  }, [celebration]);

  useEffect(() => {
    const ids = new Set(followed.map((t) => t.id));
    if (known.current) for (const id of ids) if (!known.current.has(id)) fresh.current.add(id);
    known.current = ids;
  }, [followed]);

  useEffect(() => {
    stage.current?.setCast(cast);
  }, [cast]);

  useEffect(() => {
    stage.current?.setCamera(camera, initial.current);
    initial.current = false;
  }, [camera]);

  // The last step: confetti over everyone, a beat after they start celebrating.
  useEffect(() => {
    if (!celebrate) return;
    // Once the camera has pulled back (confetti is drawn where it starts on screen).
    const timer = setTimeout(() => {
      for (const m of latest.current.cast) stage.current?.burst(m.id, [m.kit.jersey, m.kit.accent ?? "#ffffff", "#ffffff"]);
    }, 1400);
    return () => clearTimeout(timer);
  }, [celebrate]);

  return <canvas ref={canvas} className={styles.stage} aria-hidden="true" />;
}

/** The steps that ask something: the ones counted. */
const ASKED = STEPS.length - 2;

const COPY: Record<Step, { title: string; text: string }> = {
  hello: { title: "Welcome to Scoreline", text: "Live scores, told play by play. Tell it what you follow and it sets itself up around you. It takes a minute." },
  sports: { title: "What do you watch?", text: "Pick your sports, and the competitions in each. They're the sections of your scores list." },
  teams: { title: "Who do you support?", text: "Followed teams lead your list wherever they play, and can tell you when they score." },
  alerts: { title: "How should it tell you?", text: "Alerts, banners and celebrations, the way you like them. Everything here is in Settings too." },
  done: { title: "You're all set", text: "Your teams and settings follow you to every device you sign in on." },
};

function Copy({ step, index, heading }: { readonly step: Step; readonly index: number; readonly heading: React.RefObject<HTMLHeadingElement | null> }) {
  const { title, text } = COPY[step];
  return (
    <div className={styles.copy}>
      {index > 0 && step !== "done" ? (
        <p className={styles.kicker}>
          {`Step ${index} of ${ASKED}`}
          <span className={styles.progress} aria-hidden="true">
            {Array.from({ length: ASKED }, (_, i) => (
              <span key={i} data-on={i < index || undefined} />
            ))}
          </span>
        </p>
      ) : null}
      <h1 id="welcome-title" ref={heading} tabIndex={-1} className={styles.title}>
        {title}
      </h1>
      <p className={styles.text}>{text}</p>
    </div>
  );
}

// MARK: - Sports

function SportsStep({ enabled, onPeek }: { readonly enabled: readonly string[]; readonly onPeek: (peek: Peek | null) => void }) {
  return (
    <ul className={styles.sports}>
      {SPORTS.map((sport) => {
        const leagues = CATALOG.filter((l) => l.sport === sport);
        const on = leagues.some((l) => enabled.includes(l.id));
        const toggle = () => {
          if (!on) return settings.setEnabled(MAIN[sport], true);
          for (const l of leagues) if (enabled.includes(l.id)) settings.setEnabled(l.id, false);
        };
        return (
          <li key={sport} className={styles.sport} data-on={on || undefined} onPointerEnter={(e) => e.pointerType === "mouse" && onPeek({ kind: "sport", sport })} onPointerLeave={() => onPeek(null)}>
            <button type="button" className={styles.sportButton} aria-pressed={on} onClick={toggle}>
              <span className={styles.sportIcon} aria-hidden="true">
                <Icon name={SPORT_ICON[sport]} size={15} />
              </span>
              <span className={styles.sportName}>{SPORT_NAME[sport]}</span>
              <span className={styles.check} aria-hidden="true">
                {on ? <Icon name="check" size={10} /> : null}
              </span>
            </button>
            {on && leagues.length > 1 ? (
              <div className={styles.leagues} role="group" aria-label={`${SPORT_NAME[sport]} competitions`}>
                {leagues.map((l) => {
                  const picked = enabled.includes(l.id);
                  return (
                    <button key={l.id} type="button" className={styles.league} aria-pressed={picked} onClick={() => settings.setEnabled(l.id, !picked)}>
                      {l.shortName}
                    </button>
                  );
                })}
              </div>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

// MARK: - Teams

/** Past this many, a league's teams fold behind Show All (a search shows every match). */
const FOLD = 12;

function TeamsStep({ enabled, followed, onPeek }: { readonly enabled: readonly string[]; readonly followed: readonly FollowedTeam[]; readonly onPeek: (peek: Peek | null) => void }) {
  const leagues = useMemo(() => teamLeagues(enabled), [enabled]);
  const directory = useSportsDirectory();
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    for (const l of leagues) void loadTeams(l);
  }, [leagues]);
  const ids = useMemo(() => new Set(followed.map((t) => t.id)), [followed]);
  const q = query.trim().toLowerCase();
  const matches = (t: TeamOption) => !q || t.name.toLowerCase().includes(q) || (t.aliases ?? []).some((a) => a.toLowerCase().includes(q));

  if (leagues.length === 0) return <p className={styles.note}>Pick a sport first, and its teams show here.</p>;
  // Every list is in (or failed), and there's nothing to show: say which.
  const settled = leagues.every((l) => directory.teams[l.id] || directory.failed.has(l.id));
  const found = leagues.some((l) => directory.teams[l.id]?.some(matches));
  const empty = !settled || found ? null : q && leagues.some((l) => directory.teams[l.id]) ? `No teams match “${query.trim()}”.` : "The team lists didn't load. You can follow teams later, from any team's page.";
  return (
    <div className={styles.teams}>
      <label className={styles.search}>
        <Icon name="search" size={12} />
        <input type="search" placeholder="Search teams" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search teams" />
      </label>
      {empty ? (
        <p className={styles.note} role="status">
          {empty}
        </p>
      ) : null}
      {leagues.map((league) => {
        const all = directory.teams[league.id];
        if (!all) return directory.failed.has(league.id) ? null : <LeagueSkeleton key={league.id} name={league.shortName} />;
        const list = all.filter(matches);
        if (list.length === 0) return null;
        const folded = !q && !open.has(league.id) && list.length > FOLD;
        return (
          <section key={league.id} className={styles.teamGroup} aria-label={league.name}>
            <h2 className={styles.groupTitle}>{league.shortName}</h2>
            <ul className={styles.teamGrid}>
              {(folded ? list.slice(0, FOLD) : list).map((t) => {
                const on = ids.has(t.id);
                return (
                  <li key={t.id}>
                    <button
                      type="button"
                      className={styles.team}
                      aria-pressed={on}
                      onClick={() => settings.toggleFollow({ id: t.id, name: t.name, logo: t.logo })}
                      onPointerEnter={(e) => e.pointerType === "mouse" && onPeek({ kind: "team", id: t.id, color: t.color ?? fallbackColor(t.id), followed: on })}
                      onPointerLeave={() => onPeek(null)}
                    >
                      <span className={styles.teamLogo}>{t.logo ? <TeamLogo url={t.logo} size={22} /> : <span className={styles.flag}>{t.flag ?? t.name.slice(0, 1)}</span>}</span>
                      <span className={styles.teamName}>{t.name}</span>
                      {on ? <Icon name="star" size={10} className={styles.star} /> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
            {folded ? (
              <button type="button" className={styles.more} onClick={() => setOpen(new Set([...open, league.id]))}>
                {`Show All ${list.length}`}
              </button>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}

function LeagueSkeleton({ name }: { readonly name: string }) {
  return (
    <section className={styles.teamGroup} aria-busy="true">
      <h2 className={styles.groupTitle}>{name}</h2>
      <ul className={styles.teamGrid}>
        {Array.from({ length: 6 }, (_, i) => (
          <li key={i} className={styles.teamSkeleton} />
        ))}
      </ul>
    </section>
  );
}

// MARK: - Alerts and look

const CELEBRATIONS: { value: CelebrationLevel; label: string }[] = [
  { value: "full", label: "Full" },
  { value: "subtle", label: "Subtle" },
  { value: "off", label: "Off" },
];
const THEMES: { value: Theme; label: string }[] = [
  { value: "system", label: "Auto" },
  { value: "light", label: "Light" },
  { value: "dark", label: "Dark" },
];

function AlertsStep() {
  const notify = useSettings((s) => s.notifyFollowed);
  const slides = useSettings((s) => s.scoringSlides);
  const celebration = useSettings((s) => s.celebrationLevel);
  const theme = useSettings((s) => s.theme);
  const permission = useNotificationPermission();
  const setNotify = (on: boolean) => {
    settings.set("notifyFollowed", on);
    // Asked here, on the switch's click: the gesture a permission prompt needs.
    if (on) void requestNotificationPermission();
  };
  const pushed = usePush();
  const homeScreen = homeScreenFirst();
  const about =
    notify && permission === "denied"
      ? "Your browser blocks Scoreline's notifications. Allow them in its site settings."
      : homeScreen
        ? `On ${homeScreen}, add Scoreline to your Home Screen first: tap Share, then Add to Home Screen.`
        : permission === "unsupported"
          ? "This browser can't show notifications."
          : pushed && notify
            ? "A notification when a team you follow scores, even when Scoreline is closed."
            : "A notification when a team you follow scores.";
  return (
    <div className={styles.options}>
      <Option title="Score alerts" text={about}>
        <Toggle checked={notify && permission !== "unsupported"} onChange={setNotify} label="Score alerts" disabled={permission === "unsupported"} />
      </Option>
      <Option title="Scoring banners" text="A broadcast banner across the game when someone scores.">
        <Toggle checked={slides} onChange={(on) => settings.set("scoringSlides", on)} label="Scoring banners" />
      </Option>
      <Option title="Celebrations" text="How much a game page celebrates the big plays." stacked>
        <SegmentedControl label="Celebrations" value={celebration} options={CELEBRATIONS} onChange={(v) => settings.set("celebrationLevel", v)} />
      </Option>
      <Option title="Appearance" stacked>
        <SegmentedControl label="Appearance" value={theme} options={THEMES} onChange={(v) => settings.set("theme", v)} />
      </Option>
    </div>
  );
}

function Option({ title, text, stacked, children }: { readonly title: string; readonly text?: string; readonly stacked?: boolean; readonly children: React.ReactNode }) {
  return (
    <div className={styles.option} data-stacked={stacked || undefined}>
      <div className={styles.optionText}>
        <span className={styles.optionTitle}>{title}</span>
        {text ? <span className={styles.optionNote}>{text}</span> : null}
      </div>
      {children}
    </div>
  );
}

/** Alerts and banners as they'll look, over the stage: a notification, and the banner across the field. */
function AlertPreview({ team, color }: { readonly team: FollowedTeam | null; readonly color: string | null }) {
  const notify = useSettings((s) => s.notifyFollowed);
  const slides = useSettings((s) => s.scoringSlides);
  const name = team?.name ?? "Your team";
  const sport = team ? sportOf(team.id) : "soccer";
  const word = sport === "football" ? "TOUCHDOWN" : sport === "baseball" ? "HOME RUN" : sport === "basketball" ? "AND ONE" : sport === "esports" ? "ROUND WON" : "GOAL";
  return (
    <div className={styles.preview} aria-hidden="true">
      {notify ? (
        <div className={styles.notification}>
          <span className={styles.appIcon} />
          <span className={styles.notificationText}>
            <strong>{`${name} scored`}</strong>
            <span>Tap to open the game</span>
          </span>
          <span className={styles.notificationTime}>now</span>
        </div>
      ) : null}
      {slides ? (
        <div className={styles.banner} style={color ? { background: `#${color}`, color: readableOn(color) } : undefined}>
          <span className={styles.bannerWord}>{word}</span>
          <span className={styles.bannerTeam}>{name}</span>
        </div>
      ) : null}
    </div>
  );
}

/** White on a team's color, or near-black on a pale one. */
function readableOn(hex: string): string {
  const n = parseInt(hex.replace(/^#/, "").slice(0, 6), 16);
  const light = (((n >> 16) & 255) * 299 + ((n >> 8) & 255) * 587 + (n & 255) * 114) / 1000;
  return light > 170 ? "#111" : "#fff";
}

// MARK: - Done

function Summary({ enabled, followed }: { readonly enabled: readonly string[]; readonly followed: readonly FollowedTeam[] }) {
  const competitions = enabled.length;
  const names = followed.map((t) => t.name);
  const teams = names.length === 0 ? "No teams yet: star one on any team's page." : names.length <= 2 ? `Following ${names.join(" and ")}.` : `Following ${names.slice(0, 2).join(", ")} and ${names.length - 2} more.`;
  return (
    <ul className={styles.summary}>
      <li>
        <Icon name="list" size={12} />
        {`${competitions} ${competitions === 1 ? "competition" : "competitions"} in your list.`}
      </li>
      <li>
        <Icon name="star" size={12} />
        {teams}
      </li>
      <li>
        <Icon name="gear" size={12} />
        Change any of it in Settings.
      </li>
    </ul>
  );
}
