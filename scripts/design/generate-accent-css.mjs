// JON-266 parte J — escreve as paletas de destaque prontas em app/globals.css (entre os marcadores
// `accent-presets:begin/end`), a partir de features/theme/accent.ts. Uso: `npm run design:accents`.
// Com `--check`, só confere (sai 1 se o arquivo estiver diferente do gerado).
import { readFileSync, writeFileSync } from "node:fs";

import { renderPresetAccentCss } from "../../features/theme/accent.ts";

const file = new URL("../../app/globals.css", import.meta.url);
const BEGIN = "/* accent-presets:begin */";
const END = "/* accent-presets:end */";
const css = readFileSync(file, "utf8");
const from = css.indexOf(BEGIN);
const to = css.indexOf(END);
if (from === -1 || to === -1 || to < from) throw new Error("Marcadores accent-presets não encontrados em app/globals.css");

const next = `${css.slice(0, from + BEGIN.length)}\n${renderPresetAccentCss()}\n${css.slice(to)}`;
if (process.argv.includes("--check")) {
  if (next !== css) {
    console.error("app/globals.css está diferente do gerado: rode `npm run design:accents`.");
    process.exit(1);
  }
  console.log("Paletas de destaque em dia.");
} else {
  writeFileSync(file, next);
  console.log("Paletas de destaque escritas em app/globals.css.");
}
