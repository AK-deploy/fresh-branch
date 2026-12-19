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

/**
 * Files that change what the checks or the install do, wherever they are: ESLint reads `eslint-suppressions.json` from
 * its working folder, and pnpm runs `.pnpmfile.cjs` and reads `.npmrc` and `pnpm-workspace.yaml` at install.
 */
const TOOLING_NAMES: ReadonlySet<string> = new Set(["eslint-suppressions.json", ".pnpmfile.cjs", ".npmrc", "pnpm-workspace.yaml"]);

/** Folders at the root whose every file is check tooling: the project's tools, and the patches pnpm applies at install. */
const TOOLING_FOLDERS: readonly string[] = ["tools", "patches"];

/**
 * Whether the path is the check tooling the Examiner runs from the port's own tree: anything under `tools/` or
 * `patches/`, the eslint, vitest and vitest workspace configs, `eslint-suppressions.json`, `.pnpmfile.cjs`, `.npmrc`,
 * `pnpm-workspace.yaml` and any `tsconfig*.json`. A `package.json` counts only when its scripts changed, which
 * `scriptsChanged` decides.
 */
export function isCheckTooling(path: string): boolean {
  const clean = normalizePath(path);
  const name = posix.basename(clean);
  if (TOOLING_FOLDERS.some((folder) => clean === folder || clean.startsWith(`${folder}/`))) return true;
  if (TOOLING_NAMES.has(name)) return true;
  return /^(?:eslint\.config|vitest\.config|vitest\.workspace)\.[\w.]+$/.test(name) || /^tsconfig.*\.json$/.test(name);
}

/** Whether the `scripts` of a `package.json` differ between the two texts. Text that is not JSON counts as changed. */
export function scriptsChanged(before: string | null, after: string | null): boolean {
  const scripts = (text: string | null): string | null => {
    if (text === null) return JSON.stringify(null);
    try {
      const parsed = JSON.parse(text) as { scripts?: unknown };
      return JSON.stringify(parsed?.scripts ?? null);
    } catch {
      return null;
    }
  };
  const [was, now] = [scripts(before), scripts(after)];
  return was === null || now === null || was !== now;
}

/**
 * The check tooling a port may not change: the tooling files it changed (`packageScripts` holds the `package.json`
 * files whose scripts changed), except those the upstream pull request changed too. In the order given.
 */
export function toolingForbidden(files: readonly string[], packageScripts: readonly string[], upstreamFiles: readonly string[]): string[] {
  const upstream = new Set(upstreamFiles.map(normalizePath));
  const scripts = new Set(packageScripts.map(normalizePath));
  return files.filter((file) => {
    const path = normalizePath(file);
    if (upstream.has(path)) return false;
    return isCheckTooling(path) || scripts.has(path);
  });
}

/** The sentence that blocks a port which changed check tooling. */
export function toolingSentence(files: readonly string[]): string {
  return `The port changed check tooling: ${files.join(", ")}.`;
}
