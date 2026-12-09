import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const INITIAL_JS_BUDGET_KB = 300;
export const INITIAL_CSS_BUDGET_KB = 150;
export const LARGEST_ROUTE_CHUNK_BUDGET_KB = 100;
export const VENDOR_PDF_BUDGET_KB = 600;
export const PDF_WORKER_BUDGET_KB = 1500;
export const VENDOR_KATEX_BUDGET_KB = 350;
export const VENDOR_FIREBASE_BUDGET_KB = 150;

export interface ChunkBudgetEval {
  chunkName: string;
  category: 'initial-js' | 'initial-css' | 'vendor-pdf' | 'pdf-worker' | 'vendor-katex' | 'vendor-firebase' | 'route-view';
  sizeBytes: number;
  sizeKb: number;
  maxBudgetKb: number;
  passed: boolean;
  message?: string;
}

export interface DetailedBundleBudgetResult {
  ok: boolean;
  entryChunkName: string | null;
  entryChunkSizeBytes: number;
  entryChunkSizeKb: number;
  maxBudgetKb: number;
  initialJs: ChunkBudgetEval | null;
  initialCss: ChunkBudgetEval | null;
  vendorPdf: ChunkBudgetEval | null;
  pdfWorker: ChunkBudgetEval | null;
  vendorKatex: ChunkBudgetEval | null;
  vendorFirebase: ChunkBudgetEval | null;
  largestRouteChunk: ChunkBudgetEval | null;
  evaluations: ChunkBudgetEval[];
  errorMessage?: string;
  errors: string[];
}

export function verifyBundleBudget(rootDir: string = process.cwd()): DetailedBundleBudgetResult {
  const distAssetsDir = path.resolve(rootDir, 'dist', 'assets');
  const errors: string[] = [];
  const evaluations: ChunkBudgetEval[] = [];

  if (!fs.existsSync(distAssetsDir)) {
    return {
      ok: false,
      entryChunkName: null,
      entryChunkSizeBytes: 0,
      entryChunkSizeKb: 0,
      maxBudgetKb: INITIAL_JS_BUDGET_KB,
      initialJs: null,
      initialCss: null,
      vendorPdf: null,
      pdfWorker: null,
      vendorKatex: null,
      vendorFirebase: null,
      largestRouteChunk: null,
      evaluations: [],
      errorMessage: 'dist/assets directory not found. Run npm run build first.',
      errors: ['dist/assets directory not found. Run npm run build first.'],
    };
  }

  const files = fs.readdirSync(distAssetsDir);

  let initialJs: ChunkBudgetEval | null = null;
  let initialCss: ChunkBudgetEval | null = null;
  let vendorPdf: ChunkBudgetEval | null = null;
  let pdfWorker: ChunkBudgetEval | null = null;
  let vendorKatex: ChunkBudgetEval | null = null;
  let vendorFirebase: ChunkBudgetEval | null = null;
  let largestRouteChunk: ChunkBudgetEval | null = null;

  for (const file of files) {
    const fullPath = path.join(distAssetsDir, file);
    const stat = fs.statSync(fullPath);
    if (stat.isDirectory()) continue;

    const sizeBytes = stat.size;
    const sizeKb = Math.round((sizeBytes / 1024) * 100) / 100;

    // 1. Initial JS Entry (index-*.js)
    if (file.startsWith('index-') && file.endsWith('.js') && !file.includes('vendor')) {
      const passed = sizeKb <= INITIAL_JS_BUDGET_KB;
      const evalObj: ChunkBudgetEval = {
        chunkName: file,
        category: 'initial-js',
        sizeBytes,
        sizeKb,
        maxBudgetKb: INITIAL_JS_BUDGET_KB,
        passed,
        message: passed
          ? undefined
          : `Initial JS chunk ${file} (${sizeKb} KB) exceeds maximum budget of ${INITIAL_JS_BUDGET_KB} KB.`,
      };
      initialJs = evalObj;
      evaluations.push(evalObj);
      if (!passed) errors.push(evalObj.message!);
    }

    // 2. Initial CSS Entry (index-*.css)
    if (file.startsWith('index-') && file.endsWith('.css') && !file.includes('vendor')) {
      const passed = sizeKb <= INITIAL_CSS_BUDGET_KB;
      const evalObj: ChunkBudgetEval = {
        chunkName: file,
        category: 'initial-css',
        sizeBytes,
        sizeKb,
        maxBudgetKb: INITIAL_CSS_BUDGET_KB,
        passed,
        message: passed
          ? undefined
          : `Initial CSS chunk ${file} (${sizeKb} KB) exceeds maximum budget of ${INITIAL_CSS_BUDGET_KB} KB.`,
      };
      initialCss = evalObj;
      evaluations.push(evalObj);
      if (!passed) errors.push(evalObj.message!);
    }

    // 3. Vendor PDF Chunk (vendor-pdf-*.js)
    if (file.startsWith('vendor-pdf-') && file.endsWith('.js')) {
      const passed = sizeKb <= VENDOR_PDF_BUDGET_KB;
      const evalObj: ChunkBudgetEval = {
        chunkName: file,
        category: 'vendor-pdf',
        sizeBytes,
        sizeKb,
        maxBudgetKb: VENDOR_PDF_BUDGET_KB,
        passed,
        message: passed
          ? undefined
          : `Vendor PDF chunk ${file} (${sizeKb} KB) exceeds maximum budget of ${VENDOR_PDF_BUDGET_KB} KB.`,
      };
      vendorPdf = evalObj;
      evaluations.push(evalObj);
      if (!passed) errors.push(evalObj.message!);
    }

    // 4. PDF Worker Chunk (pdf.worker.min-*.mjs)
    if (file.startsWith('pdf.worker.min-')) {
      const passed = sizeKb <= PDF_WORKER_BUDGET_KB;
      const evalObj: ChunkBudgetEval = {
        chunkName: file,
        category: 'pdf-worker',
        sizeBytes,
        sizeKb,
        maxBudgetKb: PDF_WORKER_BUDGET_KB,
        passed,
        message: passed
          ? undefined
          : `PDF worker chunk ${file} (${sizeKb} KB) exceeds maximum budget of ${PDF_WORKER_BUDGET_KB} KB.`,
      };
      pdfWorker = evalObj;
      evaluations.push(evalObj);
      if (!passed) errors.push(evalObj.message!);
    }

    // 5. Vendor KaTeX Chunk (vendor-katex-*.js)
    if (file.startsWith('vendor-katex-') && file.endsWith('.js')) {
      const passed = sizeKb <= VENDOR_KATEX_BUDGET_KB;
      const evalObj: ChunkBudgetEval = {
        chunkName: file,
        category: 'vendor-katex',
        sizeBytes,
        sizeKb,
        maxBudgetKb: VENDOR_KATEX_BUDGET_KB,
        passed,
        message: passed
          ? undefined
          : `Vendor KaTeX chunk ${file} (${sizeKb} KB) exceeds maximum budget of ${VENDOR_KATEX_BUDGET_KB} KB.`,
      };
      vendorKatex = evalObj;
      evaluations.push(evalObj);
      if (!passed) errors.push(evalObj.message!);
    }

    // 6. Vendor Firebase Chunk (vendor-firebase-*.js)
    if (file.startsWith('vendor-firebase-') && file.endsWith('.js')) {
      const passed = sizeKb <= VENDOR_FIREBASE_BUDGET_KB;
      const evalObj: ChunkBudgetEval = {
        chunkName: file,
        category: 'vendor-firebase',
        sizeBytes,
        sizeKb,
        maxBudgetKb: VENDOR_FIREBASE_BUDGET_KB,
        passed,
        message: passed
          ? undefined
          : `Vendor Firebase chunk ${file} (${sizeKb} KB) exceeds maximum budget of ${VENDOR_FIREBASE_BUDGET_KB} KB.`,
      };
      vendorFirebase = evalObj;
      evaluations.push(evalObj);
      if (!passed) errors.push(evalObj.message!);
    }

    // 7. Route View Chunks (View.js or Modal.js)
    if (
      (file.endsWith('View.js') || file.endsWith('Modal.js') || file.includes('View-') || file.includes('Modal-')) &&
      !file.startsWith('vendor') &&
      !file.startsWith('index')
    ) {
      const passed = sizeKb <= LARGEST_ROUTE_CHUNK_BUDGET_KB;
      const evalObj: ChunkBudgetEval = {
        chunkName: file,
        category: 'route-view',
        sizeBytes,
        sizeKb,
        maxBudgetKb: LARGEST_ROUTE_CHUNK_BUDGET_KB,
        passed,
        message: passed
          ? undefined
          : `Route chunk ${file} (${sizeKb} KB) exceeds maximum budget of ${LARGEST_ROUTE_CHUNK_BUDGET_KB} KB.`,
      };
      evaluations.push(evalObj);
      if (!passed) errors.push(evalObj.message!);

      if (!largestRouteChunk || sizeKb > largestRouteChunk.sizeKb) {
        largestRouteChunk = evalObj;
      }
    }
  }

  if (!initialJs) {
    errors.push('Main entry chunk index-*.js not found in dist/assets.');
  }

  const ok = errors.length === 0;

  return {
    ok,
    entryChunkName: initialJs?.chunkName ?? null,
    entryChunkSizeBytes: initialJs?.sizeBytes ?? 0,
    entryChunkSizeKb: initialJs?.sizeKb ?? 0,
    maxBudgetKb: INITIAL_JS_BUDGET_KB,
    initialJs,
    initialCss,
    vendorPdf,
    pdfWorker,
    vendorKatex,
    vendorFirebase,
    largestRouteChunk,
    evaluations,
    errorMessage: ok ? undefined : errors.join(' | '),
    errors,
  };
}

const isDirectExecution =
  process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);

if (isDirectExecution) {
  const result = verifyBundleBudget();
  console.log(
    JSON.stringify({
      event: result.ok ? 'bundle_budget_check_passed' : 'bundle_budget_check_failed',
      entryChunk: result.entryChunkName,
      sizeKb: result.entryChunkSizeKb,
      budgetKb: result.maxBudgetKb,
      initialJsKb: result.initialJs?.sizeKb,
      initialJsBudgetKb: INITIAL_JS_BUDGET_KB,
      initialCssKb: result.initialCss?.sizeKb,
      initialCssBudgetKb: INITIAL_CSS_BUDGET_KB,
      largestRouteChunk: result.largestRouteChunk?.chunkName,
      largestRouteChunkKb: result.largestRouteChunk?.sizeKb,
      routeChunkBudgetKb: LARGEST_ROUTE_CHUNK_BUDGET_KB,
      pdfWorkerKb: result.pdfWorker?.sizeKb,
      pdfWorkerBudgetKb: PDF_WORKER_BUDGET_KB,
      vendorPdfKb: result.vendorPdf?.sizeKb,
      vendorPdfBudgetKb: VENDOR_PDF_BUDGET_KB,
      totalEvaluatedChunks: result.evaluations.length,
      errors: result.errors,
    })
  );

  if (!result.ok) {
    process.exit(1);
  }
}
