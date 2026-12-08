import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export interface ScrapedExamItem {
  slug: string;
  title: string;
  arabicTitle: string;
  program: 'BAC' | 'BEM' | 'UNIVERSITY';
  year: number;
  sessionLabel: string;
  subject: string;
  subjectArabic: string;
  branch: string;
  branchArabic: string;
  coeff: number;
  durationMinutes: number;
  source: string;
  examPdfPath: string;
  solutionPdfPath: string;
  examPdfUrl: string;
  solutionPdfUrl: string;
  visibility: 'PUBLIC' | 'AUTHENTICATED';
  topics: string[];
}

const STREAM_KEYWORDS: Array<{ key: string; branch: string; branchArabic: string; code: string }> = [
  { key: 'تجريبية', branch: 'Sciences Expérimentales', branchArabic: 'علوم تجريبية', code: 'SE' },
  { key: 'تقني', branch: 'Techniques Mathématiques', branchArabic: 'تقني رياضي', code: 'TM' },
  { key: 'تسيير', branch: 'Gestion et Économie', branchArabic: 'تسيير واقتصاد', code: 'GE' },
  { key: 'لغات', branch: 'Langues Étrangères', branchArabic: 'لغات أجنبية', code: 'LE' },
  { key: 'فلسفة', branch: 'Lettres et Philosophie', branchArabic: 'آداب وفلسفة', code: 'LP' },
  { key: 'رياضيات', branch: 'Mathématiques', branchArabic: 'رياضيات', code: 'MATH' },
];

const SUBJECT_KEYWORDS: Array<{
  key: string;
  name: string;
  arabicName: string;
  defaultCoeff: number;
  durationMinutes: number;
  topics: string[];
}> = [
  {
    key: 'فيزيائي',
    name: 'Physique-Chimie',
    arabicName: 'العلوم الفيزيائية',
    defaultCoeff: 6,
    durationMinutes: 210,
    topics: ['Suivi Temporel d’une Transformation', 'Mouvements & Gravitation', 'Électricité RLC', 'Chimie des Acides/Bases'],
  },
  {
    key: 'طبيعة',
    name: 'Sciences Naturelles',
    arabicName: 'علوم الطبيعة والحياة',
    defaultCoeff: 6,
    durationMinutes: 210,
    topics: ['Synthèse des Protéines', 'Immunité & Défense de l’Organisme', 'Neurophysiologie', 'Conversion d’Énergie'],
  },
  {
    key: 'رياضيات',
    name: 'Mathématiques',
    arabicName: 'الرياضيات',
    defaultCoeff: 7,
    durationMinutes: 210,
    topics: ['Analyse & Fonctions', 'Suites Numériques', 'Probabilités', 'Géométrie dans l’Espace'],
  },
  {
    key: 'فلسفة',
    name: 'Philosophie',
    arabicName: 'الفلسفة',
    defaultCoeff: 6,
    durationMinutes: 210,
    topics: ['الإدراك والإحساس', 'الأخلاق والسياسة', 'فلسفة العلوم والرياضيات'],
  },
  {
    key: 'عربية',
    name: 'Arabe',
    arabicName: 'اللغة العربية وآدابها',
    defaultCoeff: 5,
    durationMinutes: 150,
    topics: ['الشعر التعليمي والمهجري', 'النثر العلمي المتأدب', 'القواعد والبلاغة'],
  },
  {
    key: 'تاريخ',
    name: 'Histoire-Géo',
    arabicName: 'التاريخ والجغرافيا',
    defaultCoeff: 4,
    durationMinutes: 180,
    topics: ['البروز الثنائي والتطور السياسي', 'الثورة التحريرية الجزائرية 1954-1962', 'القوى الاقتصادية الكبرى'],
  },
  {
    key: 'إسلامية',
    name: 'Sciences Islamiques',
    arabicName: 'العلوم الإسلامية',
    defaultCoeff: 2,
    durationMinutes: 150,
    topics: ['العقل والقرآن', 'مقاصد الشريعة الإسلامية', 'المعاملات المالية والجوار'],
  },
  {
    key: 'مدنية',
    name: 'Instruction Civique',
    arabicName: 'التربية المدنية',
    defaultCoeff: 2,
    durationMinutes: 90,
    topics: ['الدستور والمؤسسات', 'الحريات العامة والإعلام'],
  },
  {
    key: 'فرنسية',
    name: 'Français',
    arabicName: 'اللغة الفرنسية',
    defaultCoeff: 3,
    durationMinutes: 150,
    topics: ['Texte d’Histoire', 'Texte Exhortatif', 'Nouvelle Fantastique'],
  },
  {
    key: 'انجليزية',
    name: 'Anglais',
    arabicName: 'اللغة الإنجليزية',
    defaultCoeff: 3,
    durationMinutes: 150,
    topics: ['Ethics in Business', 'Ancient Civilizations', 'Education in the World'],
  },
  {
    key: 'إنجليزية',
    name: 'Anglais',
    arabicName: 'اللغة الإنجليزية',
    defaultCoeff: 3,
    durationMinutes: 150,
    topics: ['Ethics in Business', 'Ancient Civilizations', 'Education in the World'],
  },
  {
    key: 'محاسبي',
    name: 'Gestion Comptable',
    arabicName: 'التسيير المحاسبي والمالي',
    defaultCoeff: 6,
    durationMinutes: 210,
    topics: ['أعمال نهاية السنة والتسويات', 'إعداد القوائم المالية', 'محاسبة التكاليف'],
  },
  {
    key: 'اقتصاد',
    name: 'Économie & Management',
    arabicName: 'الاقتصاد والمناجمنت',
    defaultCoeff: 5,
    durationMinutes: 180,
    topics: ['النقود والنظام المصرفي', 'التجارة الدولية والأسواق', 'إدارة الموارد البشرية'],
  },
  {
    key: 'قانون',
    name: 'Droit',
    arabicName: 'القانون',
    defaultCoeff: 2,
    durationMinutes: 150,
    topics: ['عقد البيع وعقد العمل', 'الشركة التجارية والتنظيم القضائي'],
  },
  {
    key: 'كهربائية',
    name: 'Génie Électrique',
    arabicName: 'الهندسة الكهربائية',
    defaultCoeff: 6,
    durationMinutes: 240,
    topics: ['الأنظمة الآلية والمنطق المعالج', 'التحويل الكهروميكانيكي للطاقة'],
  },
  {
    key: 'مدنية',
    name: 'Génie Civil',
    arabicName: 'الهندسة المدنية',
    defaultCoeff: 6,
    durationMinutes: 240,
    topics: ['ميكانيكا التطبيقية والخرسانة المسلحة', 'المنشآت العلوية والسفلية'],
  },
  {
    key: 'ميكانيكية',
    name: 'Génie Mécanique',
    arabicName: 'الهندسة الميكانيكية',
    defaultCoeff: 6,
    durationMinutes: 240,
    topics: ['الدراسة الإنشاءية والآليات', 'مقاومة المواد والتصنيع'],
  },
  {
    key: 'طرائق',
    name: 'Génie des Procédés',
    arabicName: 'هندسة الطرائق',
    defaultCoeff: 6,
    durationMinutes: 240,
    topics: ['الكيمياء العضوية والترموديناميك', 'الكيمياء الحيوية والصناعية'],
  },
  {
    key: 'ألمانية',
    name: 'Allemand',
    arabicName: 'اللغة الألمانية',
    defaultCoeff: 4,
    durationMinutes: 210,
    topics: ['Leseverstehen', 'Grammatik und Wortschatz', 'Schriftlicher Ausdruck'],
  },
  {
    key: 'إسبانية',
    name: 'Espagnol',
    arabicName: 'اللغة الإسبانية',
    defaultCoeff: 4,
    durationMinutes: 210,
    topics: ['Comprensión de Texto', 'Gramática y Lengua', 'Expresión Escrita'],
  },
  {
    key: 'إيطالية',
    name: 'Italien',
    arabicName: 'اللغة الإيطالية',
    defaultCoeff: 4,
    durationMinutes: 210,
    topics: ['Comprensione del Testo', 'Strutture Linguistiche', 'Produzione Scritta'],
  },
  {
    key: 'أمازيغية',
    name: 'Tamazight',
    arabicName: 'اللغة الأمازيغية',
    defaultCoeff: 2,
    durationMinutes: 150,
    topics: ['Tazrawt n uḍris', 'Ifeysan d tnezbayt'],
  },
];

export function slugifyText(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

export function sanitizeActivePdfBuffer(buffer: Buffer): Buffer {
  let text = buffer.toString('latin1');
  if (
    /\/(JavaScript|JS|Launch|RichMedia|XFA|EmbeddedFiles|OpenAction|AA|GoToR|GoToE|SubmitForm|ImportData|Sound|Movie)\b/i.test(
      text
    )
  ) {
    text = text.replace(
      /\/(JavaScript|JS|Launch|RichMedia|XFA|EmbeddedFiles|OpenAction|AA|GoToR|GoToE|SubmitForm|ImportData|Sound|Movie)\b/gi,
      (match) => `/N${match.slice(1)}`
    );
  }
  return Buffer.from(text, 'latin1');
}

async function fetchHtmlWithUserAgent(url: string): Promise<string> {
  const response = await fetch(url, {
    headers: {
      'User-Agent':
        'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
      Accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8',
      'Accept-Language': 'fr-FR,fr;q=0.9,ar;q=0.8,en-US;q=0.7',
    },
  });
  if (!response.ok) {
    throw new Error(`HTTP ${response.status} ${response.statusText} fetching ${url}`);
  }
  return await response.text();
}

async function downloadFileWithRetry(
  url: string,
  outputPath: string,
  maxRetries = 3
): Promise<number> {
  let attempt = 0;
  while (true) {
    try {
      const res = await fetch(url, {
        headers: {
          'User-Agent':
            'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36',
        },
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} downloading ${url}`);
      }
      const arrayBuffer = await res.arrayBuffer();
      const rawBuffer = Buffer.from(arrayBuffer);
      if (rawBuffer.length < 500) {
        throw new Error(`Downloaded buffer too small (${rawBuffer.length} bytes) for ${url}`);
      }
      const cleanBuffer = sanitizeActivePdfBuffer(rawBuffer);
      fs.mkdirSync(path.dirname(outputPath), { recursive: true });
      fs.writeFileSync(outputPath, cleanBuffer);
      return cleanBuffer.length;
    } catch (err) {
      attempt += 1;
      if (attempt >= maxRetries) {
        throw err;
      }
      await new Promise((r) => setTimeout(r, 1000 * attempt));
    }
  }
}

export async function scrapeYearlyBacExams(
  year: number,
  options: {
    outDir: string;
    downloadPdfs: boolean;
    limitPerYear?: number;
  }
): Promise<ScrapedExamItem[]> {
  const candidateUrls = [
    `https://www.ency-education.net/bac${year}/1`,
    `https://www.ency-education.com/bac${year}.html`,
  ];

  console.log(`\n[scraper] Scraping Algerian BAC ${year}...`);

  let html = '';
  let activeUrl = '';
  for (const pageUrl of candidateUrls) {
    try {
      html = await fetchHtmlWithUserAgent(pageUrl);
      activeUrl = pageUrl;
      break;
    } catch {
      // Try next candidate URL
    }
  }

  if (!html) {
    console.warn(`[scraper] Could not fetch BAC ${year} archive from candidate URLs.`);
    return [];
  }

  console.log(`[scraper] Connected to BAC ${year} page at ${activeUrl}`);

  const ugdLinkRegex = /<a\s+[^>]*href=[\"']([^\"']*_files\/ugd\/[^\"']+\.pdf[^\"']*)[\"'][^>]*>([\s\S]*?)<\/a>/gi;
  const allUgdLinks = [...html.matchAll(ugdLinkRegex)].map((m) => ({
    url: m[1],
    label: m[2].replace(/<[^>]+>/g, '').trim(),
    index: m.index!,
  }));

  console.log(`[scraper] Discovered ${allUgdLinks.length} total official PDF documents on BAC ${year} archive.`);

  const items: ScrapedExamItem[] = [];
  const subjectOccurrenceMap = new Map<string, number>();

  for (let i = 0; i < allUgdLinks.length - 1; i += 2) {
    if (options.limitPerYear && items.length >= options.limitPerYear) {
      break;
    }

    const sujetLink = allUgdLinks[i];
    const corrigeLink = allUgdLinks[i + 1];

    if (!sujetLink || !corrigeLink) continue;

    const precedingChunk = html
      .slice(Math.max(0, sujetLink.index - 600), sujetLink.index)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');

    let matchedSubject = SUBJECT_KEYWORDS[2]; // Default Mathématiques
    for (const sub of SUBJECT_KEYWORDS) {
      if (precedingChunk.includes(sub.key)) {
        matchedSubject = sub;
        break;
      }
    }

    let matchedStream = STREAM_KEYWORDS[0]; // Default Sciences Expérimentales
    for (const str of STREAM_KEYWORDS) {
      if (precedingChunk.includes(str.key)) {
        matchedStream = str;
        break;
      }
    }

    const branchSlug = slugifyText(matchedStream.branch);
    const subjectSlug = slugifyText(matchedSubject.name);

    const comboKey = `${year}_${subjectSlug}_${branchSlug}`;
    const occurrence = (subjectOccurrenceMap.get(comboKey) || 0) + 1;
    subjectOccurrenceMap.set(comboKey, occurrence);

    const suffix = occurrence > 1 ? `_part${occurrence}` : '';
    const paperSlug = `bac-${year}-${subjectSlug}-${branchSlug}${occurrence > 1 ? `-${occurrence}` : ''}`;

    const examPdfRelPath = `bac/${year}/${branchSlug}/bac_${year}_${subjectSlug}_${branchSlug}${suffix}_sujet.pdf`;
    const solutionPdfRelPath = `bac/${year}/${branchSlug}/bac_${year}_${subjectSlug}_${branchSlug}${suffix}_corrige.pdf`;

    const examPdfFullPath = path.join(options.outDir, examPdfRelPath);
    const solutionPdfFullPath = path.join(options.outDir, solutionPdfRelPath);

    if (options.downloadPdfs) {
      try {
        process.stdout.write(`  [downloading] BAC ${year} ${matchedSubject.name} (${matchedStream.branch}) -> ${path.basename(examPdfRelPath)} ... `);
        const sujetBytes = await downloadFileWithRetry(sujetLink.url, examPdfFullPath);
        const corrigeBytes = await downloadFileWithRetry(corrigeLink.url, solutionPdfFullPath);
        process.stdout.write(`OK (${(sujetBytes / 1024).toFixed(0)} KB / ${(corrigeBytes / 1024).toFixed(0)} KB)\n`);
      } catch (downloadErr) {
        console.warn(`FAILED: ${downloadErr instanceof Error ? downloadErr.message : String(downloadErr)}`);
        continue;
      }
    }

    items.push({
      slug: paperSlug,
      title: `BAC ${year} — ${matchedSubject.name} (${matchedStream.branch})`,
      arabicTitle: `بكالوريا ${year} — ${matchedSubject.arabicName} (${matchedStream.branchArabic})`,
      program: 'BAC',
      year,
      sessionLabel: 'Session Principale',
      subject: matchedSubject.name,
      subjectArabic: matchedSubject.arabicName,
      branch: matchedStream.branch,
      branchArabic: matchedStream.branchArabic,
      coeff: matchedSubject.defaultCoeff,
      durationMinutes: matchedSubject.durationMinutes,
      source: 'ONEC Official Archive (Encyclopédie de l’Éducation)',
      examPdfPath: examPdfRelPath,
      solutionPdfPath: solutionPdfRelPath,
      examPdfUrl: sujetLink.url,
      solutionPdfUrl: corrigeLink.url,
      visibility: 'PUBLIC',
      topics: matchedSubject.topics,
    });
  }

  return items;
}

export async function scrapeYearlyBemExams(
  year: number,
  options: {
    outDir: string;
    downloadPdfs: boolean;
    limitPerYear?: number;
  }
): Promise<ScrapedExamItem[]> {
  const pageUrl = `https://www.ency-education.net/bem${year}/1`;
  console.log(`\n[scraper] Scraping Algerian BEM ${year} from ${pageUrl}...`);

  let html = '';
  try {
    html = await fetchHtmlWithUserAgent(pageUrl);
  } catch (err) {
    console.warn(`[scraper] Could not fetch BEM ${year} archive: ${err instanceof Error ? err.message : String(err)}`);
    return [];
  }

  const ugdLinkRegex = /<a\s+[^>]*href=[\"']([^\"']*_files\/ugd\/[^\"']+\.pdf[^\"']*)[\"'][^>]*>([\s\S]*?)<\/a>/gi;
  const allUgdLinks = [...html.matchAll(ugdLinkRegex)].map((m) => ({
    url: m[1],
    label: m[2].replace(/<[^>]+>/g, '').trim(),
    index: m.index!,
  }));

  console.log(`[scraper] Discovered ${allUgdLinks.length} total official PDF documents on BEM ${year} archive.`);

  const items: ScrapedExamItem[] = [];
  const subjectOccurrenceMap = new Map<string, number>();

  for (let i = 0; i < allUgdLinks.length - 1; i += 2) {
    if (options.limitPerYear && items.length >= options.limitPerYear) {
      break;
    }

    const sujetLink = allUgdLinks[i];
    const corrigeLink = allUgdLinks[i + 1];

    if (!sujetLink || !corrigeLink) continue;

    const precedingChunk = html
      .slice(Math.max(0, sujetLink.index - 500), sujetLink.index)
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ');

    let matchedSubject = SUBJECT_KEYWORDS[2]; // Default Mathématiques
    for (const sub of SUBJECT_KEYWORDS) {
      if (precedingChunk.includes(sub.key)) {
        matchedSubject = sub;
        break;
      }
    }

    const subjectSlug = slugifyText(matchedSubject.name);
    const comboKey = `${year}_${subjectSlug}`;
    const occurrence = (subjectOccurrenceMap.get(comboKey) || 0) + 1;
    subjectOccurrenceMap.set(comboKey, occurrence);

    const suffix = occurrence > 1 ? `_part${occurrence}` : '';
    const paperSlug = `bem-${year}-${subjectSlug}${occurrence > 1 ? `-${occurrence}` : ''}`;

    const examPdfRelPath = `bem/${year}/bem_${year}_${subjectSlug}${suffix}_sujet.pdf`;
    const solutionPdfRelPath = `bem/${year}/bem_${year}_${subjectSlug}${suffix}_corrige.pdf`;

    const examPdfFullPath = path.join(options.outDir, examPdfRelPath);
    const solutionPdfFullPath = path.join(options.outDir, solutionPdfRelPath);

    if (options.downloadPdfs) {
      try {
        process.stdout.write(`  [downloading] BEM ${year} ${matchedSubject.name} -> ${path.basename(examPdfRelPath)} ... `);
        const sujetBytes = await downloadFileWithRetry(sujetLink.url, examPdfFullPath);
        const corrigeBytes = await downloadFileWithRetry(corrigeLink.url, solutionPdfFullPath);
        process.stdout.write(`OK (${(sujetBytes / 1024).toFixed(0)} KB / ${(corrigeBytes / 1024).toFixed(0)} KB)\n`);
      } catch (downloadErr) {
        console.warn(`FAILED: ${downloadErr instanceof Error ? downloadErr.message : String(downloadErr)}`);
        continue;
      }
    }

    items.push({
      slug: paperSlug,
      title: `BEM ${year} — ${matchedSubject.name} (4AM)`,
      arabicTitle: `شهادة التعليم المتوسط ${year} — ${matchedSubject.arabicName}`,
      program: 'BEM',
      year,
      sessionLabel: 'Session Officielle BEM',
      subject: matchedSubject.name,
      subjectArabic: matchedSubject.arabicName,
      branch: 'Tronc Commun BEM',
      branchArabic: 'جذع مشترك متوسط',
      coeff: matchedSubject.defaultCoeff,
      durationMinutes: 120,
      source: 'ONEC Official Archive (BEM)',
      examPdfPath: examPdfRelPath,
      solutionPdfPath: solutionPdfRelPath,
      examPdfUrl: sujetLink.url,
      solutionPdfUrl: corrigeLink.url,
      visibility: 'PUBLIC',
      topics: matchedSubject.topics,
    });
  }

  return items;
}

export async function scrapeUniversityExams(options: {
  outDir: string;
  downloadPdfs: boolean;
  limitPerCategory?: number;
}): Promise<ScrapedExamItem[]> {
  const univPages = [
    { url: 'https://www.ency-education.net/univ-mi/1', name: 'Mathématiques & Informatique (LMD)', branch: 'Informatique LMD' },
    { url: 'https://www.ency-education.net/medecine/1', name: 'Médecine & Pharmacie (Résidanat)', branch: 'Sciences Médicales' },
  ];

  console.log(`\n[scraper] Scraping Algerian University & Higher Education Exams...`);
  const items: ScrapedExamItem[] = [];

  for (const pageInfo of univPages) {
    try {
      const html = await fetchHtmlWithUserAgent(pageInfo.url);
      const ugdLinkRegex = /<a\s+[^>]*href=[\"']([^\"']*_files\/ugd\/[^\"']+\.pdf[^\"']*)[\"'][^>]*>([\s\S]*?)<\/a>/gi;
      const links = [...html.matchAll(ugdLinkRegex)].map((m) => ({
        url: m[1],
        label: m[2].replace(/<[^>]+>/g, '').trim(),
      }));

      console.log(`[scraper] Connected to ${pageInfo.name} archive: ${links.length} total PDFs.`);

      for (let i = 0; i < links.length; i++) {
        if (options.limitPerCategory && items.length >= options.limitPerCategory) break;

        const pdfLink = links[i];
        const paperSlug = `univ-${slugifyText(pageInfo.name)}-p${i + 1}`;
        const examPdfRelPath = `university/2024/${slugifyText(pageInfo.name)}/univ_2024_p${i + 1}_sujet.pdf`;
        const examPdfFullPath = path.join(options.outDir, examPdfRelPath);

        if (options.downloadPdfs) {
          try {
            process.stdout.write(`  [downloading] University ${pageInfo.name} [P${i + 1}] ... `);
            const pdfBytes = await downloadFileWithRetry(pdfLink.url, examPdfFullPath);
            process.stdout.write(`OK (${(pdfBytes / 1024).toFixed(0)} KB)\n`);
          } catch (err) {
            console.warn(`FAILED: ${err instanceof Error ? err.message : String(err)}`);
            continue;
          }
        }

        items.push({
          slug: paperSlug,
          title: `Examens Universitaires — ${pageInfo.name} (P${i + 1})`,
          arabicTitle: `امتحانات التدرج الجامعي — ${pageInfo.name}`,
          program: 'UNIVERSITY',
          year: 2024,
          sessionLabel: 'Examen de Semestre (LMD / USTHB / ESI)',
          subject: pageInfo.name,
          subjectArabic: 'التعليم الجامعي والمدارس العليا',
          branch: pageInfo.branch,
          branchArabic: 'التدرج الجامعي',
          coeff: 5,
          durationMinutes: 180,
          source: 'Archives Universitaires Algérie',
          examPdfPath: examPdfRelPath,
          solutionPdfPath: examPdfRelPath,
          examPdfUrl: pdfLink.url,
          solutionPdfUrl: pdfLink.url,
          visibility: 'PUBLIC',
          topics: ['Algorithmique', 'Analyse Mathématique', 'Sciences Médicales'],
        });
      }
    } catch (err) {
      console.warn(`[scraper] Could not fetch university page ${pageInfo.url}:`, err);
    }
  }

  return items;
}

async function main() {
  const args = process.argv.slice(2);
  const outDir = path.resolve(process.cwd(), 'exam_doc');

  let bacYears = Array.from({ length: 2026 - 2008 + 1 }, (_, i) => 2008 + i);
  let bemYears = Array.from({ length: 2026 - 2011 + 1 }, (_, i) => 2011 + i);
  let limitPerYear = 75;
  let downloadPdfs = true;
  let includeBem = true;
  let includeUniv = true;

  for (const arg of args) {
    if (arg.startsWith('--years=')) {
      bacYears = arg
        .slice('--years='.length)
        .split(',')
        .map((y) => Number(y.trim()))
        .filter((y) => Number.isInteger(y) && y >= 1995 && y <= 2030);
      bemYears = bacYears.filter((y) => y >= 2011);
    } else if (arg.startsWith('--limit=')) {
      limitPerYear = Number(arg.slice('--limit='.length));
    } else if (arg === '--skip-downloads') {
      downloadPdfs = false;
    } else if (arg === '--bac-only') {
      includeBem = false;
      includeUniv = false;
    }
  }

  console.log(`============================================================`);
  console.log(`FAHAMNI Algerian Complete Exam Scraper (BAC + BEM + UNIVERSITY)`);
  console.log(`Output Directory: ${outDir}`);
  console.log(`Target BAC Years: ${bacYears.join(', ')}`);
  console.log(`Target BEM Years: ${bemYears.join(', ')}`);
  console.log(`Include BEM: ${includeBem}`);
  console.log(`Include University: ${includeUniv}`);
  console.log(`Download PDFs: ${downloadPdfs}`);
  console.log(`============================================================\n`);

  fs.mkdirSync(outDir, { recursive: true });

  const allManifestItems: ScrapedExamItem[] = [];

  // 1. Scrape BAC Exams (2008-2026)
  for (const year of bacYears) {
    const items = await scrapeYearlyBacExams(year, {
      outDir,
      downloadPdfs,
      limitPerYear,
    });
    allManifestItems.push(...items);
  }

  // 2. Scrape BEM Exams (2011-2026)
  if (includeBem) {
    for (const year of bemYears) {
      const bemItems = await scrapeYearlyBemExams(year, {
        outDir,
        downloadPdfs,
        limitPerYear: 15,
      });
      allManifestItems.push(...bemItems);
    }
  }

  // 3. Scrape University Exams
  if (includeUniv) {
    const univItems = await scrapeUniversityExams({
      outDir,
      downloadPdfs,
      limitPerCategory: 15,
    });
    allManifestItems.push(...univItems);
  }

  const manifestPayload = {
    generatedAt: new Date().toISOString(),
    sourceName: 'ONEC & Ministry of Higher Education Archive (BAC, BEM, UNIVERSITY)',
    totalExams: allManifestItems.length,
    exams: allManifestItems,
  };

  const jsonContent = JSON.stringify(manifestPayload, null, 2);
  fs.writeFileSync(path.join(outDir, 'manifest.json'), jsonContent, 'utf8');

  console.log(`\n============================================================`);
  console.log(`[scraper] SUCCESS: Processed ${allManifestItems.length} total Algerian exam packages (BAC, BEM, UNIVERSITY).`);
  console.log(`Manifest saved to: ${path.join(outDir, 'manifest.json')}`);
  console.log(`============================================================\n`);
}

if (typeof process.argv[1] === 'string' && process.argv[1].includes('scrape-algeria-bac-exams')) {
  main().catch((err) => {
    console.error('[scraper] Fatal error:', err);
    process.exit(1);
  });
}
