// Mermaid's own map from a v12 diagram folder to its v13 package, conformance folders and fixture folders, read from
// the copy's migration skill at the start of a night. Pure parsing here; the one read is the caller's.
import { normalizePath } from "./paths.js";
import { canonicalType } from "./diagramTypes.js";
import { lines as splitLines, trimEndOf } from "./lineText.js";

/** Where the map is in the copy. */
export const FILE_MAP_PATH = ".agents/skills/migrate-pr-v13/references/file-map.md";

/** One row of the type table. */
export interface FileMapRow {
  /** The v12 folder name under `diagrams/`, which is the type shown in the report. */
  v12: string;
  /** The v13 package folder, such as `packages/diagram-gitgraph`; empty when the row names no single package. */
  pkg: string;
  /** Folder names under `packages/conformance/src/`. */
  conformance: string[];
  /** Folder names under `e2e/diagrams/`. */
  fixtures: string[];
}

const TABLE_HEADING = /^#{1,6}\s+Diagram packages, conformance folders, and fixture folders\s*$/i;

function cellsOf(line: string): string[] | null {
  const text = line.trim();
  if (!text.startsWith("|")) return null;
  return text.replace(/^\|/, "").replace(/\|$/, "").split("|").map((cell) => cell.trim());
}

function namesIn(cell: string): string[] {
  return [...cell.matchAll(/`([^`\n]+)`/g)].map((m) => (m[1] ?? "").trim()).filter((name) => name !== "");
}

function columnOf(header: readonly string[], pattern: RegExp): number {
  return header.findIndex((cell) => pattern.test(cell));
}

/**
 * The rows of the type table, in file order. A row whose first cell is not exactly one backticked name is skipped, and
 * so is a row that names neither a conformance folder nor a fixture folder. A package cell that is not exactly one
 * backticked path leaves `pkg` empty. Text with no such table gives no rows.
 */
export function parseFileMap(text: string): FileMapRow[] {
  const lines = splitLines(text);
  const start = lines.findIndex((line) => TABLE_HEADING.test(line.trim()));
  if (start < 0) return [];
  const rows: FileMapRow[] = [];
  let columns: { pkg: number; conformance: number; fixtures: number } | null = null;
  for (const line of lines.slice(start + 1)) {
    if (/^#{1,6}\s/.test(line.trim())) break;
    const cells = cellsOf(line);
    if (cells === null) continue;
    if (columns === null) {
      const conformance = columnOf(cells, /conformance/i);
      const fixtures = columnOf(cells, /fixtures/i);
      if (conformance >= 0 && fixtures >= 0) columns = { pkg: columnOf(cells, /v13 package/i), conformance, fixtures };
      continue;
    }
    if (cells.every((cell) => /^:?-{3,}:?$/.test(cell))) continue;
    const first = /^`([^`\n]+)`$/.exec(cells[0] ?? "");
    if (!first?.[1]) continue;
    const conformance = namesIn(cells[columns.conformance] ?? "");
    const fixtures = namesIn(cells[columns.fixtures] ?? "");
    if (conformance.length === 0 && fixtures.length === 0) continue;
    const packages = columns.pkg >= 0 ? namesIn(cells[columns.pkg] ?? "") : [];
    const pkg = packages.length === 1 ? trimEndOf(normalizePath(packages[0]!), "/") : "";
    rows.push({ v12: first[1].trim(), pkg, conformance, fixtures });
  }
  return rows;
}

/** The sentence a night stops with when the map cannot be read. */
export function fileMapMissing(path: string, reason: string): string {
  return `The file map ${path} ${reason}, so the night cannot run.`;
}

/** Reads the map from the copy's folder. A missing file, or one with no table row, is an error whose sentence names the file. */
export function loadFileMap(copyDir: string, readFile: (path: string) => string | null): FileMapRow[] {
  const path = `${trimEndOf(copyDir, "/")}/${FILE_MAP_PATH}`;
  const text = readFile(path);
  if (text === null || text === "") throw new Error(fileMapMissing(path, "was not found in the copy"));
  const rows = parseFileMap(text);
  if (rows.length === 0) throw new Error(fileMapMissing(path, "has no row of the diagram type table"));
  return rows;
}

/** The log sentence that says how many rows were read. */
export function fileMapRowsSentence(count: number): string {
  return `The file map was read: ${count} diagram types.`;
}

/** The row of a diagram type, matched by the v12 name and then by a conformance folder's name; null when there is none. */
export function rowOfType(rows: readonly FileMapRow[], diagramType: string): FileMapRow | null {
  const own = canonicalType(diagramType);
  if (own === "") return null;
  return rows.find((row) => canonicalType(row.v12) === own) ?? rows.find((row) => row.conformance.some((name) => canonicalType(name) === own)) ?? null;
}

/** Whether a path is under the row's package, one of its conformance folders or one of its fixture folders. */
export function isInsideRow(row: FileMapRow, path: string): boolean {
  const clean = normalizePath(path);
  const under = (folder: string): boolean => clean.startsWith(`${folder}/`);
  return (row.pkg !== "" && under(row.pkg)) || row.conformance.some((name) => under(`packages/conformance/src/${name}`)) || row.fixtures.some((name) => under(`e2e/diagrams/${name}`));
}

/** The row a path is under, or null. */
export function rowOfPath(rows: readonly FileMapRow[], path: string): FileMapRow | null {
  return rows.find((row) => isInsideRow(row, path)) ?? null;
}
