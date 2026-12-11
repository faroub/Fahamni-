import fs from 'node:fs';
import path from 'node:path';

export interface ManifestFileEntry {
  slug: string;
  title: string;
  arabicTitle?: string;
  program: 'BAC' | 'BEM' | 'UNIVERSITY';
  year: number;
  sessionLabel?: string;
  subject: string;
  subjectArabic?: string;
  branch?: string | null;
  branchArabic?: string | null;
  coeff?: number;
  durationMinutes?: number;
  source?: string;
  examPdfPath?: string;
  solutionPdfPath?: string;
  examPdfUrl?: string;
  solutionPdfUrl?: string;
  visibility?: 'PUBLIC' | 'AUTHENTICATED' | 'PRIVATE';
  topics?: string[];
}

export interface ManifestPayload {
  generatedAt?: string;
  sourceName?: string;
  totalExams?: number;
  exams: ManifestFileEntry[];
}

const SUBJECT_MAP: Record<string, { fr: string; ar: string; coeff: number; durationMinutes: number }> = {
  mathematiques: { fr: 'Mathématiques', ar: 'الرياضيات', coeff: 7, durationMinutes: 210 },
  physique: { fr: 'Physique-Chimie', ar: 'العلوم الفيزيائية', coeff: 6, durationMinutes: 210 },
  'physique-chimie': { fr: 'Physique-Chimie', ar: 'العلوم الفيزيائية', coeff: 6, durationMinutes: 210 },
  'sciences-naturelles': { fr: 'Sciences de la Vie et de la Terre', ar: 'علوم الطبيعة والحياة', coeff: 6, durationMinutes: 210 },
  sciences: { fr: 'Sciences de la Vie et de la Terre', ar: 'علوم الطبيعة والحياة', coeff: 6, durationMinutes: 210 },
  svt: { fr: 'Sciences de la Vie et de la Terre', ar: 'علوم الطبيعة والحياة', coeff: 6, durationMinutes: 210 },
  philosophie: { fr: 'Philosophie', ar: 'الفلسفة', coeff: 6, durationMinutes: 210 },
  arabe: { fr: 'Langue Arabe', ar: 'اللغة العربية وآدابها', coeff: 5, durationMinutes: 180 },
  'langue-arabe': { fr: 'Langue Arabe', ar: 'اللغة العربية وآدابها', coeff: 5, durationMinutes: 180 },
  francais: { fr: 'Langue Française', ar: 'اللغة الفرنسية', coeff: 3, durationMinutes: 150 },
  anglais: { fr: 'Langue Anglaise', ar: 'اللغة الإنجليزية', coeff: 3, durationMinutes: 150 },
  espagnol: { fr: 'Langue Espagnole', ar: 'اللغة الإسبانية', coeff: 3, durationMinutes: 150 },
  allemand: { fr: 'Langue Allemande', ar: 'اللغة الألمانية', coeff: 3, durationMinutes: 150 },
  italien: { fr: 'Langue Italienne', ar: 'اللغة الإيطالية', coeff: 3, durationMinutes: 150 },
  'histoire-geo': { fr: 'Histoire-Géographie', ar: 'التاريخ والجغرافيا', coeff: 4, durationMinutes: 180 },
  'histoire-geographie': { fr: 'Histoire-Géographie', ar: 'التاريخ والجغرافيا', coeff: 4, durationMinutes: 180 },
  histoire: { fr: 'Histoire-Géographie', ar: 'التاريخ والجغرافيا', coeff: 4, durationMinutes: 180 },
  'instruction-civique': { fr: 'Education Civique', ar: 'التربية المدنية', coeff: 2, durationMinutes: 90 },
  'education-civique': { fr: 'Education Civique', ar: 'التربية المدنية', coeff: 2, durationMinutes: 90 },
  'sciences-islamiques': { fr: 'Sciences Islamiques', ar: 'العلوم الإسلامية', coeff: 2, durationMinutes: 120 },
  islamique: { fr: 'Sciences Islamiques', ar: 'العلوم الإسلامية', coeff: 2, durationMinutes: 120 },
  tamazight: { fr: 'Langue Tamazight', ar: 'اللغة الأمازيغية', coeff: 2, durationMinutes: 120 },
  'gestion-comptable': { fr: 'Gestion Comptable & Financière', ar: 'التسيير المحاسبي والمالي', coeff: 6, durationMinutes: 210 },
  comptabilite: { fr: 'Gestion Comptable & Financière', ar: 'التسيير المحاسبي والمالي', coeff: 6, durationMinutes: 210 },
  economie: { fr: 'Économie & Management', ar: 'الاقتصاد والتسيير', coeff: 5, durationMinutes: 180 },
  droit: { fr: 'Droit', ar: 'القانون', coeff: 2, durationMinutes: 120 },
  'genie-civil': { fr: 'Génie Civil', ar: 'الهندسة المدنية', coeff: 7, durationMinutes: 240 },
  'genie-mecanique': { fr: 'Génie Mécanique', ar: 'الهندسة الميكانيكية', coeff: 7, durationMinutes: 240 },
  'genie-electrique': { fr: 'Génie Électrique', ar: 'الهندسة الكهربائية', coeff: 7, durationMinutes: 240 },
  'genie-des-procedes': { fr: 'Génie des Procédés', ar: 'هندسة الطرائق', coeff: 7, durationMinutes: 240 },
};

const BRANCH_MAP: Record<string, { fr: string; ar: string }> = {
  mathematiques: { fr: 'Mathématiques', ar: 'رياضيات' },
  'sciences-experimentales': { fr: 'Sciences Expérimentales', ar: 'علوم تجريبية' },
  'techniques-mathematiques': { fr: 'Techniques Mathématiques', ar: 'تقني رياضي' },
  'gestion-et-economie': { fr: 'Gestion et Économie', ar: 'تسيير واقتصاد' },
  'lettres-et-philosophie': { fr: 'Lettres et Philosophie', ar: 'آداب وفلسفة' },
  'langues-etrangeres': { fr: 'Langues Étrangères', ar: 'لغات أجنبية' },
  'mathematiques-informatique-lmd': { fr: 'Mathématiques & Informatique (LMD)', ar: 'رياضيات وإعلام آلي (LMD)' },
  'medecine-pharmacie-residanat': { fr: 'Médecine & Pharmacie (Résidanat)', ar: 'الطب والصيدلة' },
};

function formatTitleCase(str: string): string {
  return str
    .split('-')
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
    .join(' ');
}

export function buildManifestFromDisk(): ManifestPayload {
  const rootDir = path.resolve(process.cwd(), 'exam_doc');
  const manifestPath = path.join(rootDir, 'manifest.json');

  const allPdfFiles: string[] = [];

  function scanDir(dirPath: string) {
    if (!fs.existsSync(dirPath)) return;
    const entries = fs.readdirSync(dirPath, { withFileTypes: true });
    for (const entry of entries) {
      const fullPath = path.join(dirPath, entry.name);
      if (entry.isDirectory()) {
        scanDir(fullPath);
      } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.pdf')) {
        const relative = path.relative(rootDir, fullPath).replace(/\\/g, '/');
        allPdfFiles.push(relative);
      }
    }
  }

  scanDir(rootDir);

  // Separate sujet PDFs and match with corresponding corrige PDFs
  const sujetFiles = allPdfFiles.filter((f) => f.includes('_sujet'));
  const entries: ManifestFileEntry[] = [];

  for (const sujetRelPath of sujetFiles) {
    const parts = sujetRelPath.split('/');
    if (parts.length < 3) continue;

    const programRaw = parts[0].toUpperCase();
    const program: 'BAC' | 'BEM' | 'UNIVERSITY' =
      programRaw === 'BAC' ? 'BAC' : programRaw === 'BEM' ? 'BEM' : 'UNIVERSITY';

    const year = parseInt(parts[1], 10);
    if (isNaN(year)) continue;

    const fileName = path.basename(sujetRelPath, '.pdf');
    const matchedCorrigeRelPath = sujetRelPath.replace(/_sujet(\.pdf|_part\d+\.pdf)/i, (m) => m.replace(/_sujet/i, '_corrige'));
    const solutionPdfPath = fs.existsSync(path.join(rootDir, matchedCorrigeRelPath))
      ? matchedCorrigeRelPath
      : undefined;

    // Extract subject and branch keys from filename or directory path
    let branchKey = parts.length >= 4 ? parts[2] : null;
    let subjectKey = parts.length >= 4 ? parts[3] : parts[2];

    // Infer subject key from filename if possible
    const nameTokens = fileName.toLowerCase().split('_');
    for (const token of nameTokens) {
      if (SUBJECT_MAP[token]) {
        subjectKey = token;
        break;
      }
    }

    const subjectMeta = SUBJECT_MAP[subjectKey] || {
      fr: formatTitleCase(subjectKey),
      ar: subjectKey,
      coeff: program === 'BAC' ? 4 : program === 'BEM' ? 3 : 5,
      durationMinutes: 180,
    };

    const branchMeta = branchKey && BRANCH_MAP[branchKey] ? BRANCH_MAP[branchKey] : null;

    const branchPrefix = branchKey ? `${branchKey.replace(/_/g, '-')}-` : '';
    const slug = `${program.toLowerCase()}-${year}-${branchPrefix}${fileName.replace(/_/g, '-')}`;
    const branchSuffixFr = branchMeta ? ` (${branchMeta.fr})` : '';
    const branchSuffixAr = branchMeta ? ` (${branchMeta.ar})` : '';

    const title = `${program} ${year} — ${subjectMeta.fr}${branchSuffixFr}`;
    const arabicTitle = `${program === 'BAC' ? 'بكالوريا' : program === 'BEM' ? 'شهادة التعليم المتوسط' : 'جامعة'} ${year} — ${subjectMeta.ar}${branchSuffixAr}`;

    entries.push({
      slug,
      title,
      arabicTitle,
      program,
      year,
      sessionLabel: 'Session Principale',
      subject: subjectMeta.fr,
      subjectArabic: subjectMeta.ar,
      branch: branchMeta ? branchMeta.fr : null,
      branchArabic: branchMeta ? branchMeta.ar : null,
      coeff: subjectMeta.coeff,
      durationMinutes: subjectMeta.durationMinutes,
      source: 'ONEC & Ministry Archive',
      examPdfPath: sujetRelPath,
      solutionPdfPath,
      visibility: 'PUBLIC',
      topics: [`Examen Officiel ${program} ${year}`],
    });
  }

  const payload: ManifestPayload = {
    generatedAt: new Date().toISOString(),
    sourceName: 'ONEC & Ministry Archive (2008-2026)',
    totalExams: entries.length,
    exams: entries,
  };

  fs.writeFileSync(manifestPath, JSON.stringify(payload, null, 2), 'utf8');
  console.log(`[rebuild-manifest] Rebuilt manifest.json with ${entries.length} exams from disk (2008-2026).`);

  return payload;
}

if (process.argv[1] && process.argv[1].endsWith('rebuild-exam-manifest.ts')) {
  buildManifestFromDisk();
}
