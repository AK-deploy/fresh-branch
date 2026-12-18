// Path checks for the Proof's diff and the Gate's diff.
// Product design: section 5 "What counts as evidence" and the Gate row of the roles table.
import { posix } from "node:path";

const VISUAL_HASHING_FILES: ReadonlySet<string> = new Set([
  "packages/dev/src/cli/visual-hashes.ts",
  "packages/dev/src/cli/visual-scope.ts",
]);

/** A repository path with a leading "./" and any "." or ".." segments resolved; backslashes become slashes. */
export function normalizePath(path: string): string {
  const normalized = posix.normalize(path.replaceAll("\\", "/"));
  return normalized.replace(/^\/+/, "");
}

function escapesRoot(path: string): boolean {
  return path === ".." || path.startsWith("../");
}

function validDiagramType(diagramType: string): boolean {
  return diagramType !== "" && diagramType !== "." && diagramType !== ".." && !/[\\/]/.test(diagramType);
}

/** Whether the path is a spec file at any depth. */
function isSpecFile(path: string): boolean {
  return /(?:^|\/)[^/]+\.spec\.ts$/.test(path);
}

/** Whether the path is inside the directory, never the directory itself. */
function isInside(path: string, directory: string): boolean {
  return path.startsWith(`${directory}/`);
}

/**
 * Whether every changed path is one the Proof may touch: a spec file, the diagram type's
 * conformance sources, or its nightly-check end-to-end folder. An empty list is fine.
 */
export function proofPathsOk(files: readonly string[], diagramType: string): boolean {
  if (!validDiagramType(diagramType)) return false;
  const conformance = `packages/conformance/src/${diagramType}`;
  const nightly = `e2e/diagrams/${diagramType}/nightly-check`;
  return files.every((file) => {
    const path = normalizePath(file);
    if (path === "" || path === "." || escapesRoot(path)) return false;
    return isSpecFile(path) || isInside(path, conformance) || isInside(path, nightly);
  });
}

function isNightlyCheck(path: string): boolean {
  const parts = path.split("/");
  return parts.length > 4 && parts[0] === "e2e" && parts[1] === "diagrams" && parts[2] !== "" && parts[3] === "nightly-check";
}

function isForbidden(path: string): boolean {
  if (escapesRoot(path) || path === "." || path === "") return true;
  if (path === ".github" || path.startsWith(".github/")) return true;
  if (path === "e2e" || path.startsWith("e2e/")) return !isNightlyCheck(path);
  if (posix.basename(path) === "sonar-project.properties") return true;
  return VISUAL_HASHING_FILES.has(path);
}

/**
 * The changed paths the Gate must never let through: anything under `.github/` or `e2e/`
 * (except an `e2e/diagrams/<type>/nightly-check/` folder), the Sonar settings file, and
 * Mermaid's visual hashing code. Returned in the order given, as the caller wrote them.
 */
export function gateForbidden(files: readonly string[]): string[] {
  return files.filter((file) => isForbidden(normalizePath(file)));
}
