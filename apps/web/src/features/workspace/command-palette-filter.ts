export type PaletteFilterableCommand = {
  group: string;
  id: string;
  keywords?: readonly string[];
  label: string;
  shortcut?: string;
};

function scoreCommandMatch(
  command: PaletteFilterableCommand,
  needle: string,
  tokens: readonly string[],
): number {
  const label = command.label.toLowerCase();
  if (label === needle) {
    return 0;
  }
  if (label.startsWith(needle)) {
    return 1;
  }
  if (label.includes(needle)) {
    return 2;
  }
  const haystack = [
    label,
    command.group.toLowerCase(),
    ...(command.keywords ?? []).map((keyword) => keyword.toLowerCase()),
  ].join(" ");
  if (tokens.every((token) => haystack.includes(token))) {
    return 3;
  }
  return -1;
}

/**
 * Filters and ranks workspace palette commands against a search query.
 * Empty queries keep original group ordering intact; non-empty queries put
 * exact and prefix label matches ahead of broader group/keyword matches.
 */
export function filterPaletteCommands<T extends PaletteFilterableCommand>(
  commands: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLowerCase();
  if (!needle) {
    return [...commands];
  }
  const tokens = needle.split(/\s+/).filter(Boolean);
  const scored: Array<{ command: T; index: number; rank: number }> = [];
  for (const [index, command] of commands.entries()) {
    const rank = scoreCommandMatch(command, needle, tokens);
    if (rank >= 0) {
      scored.push({ command, index, rank });
    }
  }
  scored.sort(
    (left, right) => left.rank - right.rank || left.index - right.index,
  );
  return scored.map((entry) => entry.command);
}
