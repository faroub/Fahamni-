import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const MAIN_ENTRY_BUDGET_KB = 450; // Maximum allowed uncompressed size for dist/assets/index-*.js in KB

export interface BundleBudgetResult {
  ok: boolean;
  entryChunkName: string | null;
  entryChunkSizeBytes: number;
  entryChunkSizeKb: number;
  maxBudgetKb: number;
  errorMessage?: string;
}

export function verifyBundleBudget(rootDir: string = process.cwd()): BundleBudgetResult {
  const distAssetsDir = path.resolve(rootDir, 'dist', 'assets');
  if (!fs.existsSync(distAssetsDir)) {
    return {
      ok: false,
      entryChunkName: null,
      entryChunkSizeBytes: 0,
      entryChunkSizeKb: 0,
      maxBudgetKb: MAIN_ENTRY_BUDGET_KB,
      errorMessage: 'dist/assets directory not found. Run npm run build first.',
    };
  }

  const files = fs.readdirSync(distAssetsDir);
  const entryFile = files.find(
    (f) => f.startsWith('index-') && f.endsWith('.js') && !f.includes('vendor')
  );

  if (!entryFile) {
    return {
      ok: false,
      entryChunkName: null,
      entryChunkSizeBytes: 0,
      entryChunkSizeKb: 0,
      maxBudgetKb: MAIN_ENTRY_BUDGET_KB,
      errorMessage: 'Main entry chunk index-*.js not found in dist/assets.',
    };
  }

  const fullPath = path.join(distAssetsDir, entryFile);
  const stat = fs.statSync(fullPath);
  const entryChunkSizeBytes = stat.size;
  const entryChunkSizeKb = Math.round((entryChunkSizeBytes / 1024) * 100) / 100;

  const ok = entryChunkSizeKb <= MAIN_ENTRY_BUDGET_KB;

  return {
    ok,
    entryChunkName: entryFile,
    entryChunkSizeBytes,
    entryChunkSizeKb,
    maxBudgetKb: MAIN_ENTRY_BUDGET_KB,
    errorMessage: ok
      ? undefined
      : `Main entry chunk ${entryFile} (${entryChunkSizeKb} KB) exceeds maximum budget of ${MAIN_ENTRY_BUDGET_KB} KB.`,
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
      ...(result.errorMessage ? { error: result.errorMessage } : {}),
    })
  );

  if (!result.ok) {
    process.exit(1);
  }
}
