import React, { Component, ErrorInfo, ReactNode } from 'react';
import { AlertCircle, RefreshCw, RotateCcw, LayoutDashboard } from 'lucide-react';
import { UiLang } from '../types';
import { navigateToPage } from '../lib/router';

export function isChunkLoadError(error: unknown): boolean {
  if (!error) return false;
  const msg =
    error instanceof Error
      ? error.message.toLowerCase()
      : typeof error === 'string'
        ? error.toLowerCase()
        : '';

  return (
    msg.includes('failed to fetch dynamically imported module') ||
    msg.includes('loading chunk') ||
    msg.includes('chunkloaderror') ||
    msg.includes('importing a module script failed') ||
    msg.includes('failed to load module script')
  );
}

export function redactSensitiveClientText(input: string): string {
  if (!input || typeof input !== 'string') return '';
  return input
    .replace(/Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, 'Bearer [REDACTED]')
    .replace(/AIza[0-9A-Za-z\-_]{20,}/g, '[REDACTED_API_KEY]')
    .replace(/\bsk-[A-Za-z0-9\-_]{16,}/g, '[REDACTED_SECRET_KEY]')
    .replace(/(password|secret|token|apikey|api_key)\s*[=:]\s*([^\s,;]+)/gi, '$1=[REDACTED]')
    .slice(0, 600);
}

const CHUNK_RELOAD_STORAGE_KEY = 'fahamni_chunk_reload_attempt';

export interface ViewErrorBoundaryProps {
  children: ReactNode;
  uiLang?: UiLang;
  onReset?: () => void;
  onReturnToDashboard?: () => void;
  /**
   * Optional custom identifier or route name for telemetry.
   */
  viewName?: string;
}

interface ViewErrorBoundaryState {
  hasError: boolean;
  isChunkError: boolean;
  errorName: string;
}

export class ViewErrorBoundary extends Component<
  ViewErrorBoundaryProps,
  ViewErrorBoundaryState
> {
  constructor(props: ViewErrorBoundaryProps) {
    super(props);
    this.state = {
      hasError: false,
      isChunkError: false,
      errorName: '',
    };
  }

  static getDerivedStateFromError(error: Error): ViewErrorBoundaryState {
    return {
      hasError: true,
      isChunkError: isChunkLoadError(error),
      errorName: error.name || 'Error',
    };
  }

  componentDidCatch(error: Error, errorInfo: ErrorInfo): void {
    const chunkError = isChunkLoadError(error);

    // Auto-reload ONCE on dynamic module chunk load failure
    if (chunkError && typeof window !== 'undefined') {
      try {
        const hasAttemptedReload = window.sessionStorage.getItem(CHUNK_RELOAD_STORAGE_KEY);
        if (!hasAttemptedReload) {
          window.sessionStorage.setItem(CHUNK_RELOAD_STORAGE_KEY, '1');
          window.location.reload();
          return;
        }
      } catch {
        // Non-blocking storage fallback
      }
    }

    // Safe client-side telemetry
    const sanitizedMsg = redactSensitiveClientText(error.message || 'Unknown view exception');
    const logPayload = {
      event: 'frontend_view_uncaught_error',
      viewName: this.props.viewName || 'unknown_view',
      isChunkError: chunkError,
      errorName: error.name,
      message: sanitizedMsg,
      componentStack: errorInfo.componentStack ? redactSensitiveClientText(errorInfo.componentStack) : undefined,
    };

    if (typeof console !== 'undefined' && console.error) {
      console.error(JSON.stringify(logPayload));
    }
  }

  componentDidMount(): void {
    // Clear chunk reload flag upon successful render
    if (typeof window !== 'undefined' && !this.state.hasError) {
      try {
        window.sessionStorage.removeItem(CHUNK_RELOAD_STORAGE_KEY);
      } catch {
        // Non-blocking storage cleanup
      }
    }
  }

  handleRetry = (): void => {
    if (typeof window !== 'undefined') {
      try {
        window.sessionStorage.removeItem(CHUNK_RELOAD_STORAGE_KEY);
      } catch {
        // Non-blocking storage cleanup
      }
    }
    this.setState({ hasError: false, isChunkError: false, errorName: '' });
    this.props.onReset?.();
  };

  handleReload = (): void => {
    if (typeof window !== 'undefined') {
      window.location.reload();
    }
  };

  handleReturnToDashboard = (): void => {
    this.handleRetry();
    if (this.props.onReturnToDashboard) {
      this.props.onReturnToDashboard();
    } else {
      navigateToPage('dashboard');
    }
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    const lang = this.props.uiLang || 'ar';
    const isChunk = this.state.isChunkError;

    const copy = {
      ar: {
        title: isChunk ? 'تعذر تحميل ملفات هذا القسم' : 'حدث خطأ غير متوقع في هذا القسم',
        desc: isChunk
          ? 'تعذر جلب ملفات التحديث من الخادم. يرجى التحديث أو إعادة المحاولة.'
          : 'تم تسجيل هذا الخطأ بأمان. يمكنك إعادة المحاولة أو العودة إلى لوحة التحكم دون فقدان جلسة العمل.',
        retry: 'إعادة المحاولة',
        reload: 'تحديث الصفحة',
        dashboard: 'العودة إلى لوحة التحكم',
      },
      fr: {
        title: isChunk ? 'Échec du chargement du module' : 'Un problème est survenu dans ce module',
        desc: isChunk
          ? 'Impossible d’accéder aux fichiers du module depuis le serveur. Veuillez recharger la page.'
          : 'L’erreur a été enregistrée en toute sécurité. Vous pouvez réessayer ou revenir au tableau de bord.',
        retry: 'Réessayer',
        reload: 'Recharger la page',
        dashboard: 'Retour au tableau de bord',
      },
      en: {
        title: isChunk ? 'Failed to Load Module Chunk' : 'A Problem Occurred in This View',
        desc: isChunk
          ? 'Could not fetch required module files from the server. Please reload or try again.'
          : 'The error was logged safely. You can retry or return to the dashboard without losing your session.',
        retry: 'Try Again',
        reload: 'Reload Page',
        dashboard: 'Return to Dashboard',
      },
    }[lang];

    return (
      <div
        role="alert"
        aria-live="assertive"
        className="p-8 max-w-xl mx-auto my-12 bg-surface-container-lowest rounded-2xl border border-error/30 shadow-md text-center space-y-4 animate-fade-in"
      >
        <div className="w-12 h-12 rounded-full bg-error-container/20 text-error flex items-center justify-center mx-auto">
          <AlertCircle className="w-6 h-6 shrink-0" />
        </div>

        <div className="space-y-2">
          <h2 className="font-display-heading text-lg font-bold text-on-surface">
            {copy.title}
          </h2>
          <p className="text-xs text-on-surface-variant leading-relaxed">
            {copy.desc}
          </p>
        </div>

        <div className="pt-2 flex flex-wrap items-center justify-center gap-3">
          <button
            type="button"
            onClick={this.handleRetry}
            aria-label={copy.retry}
            className="px-4 py-2 rounded-xl bg-primary-container text-on-primary text-xs font-bold shadow-xs hover:bg-primary transition-colors flex items-center gap-2 cursor-pointer"
          >
            <RotateCcw className="w-4 h-4" />
            <span>{copy.retry}</span>
          </button>

          <button
            type="button"
            onClick={this.handleReload}
            aria-label={copy.reload}
            className="px-4 py-2 rounded-xl bg-surface-container-high text-on-surface text-xs font-bold hover:bg-surface-container-highest transition-colors flex items-center gap-2 cursor-pointer"
          >
            <RefreshCw className="w-4 h-4" />
            <span>{copy.reload}</span>
          </button>

          <button
            type="button"
            onClick={this.handleReturnToDashboard}
            aria-label={copy.dashboard}
            className="px-4 py-2 rounded-xl bg-surface-container text-on-surface-variant text-xs font-bold hover:text-on-surface transition-colors flex items-center gap-2 cursor-pointer"
          >
            <LayoutDashboard className="w-4 h-4" />
            <span>{copy.dashboard}</span>
          </button>
        </div>
      </div>
    );
  }
}
