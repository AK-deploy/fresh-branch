// Render-comparison fixtures: which end-to-end fixture hashes moved outside the diagram type.
// Product design: section 5 "What counts as evidence", the "Other fixtures" row.
import { normalizePath } from "./paths.js";

export interface FixtureHash {
  path: string;
  before: string;
  after: string;
}

/**
 * Paths whose hash changed and that sit outside `e2e/diagrams/<diagramType>/`.
 * Unchanged hashes never count. Each path is listed once, in the order first seen.
 */
export function fixtureChangesOutside(diffHashes: readonly FixtureHash[], diagramType: string): string[] {
  const ownFolder = `e2e/diagrams/${diagramType}/`;
  const seen = new Set<string>();
  const outside: string[] = [];
  for (const { path, before, after } of diffHashes) {
    if (before === after) continue;
    const normalized = normalizePath(path);
    const inside = diagramType !== "" && !/[\\/]/.test(diagramType) && normalized.startsWith(ownFolder);
    if (inside || seen.has(path)) continue;
    seen.add(path);
    outside.push(path);
  }
  return outside;
}
