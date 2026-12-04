import StyleDictionary from 'style-dictionary';
import { readFileSync, writeFileSync, mkdirSync, rmSync, copyFileSync } from 'fs';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { buildIOS } from './build-ios.mjs';

const __dir = dirname(fileURLToPath(import.meta.url));
const tmp = join(__dir, '.build-tmp');

// Preprocess Figma token exports before Style Dictionary sees them:
// 1. Flatten Figma color objects ({ colorSpace, hex, ... }) → hex string
// 2. Rename $root keys → 'default' (Figma uses $root for a group's own value)
// 3. Strip $extensions (Figma-only metadata, not needed in output)
// 4. Convert fontWeight strings to numbers ("SemiBold" → 600)
function clean(obj, path = []) {
  if (typeof obj !== 'object' || obj === null) return obj;

  if ('$value' in obj) {
    const v = obj.$value;
    let value = (v && typeof v === 'object' && v.hex) ? v.hex : v;
    // Fix references that point to $root (now renamed to 'default')
    if (typeof value === 'string') value = value.replace(/\.\$root}/g, '.default}');
    // Convert font weight style names to numbers.
    // Figma exports these as $type:"string" with FONT_STYLE scope (not $type:"fontWeight").
    const figmaScopes = obj.$extensions?.['com.figma.scopes'] ?? [];
    // Figma has also exported them with no scopes at all, so a token under a
    // font > weight group counts too — otherwise "Extrabold" reaches the CSS.
    const underWeight = path.includes('font') && path.includes('weight');
    const isFontWeight = obj.$type === 'fontWeight' || figmaScopes.includes('FONT_STYLE') || underWeight;
    if (isFontWeight && typeof value === 'string') {
      const weightMap = { thin: 100, hairline: 100, extralight: 200, ultralight: 200, light: 300, regular: 400, normal: 400, medium: 500, semibold: 600, demibold: 600, bold: 700, extrabold: 800, ultrabold: 800, black: 900, heavy: 900 };
      value = weightMap[value.toLowerCase()] ?? value;
    }
    return {
      $type: isFontWeight ? 'fontWeight' : obj.$type,
      $value: value,
      ...(obj.$description && { $description: obj.$description }),
    };
  }

  const out = {};
  for (const [k, v] of Object.entries(obj)) {
    if (k === '$extensions') continue;
    // Strip pixel/value annotations Figma adds to key names: "minimal (2)" → "minimal"
    let key = k.replace(/\s+\(\d+\)$/, '');
    if (key === '$root') key = 'default';
    out[key] = clean(v, [...path, key]);
  }
  return out;
}

// Add px to all numeric dimension tokens (spacing, radius, border-width, font-size, line-height).
// Excludes fontWeight tokens which are also numeric after preprocessing.
StyleDictionary.registerTransform({
  name: 'dimensions/px',
  type: 'value',
  filter: (token) => typeof token.$value === 'number' && token.$type !== 'fontWeight',
  transform: (token) => `${token.$value}px`,
});

// Write cleaned token files to a temp directory
mkdirSync(tmp, { recursive: true });
mkdirSync(join(__dir, 'dist'), { recursive: true });

for (const name of ['primitives', 'light', 'dark']) {
  const raw = JSON.parse(readFileSync(join(__dir, `foundations/tokens/${name}.tokens.json`)));
  writeFileSync(join(tmp, `${name}.json`), JSON.stringify(clean(raw)));
}

// Run Style Dictionary for each output target
async function buildTokens(source, destination, format, transforms, selector) {
  const sd = new StyleDictionary({
    log: { verbosity: 'silent' },
    source: [source],
    platforms: {
      out: {
        transforms,
        prefix: 'sn',
        buildPath: 'dist/',
        files: [{
          destination,
          format,
          ...(selector && { options: { selector } }),
        }],
      },
    },
  });
  await sd.buildAllPlatforms();
}

const cssTransforms = ['name/kebab', 'dimensions/px'];

// CSS custom properties — light and dark semantic tokens
await buildTokens(join(tmp, 'light.json'), 'tokens.light.css', 'css/variables', cssTransforms, ':root');
await buildTokens(join(tmp, 'dark.json'),  'tokens.dark.css',  'css/variables', cssTransforms, ':root');

// CSS custom properties — primitive tokens (font, spacing, radius, border-width, color scales)
await buildTokens(join(tmp, 'primitives.json'), 'tokens.primitives.css', 'css/variables', cssTransforms, ':root');

// Composite type tokens (--sn-type-*) — hand-authored CSS, copied verbatim to dist.
// Not generated from Figma JSON: font shorthands (and % line-heights) aren't exportable yet.
copyFileSync(join(__dir, 'foundations/typography/type-tokens.css'), join(__dir, 'dist/tokens.typography.css'));

// iOS: color sets + Swift constants, consumed as a Swift package (Package.swift at the repo root)
await buildIOS(tmp, __dir);

// Clean up temp files
rmSync(tmp, { recursive: true });

console.log('Supernova tokens built → dist/');

// ── JS module build (opt-in) ────────────────────────────────
// Run via: npm run build:js
// Outputs dist/tokens.js — camelCase named ES6 exports of primitive tokens.
// Intended for non-CSS consumers (e.g. a Phaser game that needs token values at runtime).
// Not included in the default build to keep the primary output CSS-focused.
export async function buildJS() {
  mkdirSync(tmp, { recursive: true });
  mkdirSync(join(__dir, 'dist'), { recursive: true });
  const raw = JSON.parse(readFileSync(join(__dir, 'foundations/tokens/primitives.tokens.json')));
  writeFileSync(join(tmp, 'primitives.json'), JSON.stringify(clean(raw)));
  await buildTokens(join(tmp, 'primitives.json'), 'tokens.js', 'javascript/es6', ['name/camel']);
  rmSync(tmp, { recursive: true });
  console.log('Supernova JS tokens built → dist/tokens.js');
}

if (process.argv[2] === '--js') {
  await buildJS();
}
