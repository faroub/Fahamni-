export const DEFAULT_GEMINI_MODEL = 'gemini-4-hydrogen';

export function getGeminiModel(env: { GEMINI_MODEL?: string } | undefined | null): string {
  const raw = env?.GEMINI_MODEL;
  return String(raw && raw.trim() ? raw : DEFAULT_GEMINI_MODEL).trim();
}
