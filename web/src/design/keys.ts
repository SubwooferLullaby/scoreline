/** Shortcut hints in the keyboard's own words: ⌘K on Apple's, Ctrl+K elsewhere (the handlers take either). */
export const apple = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

export const command = (key: string) => (apple ? `⌘${key}` : `Ctrl+${key}`);
export const option = (key: string) => (apple ? `⌥${key}` : `Alt+${key}`);
