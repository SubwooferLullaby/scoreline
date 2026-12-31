/**
 * TeamLogo: a team's crest at a size in Mac points (16 in rows, 14 in a
 * collapsed preview, 28/34 in tiles and the hero). In dark mode it prefers
 * ESPN's light-on-dark variant and falls back to the regular one if that's
 * missing. A placeholder disc holds the space, so nothing shifts; only a
 * crest arriving from the network fades in, and a crest replacing one that
 * already drew waits for its image, then swaps without a blink. Decorative: the team's name is
 * always beside it.
 */
import { useCallback, useState } from "react";
import { darkLogo } from "../../data/models";
import { sizedLogo } from "../../data/images";
import { useColorScheme } from "../../state/theme";
import styles from "./TeamLogo.module.css";

/** URLs that failed once (a missing dark variant): never asked for again this session. */
const missing = new Set<string>();

/** Crests drawn for one background: bo3.gg's (white marks, black marks) and the few of ESPN's that are dark on dark too. They get a hairline edge. */
const needsEdge = (url: string | null) => url != null && (!url.includes("espncdn.com") || /\/(nfl\/500\/car|mlb\/500\/(nym|mia))\.png/.test(url));

export interface TeamLogoProps {
  readonly url: string | null;
  /** Mac points. */
  readonly size?: number;
  readonly className?: string;
}

export function TeamLogo({ url, size = 16, className }: TeamLogoProps) {
  const scheme = useColorScheme();
  const dark = scheme === "dark" ? sizedLogo(darkLogo(url), size) : null;
  const light = sizedLogo(url, size);
  const [, bump] = useState(0);
  const src = dark && !missing.has(dark) ? dark : light && !missing.has(light) ? light : null;
  const [loaded, setLoaded] = useState<{ src: string | null; instant: boolean }>({ src: null, instant: false });

  // A cached image is complete before React sees it: show it at once, no fade.
  const measure = useCallback(
    (img: HTMLImageElement | null) => {
      if (src && img?.complete && img.naturalWidth > 0) setLoaded((l) => (l.src === src ? l : { src, instant: true }));
    },
    [src],
  );

  const dimension = `calc(${size} * var(--pt))`;
  const isLoaded = src != null && loaded.src === src;
  // A crest that drew stays while its replacement (a sharper or dark variant, the page's own logo after the link's) loads, then swaps at once.
  const held = !isLoaded && src != null && loaded.src != null ? loaded.src : null;
  return (
    <span
      className={[styles.frame, className].filter(Boolean).join(" ")}
      style={{ width: dimension, height: dimension }}
      data-loaded={isLoaded}
      data-instant={isLoaded && loaded.instant}
      data-held={held != null}
      data-edge={needsEdge(url) || undefined}
      aria-hidden="true"
    >
      {held ? <img key={`held:${held}`} className={styles.held} src={held} alt="" draggable={false} /> : null}
      {src ? (
        <img
          key={src}
          ref={measure}
          className={styles.img}
          src={src}
          alt=""
          width={size * 2}
          height={size * 2}
          loading="lazy"
          decoding="async"
          draggable={false}
          onLoad={() => setLoaded((l) => (l.src === src ? l : { src, instant: l.src != null }))}
          onError={() => {
            missing.add(src);
            bump((n) => n + 1);
          }}
        />
      ) : null}
    </span>
  );
}
