/** MLB's own names for its pitch codes (Statcast's), preferred over ESPN's shorthand ("Four-seam FB", "Curve") (GameDetail.Pitch.official). */
export const PITCH_OFFICIAL: Readonly<Record<string, string>> = {
  FF: "Four-Seam Fastball", FA: "Fastball", FT: "Two-Seam Fastball", SI: "Sinker", FC: "Cutter",
  SL: "Slider", ST: "Sweeper", SV: "Slurve", CU: "Curveball", KC: "Knuckle Curve", CS: "Slow Curve",
  CH: "Changeup", FS: "Splitter", FO: "Forkball", SC: "Screwball", KN: "Knuckleball",
  EP: "Eephus", PO: "Pitchout", IN: "Intentional Ball", UN: "Unknown",
};

/** The same, shortened for a tight row (GameDetail.Pitch.names). */
export const PITCH_NAMES: Readonly<Record<string, string>> = {
  FF: "Four-Seam", FA: "Fastball", FT: "Two-Seam", SI: "Sinker", FC: "Cutter", SL: "Slider",
  ST: "Sweeper", SV: "Slurve", CU: "Curveball", KC: "Knuckle Curve", CS: "Slow Curve",
  CH: "Changeup", FS: "Splitter", FO: "Forkball", SC: "Screwball", KN: "Knuckleball",
  EP: "Eephus", PO: "Pitchout", IN: "Intentional Ball", UN: "Unknown",
};
