import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const prettier = require("../web-chat/node_modules/prettier");
const appDir = path.dirname(fileURLToPath(import.meta.url));
const templatePath = path.join(appDir, "src", "index.template.html");
const outputPath = path.join(appDir, "index.html");
const template = readFileSync(templatePath, "utf8").replace(/\r\n/g, "\n");
const formattedHtml = await prettier.format(template, { parser: "html" });

writeFileSync(
  outputPath,
  formattedHtml.endsWith("\n") ? formattedHtml : `${formattedHtml}\n`
);
console.log(`Built ${path.relative(process.cwd(), outputPath)}`);
