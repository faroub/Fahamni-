import React from 'react';
import { UiLang } from '../types';

interface SkipToContentProps {
  uiLang: UiLang;
  targetId?: string;
}

/**
 * "Skip to main content" link (WCAG 2.4.1 Bypass Blocks).
 *
 * It is the first focusable element of the application shell, so keyboard and
 * screen-reader users can jump straight past the sidebar and the top bar to
 * the current view. The link is visually hidden until it receives focus (see
 * `.skip-link` in `src/index.css`).
 */
export const SkipToContent: React.FC<SkipToContentProps> = ({ uiLang, targetId = 'main-content' }) => (
  <a href={`#${targetId}`} className="skip-link">
    {uiLang === 'ar'
      ? 'تخطَّ إلى المحتوى الرئيسي'
      : uiLang === 'fr'
        ? 'Aller au contenu principal'
        : 'Skip to main content'}
  </a>
);
