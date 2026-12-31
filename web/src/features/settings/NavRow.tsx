/**
 * A row that goes somewhere: its glyph, its name, what's there now ("2
 * followed") and a chevron. Settings, Sports, Following and a competition's
 * page all use it, so their icons, names and chevrons share columns.
 *
 *     <NavRow to="/following" icon="star" title="Following" value="6 competitions" />
 */
import { Link } from "react-router";
import { Icon, type IconName } from "../../design/components";
import styles from "./Settings.module.css";

export interface NavRowProps {
  readonly to: string;
  readonly icon?: IconName;
  readonly title: string;
  readonly value?: string | null;
  readonly className?: string;
}

export function NavRow({ to, icon, title, value, className }: NavRowProps) {
  return (
    <Link className={[styles.navRow, className].filter(Boolean).join(" ")} to={to}>
      {icon ? (
        <span className={styles.leagueIcon}>
          <Icon name={icon} size={12} />
        </span>
      ) : null}
      <span className={styles.leagueName}>{title}</span>
      {value ? <span className={styles.summary}>{value}</span> : null}
      <Icon name="chevronRight" size={9} className={styles.chevron} />
    </Link>
  );
}
