import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const OUT_DIR = resolve("profile-3d-contrib");

const BUNDLES = [
  {
    out: "profile-cycle-dark.svg",
    inputs: [
      "profile-night-rainbow.svg",
      "profile-night-view.svg",
      "profile-night-green.svg",
    ],
  },
  {
    out: "profile-cycle-light.svg",
    inputs: [
      "profile-south-season-animate.svg",
      "profile-gitblock.svg",
      "profile-green-animate.svg",
    ],
  },
];

// Walk top-level CSS blocks by brace depth instead of regex-matching "}"
// because @keyframes has nested braces and naive regexes mangle it every time.
function scopeCss(rawCss, scopeSelector, kfPrefix) {
  const kfNames = new Set();
  const blocks = [];
  let i = 0;

  while (i < rawCss.length) {
    while (i < rawCss.length && /\s/.test(rawCss[i])) i++;
    if (i >= rawCss.length) break;

    const openIdx = rawCss.indexOf("{", i);
    if (openIdx === -1) break;

    const header = rawCss.slice(i, openIdx).trim();
    let depth = 1;
    let j = openIdx + 1;
    while (j < rawCss.length && depth > 0) {
      if (rawCss[j] === "{") depth++;
      else if (rawCss[j] === "}") depth--;
      j++;
    }

    const body = rawCss.slice(openIdx + 1, j - 1);
    blocks.push({ header, body });
    i = j;
  }

  for (const b of blocks) {
    const m = b.header.match(/^@keyframes\s+([A-Za-z0-9_-]+)$/);
    if (m) kfNames.add(m[1]);
  }

  const out = [];
  for (const { header, body } of blocks) {
    const kfMatch = header.match(/^@keyframes\s+([A-Za-z0-9_-]+)$/);
    if (kfMatch) {
      out.push(`@keyframes ${kfPrefix}${kfMatch[1]} {${body}}`);
      continue;
    }

    const scopedHeader = header
      .split(",")
      .map((sel) => `${scopeSelector} ${sel.trim()}`)
      .join(", ");

    let rewrittenBody = body;
    for (const name of kfNames) {
      const re = new RegExp(`(animation(?:-name)?\\s*:\\s*)${name}\\b`, "g");
      rewrittenBody = rewrittenBody.replace(re, `$1${kfPrefix}${name}`);
    }

    out.push(`${scopedHeader} {${rewrittenBody}}`);
  }

  return out.join("\n");
}

function collectIds(markup) {
  const ids = new Set();
  for (const m of markup.matchAll(/\bid="([^"]+)"/g)) {
    ids.add(m[1]);
  }
  return ids;
}

function rewriteIds(markup, ids, prefix) {
  if (ids.size === 0 || !markup) return markup;

  let res = markup;
  for (const id of ids) {
    const escaped = id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    res = res
      .replace(new RegExp(`\\bid="${escaped}"`, "g"), `id="${prefix}${id}"`)
      .replace(new RegExp(`url\\(#${escaped}\\)`, "g"), `url(#${prefix}${id})`)
      .replace(new RegExp(`((?:xlink:)?href="#)${escaped}"`, "g"), `$1${prefix}${id}"`);
  }
  return res;
}

function parseSvg(filePath) {
  const raw = readFileSync(filePath, "utf8");
  const openMatch = raw.match(/<svg\b[^>]*>/);
  const closeIdx = raw.lastIndexOf("</svg>");
  if (!openMatch || closeIdx === -1) {
    throw new Error(`Unexpected SVG wrapper in ${filePath}`);
  }

  const openTag = openMatch[0];
  let inner = raw.slice(openMatch.index + openTag.length, closeIdx);

  const styles = [];
  inner = inner.replace(/<style\b[^>]*>([\s\S]*?)<\/style>/g, (_, css) => {
    styles.push(css);
    return "";
  });

  const defs = [];
  inner = inner.replace(/<defs\b[^>]*>([\s\S]*?)<\/defs>/g, (_, content) => {
    defs.push(content);
    return "";
  });

  return { openTag, css: styles.join("\n"), defs: defs.join(""), body: inner.trim() };
}

// 3-layer zero-bleed cross-fade (24s loop = 6s hold + 2s dissolve per theme).
// Bottom layer stays solid at opacity 1; upper layers dissolve in over it,
// and layer 1 quietly resets to 0 while layer 2 is 100% opaque on top.
const CROSSFADE_CSS = `
.cf-l0 { opacity: 1; }
.cf-l1 { opacity: 0; animation: cf-fade-1 24s ease-in-out infinite; }
.cf-l2 { opacity: 0; animation: cf-fade-2 24s ease-in-out infinite; }
@keyframes cf-fade-1 {
  0%, 25% { opacity: 0; }
  33.33%, 68% { opacity: 1; }
  69%, 100% { opacity: 0; }
}
@keyframes cf-fade-2 {
  0%, 58.33% { opacity: 0; }
  66.67%, 91.67% { opacity: 1; }
  100% { opacity: 0; }
}
@media (prefers-reduced-motion: reduce) {
  .cf-l1, .cf-l2 { animation: none; opacity: 0; }
}
`.trim();

for (const bundle of BUNDLES) {
  const parsed = bundle.inputs.map((name) => parseSvg(resolve(OUT_DIR, name)));
  const allCss = [CROSSFADE_CSS];
  const allDefs = [];
  const allLayers = [];

  parsed.forEach((svg, idx) => {
    const scopeClass = `cf-s${idx}`;
    const prefix = `cf${idx}-`;

    // Collect IDs across <defs> + <body> together, otherwise pattern IDs defined in
    // <defs> won't get rewritten where <body> references them via url(#...).
    const ids = collectIds(svg.defs + svg.body);

    if (svg.css.trim()) {
      allCss.push(rewriteIds(scopeCss(svg.css, `.${scopeClass}`, prefix), ids, prefix));
    }

    const defsRewritten = rewriteIds(svg.defs, ids, prefix);
    const bodyRewritten = rewriteIds(svg.body, ids, prefix);

    // Keep <defs> out of the opacity-animated <g> so pattern fills don't glitch
    // across browser engines, while still carrying the scope class for CSS rules.
    if (defsRewritten.trim()) {
      allDefs.push(`<defs class="${scopeClass}">${defsRewritten}</defs>`);
    }

    allLayers.push(`<g class="${scopeClass} cf-l${idx}">${bodyRewritten}</g>`);
  });

  const combined = [
    parsed[0].openTag,
    `<style>\n${allCss.join("\n")}\n</style>`,
    ...allDefs,
    ...allLayers,
    "</svg>",
  ].join("\n");

  const outPath = resolve(OUT_DIR, bundle.out);
  writeFileSync(outPath, combined, "utf8");
  console.log(`Generated ${bundle.out} (${(combined.length / 1024).toFixed(1)} KB)`);
}
