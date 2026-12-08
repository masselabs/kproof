/**
 * The region field: one area per line, optionally "area / dong". Lines are
 * kept as typed (blank ones dropped); the SDK's checkRegions decides what is
 * allowed and the page shows its error.
 */
export function parseRegionLines(text: string): Array<{ area: string; dong?: string }> {
  return text
    .split(/\r?\n/)
    .filter((line) => line.trim().length > 0)
    .map((line) => {
      const slash = line.indexOf('/');
      if (slash === -1) return { area: line };
      return { area: line.slice(0, slash), dong: line.slice(slash + 1) };
    });
}
