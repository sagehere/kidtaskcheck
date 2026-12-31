import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import ts from "typescript";

const srcPath = resolve("src/lib/domain.ts");
const outPath = resolve("src/lib/domain.js");
const checkOnly = process.argv.includes("--check");

const source = readFileSync(srcPath, "utf8");
const transpiled = ts.transpileModule(source, {
  compilerOptions: {
    target: ts.ScriptTarget.ES2022,
    module: ts.ModuleKind.ESNext,
    removeComments: false,
    newLine: ts.NewLineKind.LineFeed
  },
  fileName: "domain.ts"
});

const header = "// Auto-generated from src/lib/domain.ts via `npm run sync:domain`. Do not edit manually.\n";
const expected = header + transpiled.outputText.replace(/\r\n/g, "\n");

if (checkOnly) {
  const actual = readFileSync(outPath, "utf8").replace(/\r\n/g, "\n");
  if (actual !== expected) {
    console.error("src/lib/domain.js is out of sync with src/lib/domain.ts. Run `npm run sync:domain`.");
    process.exit(1);
  }
  console.log("domain.ts and domain.js are in sync.");
  process.exit(0);
}

writeFileSync(outPath, expected, "utf8");
console.log(`Synced ${srcPath} -> ${outPath}`);
