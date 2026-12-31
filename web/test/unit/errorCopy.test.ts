import { afterEach, describe, expect, it, vi } from "vitest";
import { ErrorCopy } from "../../src/design/components/States";

afterEach(() => vi.unstubAllGlobals());

describe("the words for a load that failed", () => {
  it("names the source, not the connection, while the browser is online", () => {
    expect(ErrorCopy.automatic(true)).toBe("The source isn't answering. Scoreline will try again automatically.");
    for (const words of [ErrorCopy.message(true), ErrorCopy.automatic(true), ErrorCopy.inline("MLB", true)]) {
      expect(words).toContain("The source isn't answering");
      expect(words).not.toContain("internet connection");
    }
  });

  it("says the same under data whose refresh failed", () => {
    const at = Date.parse("2026-10-27T18:00:00Z");
    expect(ErrorCopy.stale(at, true)).toMatch(/^Source isn't answering · Updated \d/);
    expect(ErrorCopy.stale(at, false)).toMatch(/^Can't connect · Updated \d/);
  });

  it("asks about the connection when the browser is offline", () => {
    vi.stubGlobal("navigator", { onLine: false });
    for (const words of [ErrorCopy.message(false), ErrorCopy.automatic(false), ErrorCopy.inline("MLB")]) {
      expect(words).toContain("Check your internet connection");
      expect(words).not.toContain("source");
    }
  });
});
