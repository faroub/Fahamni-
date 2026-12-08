/**
 * WCAG 2.1 colour-contrast audit for the FAHAMNI design tokens.
 *
 * Two complementary passes:
 *
 *  1. Source pass — scans every `className` in `src/**\/*.tsx` and pairs the
 *     `text-*` and `bg-*` utilities that actually render together, then
 *     measures each pair against the palette declared in `src/index.css`.
 *     Variants (`hover:`, `focus:`, `file:`, …) are grouped so a hover colour
 *     is never measured against the resting background.
 *  2. Structural pass — checks the pairings that cannot be derived from class
 *     strings: outline borders, focus rings and the primary button fill.
 *
 * Thresholds:
 *  - 1.4.3 Contrast (Minimum)  -> 4.5:1 for normal text, 3:1 for large text
 *  - 1.4.11 Non-text Contrast  -> 3:1 for UI component boundaries / focus rings
 *
 * Run with `npm run audit:contrast`.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** Minimum contrast ratio for normal-sized text (WCAG 2.1 SC 1.4.3). */
export const NORMAL_TEXT_MIN = 4.5;
/** Minimum contrast ratio for large text (>=18.66px bold or >=24px). */
export const LARGE_TEXT_MIN = 3;
/** Minimum contrast ratio for UI component boundaries and focus indicators. */
export const NON_TEXT_MIN = 3;

export type ContrastKind = 'text' | 'large-text' | 'non-text';

export interface Palette {
  [token: string]: string;
}

export interface ContrastPairing {
  /** Human readable description of where the pairing is used. */
  context: string;
  foreground: string;
  background: string;
  kind: ContrastKind;
  /** Source location, when the pairing was discovered by scanning the source. */
  location?: string;
}

export interface ContrastFinding extends ContrastPairing {
  ratio: number;
  required: number;
  passes: boolean;
}

export interface ContrastAuditResult {
  ok: boolean;
  checked: number;
  findings: ContrastFinding[];
  failures: ContrastFinding[];
  errorMessage?: string;
}

/** Parses `--color-*` custom properties out of the Tailwind `@theme` block. */
export function parsePalette(css: string): Palette {
  const palette: Palette = {};
  const tokenPattern = /--color-([a-z0-9-]+)\s*:\s*(#[0-9a-fA-F]{3,8})\s*;/g;
  let match: RegExpExecArray | null;
  while ((match = tokenPattern.exec(css)) !== null) {
    palette[match[1]] = match[2];
  }
  return palette;
}

function hexToRgb(hex: string): [number, number, number] {
  let value = hex.replace('#', '');
  if (value.length === 3) {
    value = value
      .split('')
      .map((c) => c + c)
      .join('');
  }
  if (value.length === 8) value = value.slice(0, 6);
  return [
    parseInt(value.slice(0, 2), 16),
    parseInt(value.slice(2, 4), 16),
    parseInt(value.slice(4, 6), 16),
  ];
}

/** Relative luminance per the WCAG 2.1 "relative luminance" definition. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex).map((channel) => {
    const c = channel / 255;
    return c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Contrast ratio between two hex colours, rounded to 2 decimals. */
export function contrastRatio(foreground: string, background: string): number {
  const l1 = relativeLuminance(foreground);
  const l2 = relativeLuminance(background);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return Math.round(((lighter + 0.05) / (darker + 0.05)) * 100) / 100;
}

function requiredRatio(kind: ContrastKind): number {
  if (kind === 'text') return NORMAL_TEXT_MIN;
  if (kind === 'large-text') return LARGE_TEXT_MIN;
  return NON_TEXT_MIN;
}

/**
 * Pairings that cannot be recovered from class strings: the global focus
 * ring, outline borders and the primary button fill.
 */
export const STRUCTURAL_PAIRINGS: ContrastPairing[] = [
  {
    context: 'Outline border against the page background',
    foreground: 'outline',
    background: 'background',
    kind: 'non-text',
  },
  {
    context: 'Outline border against a container surface',
    foreground: 'outline',
    background: 'surface-container-low',
    kind: 'non-text',
  },
  {
    context: 'Focus ring (primary) against the page background',
    foreground: 'primary',
    background: 'background',
    kind: 'non-text',
  },
  {
    context: 'Focus ring (primary) against a container surface',
    foreground: 'primary',
    background: 'surface-container-low',
    kind: 'non-text',
  },
  {
    context: 'Focus ring (primary) against the highest container surface',
    foreground: 'primary',
    background: 'surface-container-highest',
    kind: 'non-text',
  },
  {
    context: 'Primary button fill against the page background',
    foreground: 'primary',
    background: 'background',
    kind: 'non-text',
  },
  {
    context: 'Primary button fill against a container surface',
    foreground: 'primary',
    background: 'surface-container-low',
    kind: 'non-text',
  },
  {
    context: 'Secondary button fill against the page background',
    foreground: 'secondary',
    background: 'background',
    kind: 'non-text',
  },
  {
    context: 'Error button fill against the page background',
    foreground: 'error',
    background: 'background',
    kind: 'non-text',
  },
  {
    context: 'Primary label on the primary button',
    foreground: 'on-primary',
    background: 'primary',
    kind: 'text',
  },
  {
    context: 'Primary label on the primary container',
    foreground: 'on-primary',
    background: 'primary-container',
    kind: 'text',
  },
  {
    context: 'Secondary label on the secondary container',
    foreground: 'on-secondary-container',
    background: 'secondary-container',
    kind: 'text',
  },
  {
    context: 'Tertiary label on the tertiary container',
    foreground: 'on-tertiary-container',
    background: 'tertiary-container',
    kind: 'text',
  },
  {
    context: 'Error label on the error container',
    foreground: 'on-error-container',
    background: 'error-container',
    kind: 'text',
  },
  {
    context: 'Inverse surface text on the inverse surface',
    foreground: 'inverse-on-surface',
    background: 'inverse-surface',
    kind: 'text',
  },
  {
    context: 'Primary text on the fixed primary surface',
    foreground: 'primary',
    background: 'primary-fixed',
    kind: 'text',
  },
  {
    context: 'Fixed primary label on the fixed primary surface',
    foreground: 'on-primary-fixed-variant',
    background: 'primary-fixed',
    kind: 'text',
  },
  {
    context: 'Secondary text on the secondary container',
    foreground: 'secondary',
    background: 'secondary-container',
    kind: 'text',
  },
  {
    context: 'Formula value in the primary colour on a container surface',
    foreground: 'primary',
    background: 'surface-container-low',
    kind: 'text',
  },
  {
    context: 'Formula value in the secondary colour on a container surface',
    foreground: 'secondary',
    background: 'surface-container-low',
    kind: 'text',
  },
  {
    context: 'Formula value in the tertiary colour on a container surface',
    foreground: 'tertiary',
    background: 'surface-container-low',
    kind: 'text',
  },
  {
    context: 'Body text on the page background',
    foreground: 'on-surface',
    background: 'background',
    kind: 'text',
  },
  {
    context: 'Secondary text on the page background',
    foreground: 'on-surface-variant',
    background: 'background',
    kind: 'text',
  },
  {
    context: 'Secondary text on the highest container surface',
    foreground: 'on-surface-variant',
    background: 'surface-container-highest',
    kind: 'text',
  },
];

function listSourceFiles(dir: string, out: string[] = []): string[] {
  if (!fs.existsSync(dir)) return out;
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) listSourceFiles(full, out);
    else if (/\.tsx?$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** Splits `hover:bg-primary` into its variant prefix and the utility name. */
function splitVariant(token: string): { variant: string; utility: string } {
  const idx = token.lastIndexOf(':');
  if (idx === -1) return { variant: '', utility: token };
  return { variant: token.slice(0, idx), utility: token.slice(idx + 1) };
}

/**
 * Extracts the `text-*` / `bg-*` pairings that render together from a class
 * string. Utilities are grouped by variant prefix so a resting foreground is
 * never measured against a hover background.
 */
export function extractPairingsFromClassName(
  className: string,
  palette: Palette
): ContrastPairing[] {
  const textByVariant = new Map<string, Set<string>>();
  const bgByVariant = new Map<string, Set<string>>();

  for (const rawToken of className.split(/\s+/)) {
    if (!rawToken) continue;
    const { variant, utility } = splitVariant(rawToken);
    // Opacity modifiers (`bg-primary/20`) change the rendered colour and are
    // not represented in the palette, so they are skipped.
    if (utility.includes('/')) continue;

    const bgMatch = utility.match(/^bg-([a-z0-9-]+)$/);
    if (bgMatch && palette[bgMatch[1]]) {
      if (!bgByVariant.has(variant)) bgByVariant.set(variant, new Set());
      bgByVariant.get(variant)!.add(bgMatch[1]);
    }

    const textMatch = utility.match(/^text-([a-z0-9-]+)$/);
    if (textMatch && palette[textMatch[1]]) {
      if (!textByVariant.has(variant)) textByVariant.set(variant, new Set());
      textByVariant.get(variant)!.add(textMatch[1]);
    }
  }

  const pairings: ContrastPairing[] = [];
  for (const [variant, bgTokens] of bgByVariant) {
    const textTokens = textByVariant.get(variant);
    if (!textTokens) continue;
    for (const bg of bgTokens) {
      for (const fg of textTokens) {
        pairings.push({
          context:
            variant === ''
              ? `text-${fg} on bg-${bg}`
              : `${variant}:text-${fg} on ${variant}:bg-${bg}`,
          foreground: fg,
          background: bg,
          kind: 'text',
        });
      }
    }
  }
  return pairings;
}

export function auditContrast(
  rootDir: string = ROOT_DIR
): ContrastAuditResult {
  const cssPath = path.resolve(rootDir, 'src', 'index.css');
  if (!fs.existsSync(cssPath)) {
    return {
      ok: false,
      checked: 0,
      findings: [],
      failures: [],
      errorMessage: `Palette source not found at ${cssPath}`,
    };
  }

  const palette = parsePalette(fs.readFileSync(cssPath, 'utf8'));
  const findings: ContrastFinding[] = [];
  const seen = new Set<string>();

  const measure = (
    pairing: ContrastPairing,
    location?: string
  ): void => {
    const foreground = palette[pairing.foreground];
    const background = palette[pairing.background];
    const key = `${pairing.foreground}|${pairing.background}|${pairing.kind}`;
    if (seen.has(key)) return;
    seen.add(key);

    const ratio =
      foreground && background ? contrastRatio(foreground, background) : 0;
    const required = requiredRatio(pairing.kind);
    findings.push({
      ...pairing,
      location,
      ratio,
      required,
      passes: ratio >= required,
    });
  };

  for (const pairing of STRUCTURAL_PAIRINGS) measure(pairing);

  // Source pass: every text/bg combination the UI actually renders.
  const srcDir = path.resolve(rootDir, 'src');
  for (const file of listSourceFiles(srcDir)) {
    const source = fs.readFileSync(file, 'utf8');
    const relative = path.relative(rootDir, file);
    const lines = source.split('\n');

    lines.forEach((line, index) => {
      const classNameMatches = line.matchAll(/className=\{?["'`]([^"'`]*?)["'`]\}?/g);
      for (const match of classNameMatches) {
        for (const pairing of extractPairingsFromClassName(match[1], palette)) {
          measure(pairing, `${relative}:${index + 1}`);
        }
      }
    });
  }

  const failures = findings.filter((f) => !f.passes);
  return {
    ok: failures.length === 0,
    checked: findings.length,
    findings,
    failures,
  };
}

function main(): void {
  const result = auditContrast();

  if (result.errorMessage) {
    console.error(`✖ ${result.errorMessage}`);
    process.exit(1);
  }

  if (result.failures.length > 0) {
    console.error('Failing pairings:');
    for (const failure of result.failures) {
      console.error(
        `  ✖ ${failure.context}: ${failure.ratio.toFixed(2)}:1 (needs ${failure.required.toFixed(1)}:1)` +
          (failure.location ? ` — ${failure.location}` : '')
      );
    }
    console.error('');
  }

  const worst = [...result.findings]
    .sort((a, b) => a.ratio - b.ratio)
    .slice(0, 5);
  console.log('Lowest-contrast pairings:');
  for (const finding of worst) {
    console.log(
      `  ${finding.passes ? '✔' : '✖'} ${finding.context}: ${finding.ratio.toFixed(2)}:1` +
        (finding.location ? ` — ${finding.location}` : '')
    );
  }
  console.log('');

  if (result.ok) {
    console.log(
      `✔ All ${result.checked} contrast pairings meet WCAG 2.1 AA thresholds.`
    );
    return;
  }
  console.error(
    `✖ ${result.failures.length} of ${result.checked} contrast pairings fail WCAG 2.1 AA.`
  );
  process.exit(1);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) {
  main();
}
