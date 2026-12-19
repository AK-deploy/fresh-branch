// Turning a strip into a PNG with headless Chrome. This module only builds the command and reads the picture's size; it
// never runs anything. The caller runs the command.
import { pathToFileURL } from "node:url";

export const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

/** How long the render of one picture may take before Chrome is stopped. */
export const PNG_TIMEOUT_MS = 60_000;

function attributeOf(tag: string, name: string): string | undefined {
  const match = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`, "i").exec(tag);
  return match ? (match[1] ?? match[2]) : undefined;
}

/** A plain length (`1280` or `1280px`) in pixels, rounded up to a whole number; null for anything else, such as `100%`. */
function pixelsOf(value: string | undefined): number | null {
  // Trim first so only one run of spaces (between number and unit) is left for the pattern to match.
  const match = value === undefined ? null : /^(\d+(?:\.\d+)?)\s*(?:px)?$/i.exec(value.trim());
  const pixels = match ? Math.ceil(Number(match[1])) : 0;
  return pixels > 0 ? pixels : null;
}

/**
 * The size of the picture an SVG draws: the `width` and `height` of its root `<svg>` element, else the third and fourth
 * numbers of its `viewBox`, in whole pixels. Null when the root element gives neither.
 */
export function svgSize(svg: string): { width: number; height: number } | null {
  const root = /<svg\b[^>]*>/i.exec(svg)?.[0];
  if (root === undefined) return null;
  const width = pixelsOf(attributeOf(root, "width"));
  const height = pixelsOf(attributeOf(root, "height"));
  if (width !== null && height !== null) return { width, height };
  const box = (attributeOf(root, "viewBox") ?? "").trim().split(/[\s,]+/);
  if (box.length !== 4) return null;
  const viewWidth = pixelsOf(box[2]);
  const viewHeight = pixelsOf(box[3]);
  return viewWidth !== null && viewHeight !== null ? { width: viewWidth, height: viewHeight } : null;
}

/**
 * The argv that renders the SVG at `svgPath` to a PNG at `pngPath` in a window of `width` by `height` pixels.
 * The first item is the program. Nothing here touches the disk or starts a process.
 */
export function pngCommand(svgPath: string, pngPath: string, width: number, height: number): string[] {
  for (const [name, value] of [["width", width], ["height", height]] as const) {
    if (!Number.isInteger(value) || value <= 0) throw new Error(`The ${name} must be a whole number of pixels above zero, not ${value}.`);
  }
  return [
    CHROME_PATH,
    "--headless=new",
    "--hide-scrollbars",
    `--screenshot=${pngPath}`,
    `--window-size=${width},${height}`,
    pathToFileURL(svgPath).href,
  ];
}
