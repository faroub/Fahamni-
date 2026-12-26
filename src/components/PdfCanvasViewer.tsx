import React, { useEffect, useRef, useState } from 'react';
import * as pdfjsLib from 'pdfjs-dist';
import pdfWorkerUrl from 'pdfjs-dist/build/pdf.worker.min.mjs?url';
import {
  AlertCircle,
  ChevronLeft,
  ChevronRight,
  Loader2,
  Maximize2,
  Minus,
  Plus,
} from 'lucide-react';
import { t as translate } from '../lib/i18n';
import { UiLang } from '../types';

pdfjsLib.GlobalWorkerOptions.workerSrc = pdfWorkerUrl;

interface PdfCanvasViewerProps {
  uiLang: UiLang;
  pdfData: Uint8Array;
  title: string;
  onRetry?: () => void;
}

export const PdfCanvasViewer: React.FC<PdfCanvasViewerProps> = ({
  uiLang,
  pdfData,
  title,
  onRetry,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const pageRefs = useRef<Array<HTMLDivElement | null>>([]);
  const [pdfDoc, setPdfDoc] = useState<pdfjsLib.PDFDocumentProxy | null>(null);
  const [numPages, setNumPages] = useState(0);
  const [currentPage, setCurrentPage] = useState(1);
  const [scalePercent, setScalePercent] = useState(100);
  const [containerWidth, setContainerWidth] = useState(720);
  const [loadingDoc, setLoadingDoc] = useState(true);
  const [renderError, setRenderError] = useState<string | null>(null);

  // Measure available width so PDF pages fit cleanly without horizontal overflow
  useEffect(() => {
    const el = containerRef.current;
    if (!el) return;

    const updateWidth = () => {
      const next = Math.max(280, Math.floor(el.clientWidth - 32));
      setContainerWidth(next);
    };
    updateWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver(updateWidth);
      observer.observe(el);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', updateWidth);
    return () => window.removeEventListener('resize', updateWidth);
  }, []);

  // Load PDF document from in-memory bytes (copy buffer so worker transfer never detaches caller state)
  useEffect(() => {
    let cancelled = false;
    setLoadingDoc(true);
    setRenderError(null);
    setCurrentPage(1);

    const loadingTask = pdfjsLib.getDocument({
      data: pdfData.slice(),
      useSystemFonts: true,
    });

    loadingTask.promise
      .then((doc) => {
        if (cancelled) {
          void loadingTask.destroy().catch(() => {});
          return;
        }
        setPdfDoc(doc);
        setNumPages(doc.numPages);
        setLoadingDoc(false);
      })
      .catch((err) => {
        if (cancelled) return;
        setPdfDoc(null);
        setNumPages(0);
        setRenderError(
          err instanceof Error ? err.message : 'Unable to render this PDF document.'
        );
        setLoadingDoc(false);
      });

    return () => {
      cancelled = true;
      void loadingTask.destroy().catch(() => {});
    };
  }, [pdfData]);

  // Release page caches when PDF document is replaced or unmounted
  useEffect(() => {
    return () => {
      if (pdfDoc) {
        void pdfDoc.cleanup().catch(() => {});
      }
    };
  }, [pdfDoc]);

  const scrollToPage = (pageNum: number) => {
    const clamped = Math.max(1, Math.min(numPages || 1, pageNum));
    setCurrentPage(clamped);
    const target = pageRefs.current[clamped - 1];
    if (target) {
      target.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  if (loadingDoc) {
    return (
      <div className="h-[640px] flex flex-col items-center justify-center gap-2.5 text-on-surface-variant text-xs">
        <Loader2 className="w-6 h-6 animate-spin text-primary" />
        <span>{translate(uiLang, 'pdfViewer.loading')}</span>
      </div>
    );
  }

  if (renderError || !pdfDoc || numPages === 0) {
    return (
      <div className="h-[420px] flex flex-col items-center justify-center gap-3 p-6 text-center">
        <AlertCircle className="w-8 h-8 text-error" />
        <p className="text-sm font-bold text-on-surface">
          {translate(uiLang, 'pdfViewer.renderError')}
        </p>
        <p className="text-xs text-on-surface-variant max-w-md">
          {renderError || translate(uiLang, 'pdfViewer.emptyError')}
        </p>
        {onRetry && (
          <button
            type="button"
            onClick={onRetry}
            className="px-4 py-2 rounded-xl bg-primary text-on-primary text-xs font-bold cursor-pointer"
          >
            {translate(uiLang, 'pdfViewer.retry')}
          </button>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col w-full" aria-label={title}>
      {/* Compact PDF Reader Toolbar */}
      <div
        dir="ltr"
        className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 bg-surface-container-low border-b border-outline-variant/25 text-xs"
      >
        <div className="flex items-center gap-1.5">
          <button
            type="button"
            disabled={currentPage <= 1}
            onClick={() => scrollToPage(currentPage - 1)}
            title={translate(uiLang, 'pdfViewer.previousPage')}
            className="p-1.5 rounded-lg bg-surface-container-lowest text-on-surface hover:bg-surface-container disabled:opacity-40 cursor-pointer"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
          </button>
          <span className="font-code-formula text-[11px] font-semibold text-on-surface px-1.5">
            {translate(uiLang, 'pdfViewer.pageCount', { current: currentPage, total: numPages })}
          </span>
          <button
            type="button"
            disabled={currentPage >= numPages}
            onClick={() => scrollToPage(currentPage + 1)}
            title={translate(uiLang, 'pdfViewer.nextPage')}
            className="p-1.5 rounded-lg bg-surface-container-lowest text-on-surface hover:bg-surface-container disabled:opacity-40 cursor-pointer"
          >
            <ChevronRight className="w-3.5 h-3.5" />
          </button>
        </div>

        <div className="flex items-center gap-1 bg-surface-container-lowest rounded-lg p-0.5 border border-outline-variant/20">
          <button
            type="button"
            onClick={() => setScalePercent((z) => Math.max(60, z - 15))}
            title={translate(uiLang, 'pdfViewer.zoomOut')}
            className="p-1 text-on-surface-variant hover:text-on-surface rounded cursor-pointer"
          >
            <Minus className="w-3.5 h-3.5" />
          </button>
          <span className="font-code-formula text-[11px] font-semibold text-on-surface px-1.5 min-w-[44px] text-center">
            {scalePercent}%
          </span>
          <button
            type="button"
            onClick={() => setScalePercent((z) => Math.min(200, z + 15))}
            title={translate(uiLang, 'pdfViewer.zoomIn')}
            className="p-1 text-on-surface-variant hover:text-on-surface rounded cursor-pointer"
          >
            <Plus className="w-3.5 h-3.5" />
          </button>
          <button
            type="button"
            onClick={() => setScalePercent(100)}
            title={translate(uiLang, 'pdfViewer.fitWidth')}
            className="p-1 text-on-surface-variant hover:text-on-surface rounded cursor-pointer"
          >
            <Maximize2 className="w-3 h-3" />
          </button>
        </div>
      </div>

      {/* Scrollable PDF Pages Canvas Area */}
      <div
        ref={containerRef}
        dir="ltr"
        className="w-full h-[65vh] min-h-[460px] lg:h-[760px] overflow-auto bg-[#e6eaf0] p-4 flex flex-col items-center gap-4"
      >
        {Array.from({ length: numPages }, (_, idx) => {
          const pageNum = idx + 1;
          return (
            <div
              key={pageNum}
              ref={(node) => {
                pageRefs.current[idx] = node;
              }}
              className="flex flex-col items-center gap-1.5"
            >
              <PdfPageCanvas
                pdfDoc={pdfDoc}
                pageNumber={pageNum}
                containerWidth={containerWidth}
                scalePercent={scalePercent}
              />
              <span className="text-[10px] font-code-formula text-on-surface-variant/80">
                {pageNum} / {numPages}
              </span>
            </div>
          );
        })}
      </div>
    </div>
  );
};

interface PdfPageCanvasProps {
  pdfDoc: pdfjsLib.PDFDocumentProxy;
  pageNumber: number;
  containerWidth: number;
  scalePercent: number;
}

const PdfPageCanvas: React.FC<PdfPageCanvasProps> = ({
  pdfDoc,
  pageNumber,
  containerWidth,
  scalePercent,
}) => {
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [rendering, setRendering] = useState(true);

  useEffect(() => {
    let cancelled = false;
    let renderTask: pdfjsLib.RenderTask | null = null;

    const renderPage = async () => {
      setRendering(true);
      try {
        const page = await pdfDoc.getPage(pageNumber);
        if (cancelled) return;

        const baseViewport = page.getViewport({ scale: 1 });
        const fitScale = Math.min(1.6, containerWidth / baseViewport.width);
        const cssScale = Math.max(0.4, fitScale * (scalePercent / 100));
        const dpr = Math.min(2, window.devicePixelRatio || 1);

        const cssViewport = page.getViewport({ scale: cssScale });
        const pixelViewport = page.getViewport({ scale: cssScale * dpr });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;

        const ctx = canvas.getContext('2d');
        if (!ctx) return;

        canvas.width = Math.floor(pixelViewport.width);
        canvas.height = Math.floor(pixelViewport.height);
        canvas.style.width = `${Math.floor(cssViewport.width)}px`;
        canvas.style.height = `${Math.floor(cssViewport.height)}px`;

        renderTask = page.render({
          canvasContext: ctx,
          viewport: pixelViewport,
          canvas,
        });
        await renderTask.promise;
        if (!cancelled) setRendering(false);
      } catch (err) {
        if (
          !cancelled &&
          !(err instanceof Error && err.name === 'RenderingCancelledException')
        ) {
          setRendering(false);
        }
      }
    };

    void renderPage();

    return () => {
      cancelled = true;
      if (renderTask) {
        try {
          renderTask.cancel();
        } catch {
          // Ignore cancel errors on already-finished tasks
        }
      }
    };
  }, [pdfDoc, pageNumber, containerWidth, scalePercent]);

  return (
    <div className="relative bg-white rounded-lg shadow-[0_2px_12px_rgba(2,25,67,0.12)] overflow-hidden">
      <canvas ref={canvasRef} className="block" />
      {rendering && (
        <div className="absolute inset-0 bg-white/60 flex items-center justify-center">
          <Loader2 className="w-5 h-5 animate-spin text-primary" />
        </div>
      )}
    </div>
  );
};
