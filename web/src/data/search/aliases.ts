/**
 * The names people type that the sources don't use: a competition's
 * abbreviations and old names, and a club's nicknames. Only names that are
 * widely used and unambiguous enough to put a club first; a team's own
 * abbreviation and city come from ESPN (`TeamOption.aliases`).
 */

/** A competition's other names, by `League.id`. */
export const LEAGUE_ALIASES: Readonly<Record<string, readonly string[]>> = {
  "eng.1": ["EPL", "PL", "English Premier League", "Prem", "BPL"],
  "esp.1": ["La Liga", "Spanish League", "Primera Division"],
  "ita.1": ["Italian League", "Calcio"],
  "ger.1": ["German League", "Bundesliga 1"],
  "fra.1": ["French League", "Ligue Un"],
  "eng.2": ["EFL Championship", "English Championship"],
  "usa.1": ["Major League Soccer"],
  "eng.league_cup": ["League Cup", "EFL Cup"],
  "eng.fa": ["Emirates FA Cup"],
  "ger.dfb_pokal": ["German Cup", "Pokal"],
  "uefa.champions": ["UCL", "CL", "UEFA Champions League"],
  "uefa.europa": ["UEL", "UEFA Europa League"],
  "uefa.europa.conf": ["UECL", "Conference", "UEFA Conference League"],
  "conmebol.libertadores": ["Libertadores"],
  "fifa.world": ["World Cup", "WC"],
  nfl: ["National Football League", "Pro Football"],
  "college-football": ["CFB", "NCAAF", "NCAA Football", "FBS", "College"],
  mlb: ["Major League Baseball", "Baseball"],
  nba: ["National Basketball Association"],
  wnba: ["Women's National Basketball Association"],
  cs2: ["CS", "CSGO", "CS:GO", "Counter Strike", "HLTV"],
  ifsc: ["IFSC", "Climbing", "Bouldering", "Lead", "World Cup Climbing"],
};

/** A club's nicknames, by its display name as ESPN gives it. */
export const TEAM_ALIASES: Readonly<Record<string, readonly string[]>> = {
  "Manchester United": ["Man Utd", "Man U", "Man United", "MUFC", "United"],
  "Manchester City": ["Man City", "City", "MCFC"],
  "Tottenham Hotspur": ["Spurs", "Tottenham", "THFC"],
  "Wolverhampton Wanderers": ["Wolves"],
  "Brighton & Hove Albion": ["Brighton"],
  "Newcastle United": ["Newcastle", "Toon"],
  "West Ham United": ["West Ham", "Hammers"],
  "Nottingham Forest": ["Forest", "Nottm Forest"],
  "AFC Bournemouth": ["Bournemouth", "Cherries"],
  Arsenal: ["Gunners"],
  Chelsea: ["Blues"],
  Liverpool: ["Reds", "LFC"],
  Everton: ["Toffees"],
  Barcelona: ["Barça", "Barca", "FC Barcelona"],
  "Real Madrid": ["Madrid", "Los Blancos"],
  "Atlético Madrid": ["Atleti", "Atletico"],
  "Bayern Munich": ["Bayern", "FC Bayern", "Bayern München"],
  "Borussia Dortmund": ["Dortmund", "BVB"],
  "Bayer Leverkusen": ["Leverkusen"],
  "Paris Saint-Germain": ["PSG", "Paris"],
  Juventus: ["Juve"],
  "Internazionale": ["Inter", "Inter Milan"],
  "AC Milan": ["Milan"],
  "Olympique de Marseille": ["Marseille", "OM"],
  "Olympique Lyonnais": ["Lyon", "OL"],
  "Inter Miami CF": ["Inter Miami", "Miami"],
  "LA Galaxy": ["Galaxy"],
  "Los Angeles FC": ["LAFC"],
  "New England Patriots": ["Pats"],
  "Philadelphia 76ers": ["Sixers"],
  "Golden State Warriors": ["Dubs"],
  "Los Angeles Lakers": ["LA Lakers"],
  "Los Angeles Clippers": ["LA Clippers", "Clips"],
  "Boston Red Sox": ["Sox"],
  "New York Yankees": ["Yanks", "Bronx Bombers"],
  "Chicago Cubs": ["Cubbies"],
};
