// Turning a strip into a PNG with headless Chrome. This module only builds the command; it never runs it.
import { pathToFileURL } from "node:url";

export const CHROME_PATH = "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome";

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
