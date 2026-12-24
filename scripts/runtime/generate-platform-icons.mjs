import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { Resvg } from "@resvg/resvg-js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const source = path.join(root, "assets/branding/logo.svg");
const output = path.join(root, "build/branding");
const svg = await readFile(source, "utf8");
if (!svg.includes("#534AB7") || !svg.includes("#EF9F27")) {
  throw new Error("The official logo SVG is missing its approved brand colors.");
}
await mkdir(output, { recursive: true });
const png = new Resvg(svg, {
  fitTo: { mode: "width", value: 1024 },
  background: "rgba(0,0,0,0)"
}).render().asPng();
await writeFile(path.join(output, "icon-1024.png"), png);
for (const size of [16, 32, 64, 128, 256, 512]) {
  const rendered = new Resvg(svg, {
    fitTo: { mode: "width", value: size },
    background: "rgba(0,0,0,0)"
  }).render().asPng();
  await writeFile(path.join(output, `icon-${size}.png`), rendered);
}
console.log("Generated platform icon PNGs from the official logo.svg.");
