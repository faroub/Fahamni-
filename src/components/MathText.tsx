import React from 'react';
import katex, { type KatexOptions } from 'katex';

interface MathTextProps {
  text: string;
  className?: string;
  displayMode?: boolean;
  pureLatex?: boolean;
}

/**
 * Explicit KaTeX security and resource limits:
 * - `trust: false`: blocks `\href{javascript:...}`, `\url`, `\htmlClass`, `\htmlStyle`,
 *   `\htmlId`, `\htmlData`, and `\includegraphics` even if future library defaults change.
 * - `maxExpand: 64`: bounds TeX macro expansion loops (`\def` / `\gdef` / `\edef` bombs)
 *   while remaining well above normal BAC/BEM/university math formulas.
 * - `maxSize: 20`: caps extreme sizing commands (`\rule`, `\hspace`, etc.) to prevent layout DoS.
 * - `throwOnError: false`: renders malformed LaTeX safely without crashing React trees.
 */
export const MAX_KATEX_INPUT_LENGTH = 2_000;
export const MAX_MATH_TEXT_LENGTH = 32_000;
export const MAX_MATH_SEGMENTS = 128;

export const KATEX_SECURITY_OPTIONS: Readonly<
  Pick<KatexOptions, 'trust' | 'maxExpand' | 'maxSize' | 'throwOnError' | 'strict'>
> = Object.freeze({
  trust: false,
  maxExpand: 64,
  maxSize: 20,
  throwOnError: false,
  strict: false,
});

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderSafeFallbackHtml(value: string): string {
  const truncated =
    value.length > MAX_KATEX_INPUT_LENGTH
      ? `${value.slice(0, MAX_KATEX_INPUT_LENGTH)}…`
      : value;
  return `<span class="font-code-formula text-error">${escapeHtml(truncated)}</span>`;
}

export function renderKatexHtml(tex: string, displayMode: boolean): string {
  if (typeof tex !== 'string') return '';
  const cleaned = tex.trim();
  if (!cleaned) return '';

  // Guard against excessive CPU/memory consumption on oversized mathematical inputs
  if (cleaned.length > MAX_KATEX_INPUT_LENGTH) {
    return renderSafeFallbackHtml(cleaned);
  }

  try {
    return katex.renderToString(cleaned, {
      ...KATEX_SECURITY_OPTIONS,
      displayMode,
      // Fresh macro table per render prevents cross-expression \gdef persistence
      macros: {},
    });
  } catch {
    return renderSafeFallbackHtml(cleaned);
  }
}

export type MathSegment =
  | { kind: 'text'; value: string }
  | { kind: 'display'; value: string }
  | { kind: 'inline'; value: string };

const ESCAPED_DOLLAR_PLACEHOLDER = '\uE000';

function restorePlainText(value: string): string {
  return value.replaceAll(ESCAPED_DOLLAR_PLACEHOLDER, '$');
}

function restoreMathText(value: string): string {
  return value.replaceAll(ESCAPED_DOLLAR_PLACEHOLDER, '\\$');
}

function isWhitespaceChar(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\r' || ch === '\n';
}

/**
 * O(n) linear-time scanner that splits mixed Arabic/French/English text into
 * plain text, display math (`$$...$$`, `\[...\]`), and inline math (`$...$`,
 * `\(...\)`) segments while keeping escaped `\$` as a literal dollar sign.
 *
 * Enforces bounded input length and segment count to prevent quadratic regex
 * backtracking or excessive DOM/KaTeX render work on adversarial inputs.
 */
export function parseMathSegments(rawText: string): MathSegment[] {
  if (!rawText || typeof rawText !== 'string') return [];

  const boundedText =
    rawText.length > MAX_MATH_TEXT_LENGTH ? rawText.slice(0, MAX_MATH_TEXT_LENGTH) : rawText;
  const protectedText = boundedText.replace(/\\\$/g, ESCAPED_DOLLAR_PLACEHOLDER);

  const segments: MathSegment[] = [];
  const len = protectedText.length;
  let cursor = 0;
  let textStart = 0;
  let mathSegmentCount = 0;

  const flushText = (endIdx: number) => {
    if (endIdx > textStart) {
      const chunk = restorePlainText(protectedText.slice(textStart, endIdx));
      const prev = segments[segments.length - 1];
      if (prev && prev.kind === 'text') {
        prev.value += chunk;
      } else {
        segments.push({ kind: 'text', value: chunk });
      }
    }
  };

  while (cursor < len) {
    if (mathSegmentCount >= MAX_MATH_SEGMENTS) {
      break;
    }

    const ch = protectedText[cursor];
    const next = cursor + 1 < len ? protectedText[cursor + 1] : '';

    // 1. Display math: $$...$$
    if (ch === '$' && next === '$') {
      const closeIdx = protectedText.indexOf('$$', cursor + 2);
      if (closeIdx !== -1 && closeIdx > cursor + 2) {
        flushText(cursor);
        segments.push({
          kind: 'display',
          value: restoreMathText(protectedText.slice(cursor + 2, closeIdx)),
        });
        mathSegmentCount += 1;
        cursor = closeIdx + 2;
        textStart = cursor;
        continue;
      }
      cursor += 2;
      continue;
    }

    // 2. Display math: \[...\]
    if (ch === '\\' && next === '[') {
      const closeIdx = protectedText.indexOf('\\]', cursor + 2);
      if (closeIdx !== -1 && closeIdx > cursor + 2) {
        flushText(cursor);
        segments.push({
          kind: 'display',
          value: restoreMathText(protectedText.slice(cursor + 2, closeIdx)),
        });
        mathSegmentCount += 1;
        cursor = closeIdx + 2;
        textStart = cursor;
        continue;
      }
      cursor += 2;
      continue;
    }

    // 3. Inline math: \(...\)
    if (ch === '\\' && next === '(') {
      const closeIdx = protectedText.indexOf('\\)', cursor + 2);
      if (closeIdx !== -1 && closeIdx > cursor + 2) {
        flushText(cursor);
        segments.push({
          kind: 'inline',
          value: restoreMathText(protectedText.slice(cursor + 2, closeIdx)),
        });
        mathSegmentCount += 1;
        cursor = closeIdx + 2;
        textStart = cursor;
        continue;
      }
      cursor += 2;
      continue;
    }

    // 4. Inline math: single-line $...$ (non-empty, no leading/trailing whitespace inside delimiters)
    if (ch === '$' && next !== '' && next !== '$' && !isWhitespaceChar(next)) {
      const newlineIdx = protectedText.indexOf('\n', cursor + 1);
      const searchEnd = newlineIdx === -1 ? len : newlineIdx;
      let closeIdx = -1;
      for (let probe = cursor + 1; probe < searchEnd; probe += 1) {
        if (protectedText[probe] === '$') {
          if (probe > cursor + 1 && !isWhitespaceChar(protectedText[probe - 1])) {
            closeIdx = probe;
            break;
          }
          // Leading/trailing space invalidates this opening `$`
          break;
        }
      }

      if (closeIdx !== -1) {
        flushText(cursor);
        segments.push({
          kind: 'inline',
          value: restoreMathText(protectedText.slice(cursor + 1, closeIdx)),
        });
        mathSegmentCount += 1;
        cursor = closeIdx + 1;
        textStart = cursor;
        continue;
      }
    }

    cursor += 1;
  }

  flushText(len);
  return segments;
}

export const MathText: React.FC<MathTextProps> = ({
  text,
  className = '',
  displayMode = false,
  pureLatex = false,
}) => {
  if (!text) return null;

  if (pureLatex) {
    const html = renderKatexHtml(text, displayMode);
    return (
      <span
        dir="ltr"
        style={{ unicodeBidi: 'isolate' }}
        className={`inline-block align-middle max-w-full overflow-x-auto ${className}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }

  const segments = parseMathSegments(text);

  return (
    <span className={className}>
      {segments.map((seg, idx) => {
        if (seg.kind === 'display') {
          return (
            <span
              key={idx}
              dir="ltr"
              style={{ unicodeBidi: 'isolate' }}
              className="block my-2 overflow-x-auto text-center max-w-full"
              dangerouslySetInnerHTML={{ __html: renderKatexHtml(seg.value, true) }}
            />
          );
        }
        if (seg.kind === 'inline') {
          return (
            <span
              key={idx}
              dir="ltr"
              style={{ unicodeBidi: 'isolate' }}
              className="inline-block align-middle mx-0.5 font-code-formula text-primary max-w-full overflow-x-auto"
              dangerouslySetInnerHTML={{ __html: renderKatexHtml(seg.value, false) }}
            />
          );
        }
        return <React.Fragment key={idx}>{seg.value}</React.Fragment>;
      })}
    </span>
  );
};
