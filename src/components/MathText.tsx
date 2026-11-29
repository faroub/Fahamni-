import React from 'react';
import katex from 'katex';

interface MathTextProps {
  text: string;
  className?: string;
  displayMode?: boolean;
  pureLatex?: boolean;
}

function renderKatexHtml(tex: string, displayMode: boolean): string {
  try {
    return katex.renderToString(tex.trim(), {
      displayMode,
      throwOnError: false,
      strict: false,
    });
  } catch {
    return tex;
  }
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
        className={`inline-block align-middle ${className}`}
        dangerouslySetInnerHTML={{ __html: html }}
      />
    );
  }

  // Split by $$...$$ (display) or $...$ (inline)
  const segments = text.split(/(\$\$[\s\S]+?\$\$|\$[^$\n]+?\$)/g);

  return (
    <span className={className}>
      {segments.map((seg, idx) => {
        if (seg.startsWith('$$') && seg.endsWith('$$') && seg.length > 4) {
          const inner = seg.slice(2, -2);
          return (
            <span
              key={idx}
              dir="ltr"
              className="block my-2 overflow-x-auto text-center"
              dangerouslySetInnerHTML={{ __html: renderKatexHtml(inner, true) }}
            />
          );
        }
        if (seg.startsWith('$') && seg.endsWith('$') && seg.length > 2) {
          const inner = seg.slice(1, -1);
          return (
            <span
              key={idx}
              dir="ltr"
              className="inline-block align-middle mx-0.5 font-code-formula text-primary"
              dangerouslySetInnerHTML={{ __html: renderKatexHtml(inner, false) }}
            />
          );
        }
        return <React.Fragment key={idx}>{seg}</React.Fragment>;
      })}
    </span>
  );
};
