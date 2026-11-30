import React from 'react';
import katex from 'katex';

interface MathTextProps {
  text: string;
  className?: string;
  displayMode?: boolean;
  pureLatex?: boolean;
}

export function escapeHtml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function renderKatexHtml(tex: string, displayMode: boolean): string {
  const cleaned = tex.trim();
  if (!cleaned) return '';
  try {
    return katex.renderToString(cleaned, {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return `<span class="font-code-formula text-error">${escapeHtml(cleaned)}</span>`;
  }
}

export type MathSegment =
  | { kind: 'text'; value: string }
  | { kind: 'display'; value: string }
  | { kind: 'inline'; value: string };

const ESCAPED_DOLLAR_PLACEHOLDER = '\uE000';

/**
 * Splits mixed Arabic/French/English text into plain text, display math
 * (`$$...$$`, `\[...\]`), and inline math (`$...$`, `\(...\)`) segments
 * while keeping escaped `\$` as a literal dollar sign.
 */
export function parseMathSegments(rawText: string): MathSegment[] {
  if (!rawText) return [];
  const protectedText = rawText.replace(/\\\$/g, ESCAPED_DOLLAR_PLACEHOLDER);

  // Match $$...$$, \[...\], \(...\), or single-line $...$ (ignoring empty $$ or unmatched $)
  const tokenRegex =
    /(\$\$[\s\S]+?\$\$|\\\[[\s\S]+?\\\]|\\\([\s\S]+?\\\)|\$(?!\s)[^$\n]*?(?<!\s)\$|\$[^$\s\n]\$)/g;

  const segments: MathSegment[] = [];
  let lastIndex = 0;

  for (const match of protectedText.matchAll(tokenRegex)) {
    const matchIndex = match.index ?? 0;
    const token = match[0];

    if (matchIndex > lastIndex) {
      segments.push({
        kind: 'text',
        value: protectedText.slice(lastIndex, matchIndex).replaceAll(ESCAPED_DOLLAR_PLACEHOLDER, '$'),
      });
    }

    if (
      (token.startsWith('$$') && token.endsWith('$$') && token.length > 4) ||
      (token.startsWith('\\[') && token.endsWith('\\]') && token.length > 4)
    ) {
      segments.push({
        kind: 'display',
        value: token.slice(2, -2).replaceAll(ESCAPED_DOLLAR_PLACEHOLDER, '\\$'),
      });
    } else if (token.startsWith('\\(') && token.endsWith('\\)') && token.length > 4) {
      segments.push({
        kind: 'inline',
        value: token.slice(2, -2).replaceAll(ESCAPED_DOLLAR_PLACEHOLDER, '\\$'),
      });
    } else if (token.startsWith('$') && token.endsWith('$') && token.length > 2) {
      segments.push({
        kind: 'inline',
        value: token.slice(1, -1).replaceAll(ESCAPED_DOLLAR_PLACEHOLDER, '\\$'),
      });
    } else {
      segments.push({
        kind: 'text',
        value: token.replaceAll(ESCAPED_DOLLAR_PLACEHOLDER, '$'),
      });
    }

    lastIndex = matchIndex + token.length;
  }

  if (lastIndex < protectedText.length) {
    segments.push({
      kind: 'text',
      value: protectedText.slice(lastIndex).replaceAll(ESCAPED_DOLLAR_PLACEHOLDER, '$'),
    });
  }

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
