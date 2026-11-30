import fs from 'fs';
import PDFDocument from 'pdfkit';
import type { HydratedUserAccount } from '../db/users.ts';

const DEJAVU_REGULAR = '/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf';
const DEJAVU_BOLD = '/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf';
const DEJAVU_MONO = '/usr/share/fonts/truetype/dejavu/DejaVuSansMono.ttf';

export interface ExportableTutorConversation {
  id: number;
  title: string;
  subjectName: string;
  dialect: string;
  tone: string;
  createdAt: Date | string;
  updatedAt: Date | string;
}

export interface ExportableTutorMessage {
  id: number;
  role: string;
  content: string;
  structuredJson: Record<string, unknown> | null;
  attachmentName: string | null;
  attachmentMimeType: string | null;
  isAiGenerated: boolean;
  createdAt: Date | string;
}

function cleanPdfText(raw: unknown): string {
  if (raw === null || raw === undefined) return '';
  return String(raw)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .replace(/\r\n/g, '\n')
    .trim();
}

/**
 * Converts common LaTeX expressions into clean Unicode mathematical text
 * so exported offline PDF notes remain legible without raw LaTeX noise.
 */
function formatReadableMath(raw: unknown): string {
  let s = cleanPdfText(raw);
  if (!s) return '';

  // Remove display/inline $ delimiters
  s = s.replace(/\$\$/g, '').replace(/\$/g, '');

  // Replace common fractions iteratively for simple nested cases
  for (let i = 0; i < 3; i += 1) {
    s = s.replace(/\\d?frac\{([^{}]+)\}\{([^{}]+)\}/g, '($1)/($2)');
  }

  s = s
    .replace(/\\sqrt\{([^{}]+)\}/g, '√($1)')
    .replace(/\\int_\{([^{}]+)\}\^\{([^{}]+)\}/g, '∫[$1 → $2] ')
    .replace(/\\sum_\{([^{}]+)\}\^\{([^{}]+)\}/g, '∑[$1 → $2] ')
    .replace(/\\lim_\{([^{}]+)\}/g, 'lim($1) ')
    .replace(/\\mathbb\{R\}/g, 'ℝ')
    .replace(/\\mathbb\{N\}/g, 'ℕ')
    .replace(/\\mathbb\{Z\}/g, 'ℤ')
    .replace(/\\mathbb\{C\}/g, 'ℂ')
    .replace(/\\infty/g, '∞')
    .replace(/\\pi/g, 'π')
    .replace(/\\alpha/g, 'α')
    .replace(/\\beta/g, 'β')
    .replace(/\\gamma/g, 'γ')
    .replace(/\\delta/g, 'δ')
    .replace(/\\Delta/g, 'Δ')
    .replace(/\\theta/g, 'θ')
    .replace(/\\lambda/g, 'λ')
    .replace(/\\mu/g, 'μ')
    .replace(/\\sigma/g, 'σ')
    .replace(/\\omega/g, 'ω')
    .replace(/\\Omega/g, 'Ω')
    .replace(/\\leq/g, '≤')
    .replace(/\\geq/g, '≥')
    .replace(/\\neq/g, '≠')
    .replace(/\\approx/g, '≈')
    .replace(/\\equiv/g, '≡')
    .replace(/\\times/g, '×')
    .replace(/\\cdot/g, '·')
    .replace(/\\pm/g, '±')
    .replace(/\\rightarrow|\\to/g, '→')
    .replace(/\\Rightarrow/g, '⇒')
    .replace(/\\Leftrightarrow/g, '⇔')
    .replace(/\\in/g, '∈')
    .replace(/\\notin/g, '∉')
    .replace(/\\cup/g, '∪')
    .replace(/\\cap/g, '∩')
    .replace(/\\forall/g, '∀')
    .replace(/\\exists/g, '∃')
    .replace(/\\partial/g, '∂')
    .replace(/\\ln/g, 'ln')
    .replace(/\\log/g, 'log')
    .replace(/\\exp/g, 'exp')
    .replace(/\\sin/g, 'sin')
    .replace(/\\cos/g, 'cos')
    .replace(/\\tan/g, 'tan')
    .replace(/\\left|\\right/g, '')
    .replace(/\\,|\\;|\\:|\\!/g, ' ')
    .replace(/\\text\{([^{}]+)\}/g, '$1')
    .replace(/\\vec\{([^{}]+)\}/g, '$1→')
    .replace(/\\bar\{([^{}]+)\}/g, '$1̄')
    .replace(/\s{2,}/g, ' ')
    .trim();

  return s;
}

function formatDateTime(val: Date | string): string {
  const dt = val instanceof Date ? val : new Date(val);
  if (Number.isNaN(dt.getTime())) return '';
  return dt.toLocaleString('fr-FR', {
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatDialectLabel(dialect: string): string {
  if (dialect === 'ar') return 'Arabe / Darija & Terminologie STEM';
  if (dialect === 'fr') return 'Français Académique (ONEC)';
  return 'English STEM';
}

function formatToneLabel(tone: string): string {
  if (tone === 'socratic') return 'Socratique';
  if (tone === 'darija') return 'Darija Algérienne';
  return 'Direct & Détaillé';
}

export async function generateTutorConversationPdfBuffer(params: {
  account: HydratedUserAccount;
  conversation: ExportableTutorConversation;
  messages: ExportableTutorMessage[];
}): Promise<Buffer> {
  const { account, conversation, messages } = params;

  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      margins: { top: 44, bottom: 52, left: 44, right: 44 },
      bufferPages: true,
      info: {
        Title: cleanPdfText(conversation.title) || 'FAHAMNI AI Tutor Notes',
        Author: cleanPdfText(account.fullName) || 'FAHAMNI Student',
        Subject: cleanPdfText(conversation.subjectName) || 'Study Notes',
        Creator: 'FAHAMNI AI Tutor',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', (err) => reject(err));

    const hasDejaVu =
      fs.existsSync(DEJAVU_REGULAR) &&
      fs.existsSync(DEJAVU_BOLD) &&
      fs.existsSync(DEJAVU_MONO);

    if (hasDejaVu) {
      doc.registerFont('Body', DEJAVU_REGULAR);
      doc.registerFont('BodyBold', DEJAVU_BOLD);
      doc.registerFont('Mono', DEJAVU_MONO);
    } else {
      doc.registerFont('Body', 'Helvetica');
      doc.registerFont('BodyBold', 'Helvetica-Bold');
      doc.registerFont('Mono', 'Courier');
    }

    const pageWidth = doc.page.width;
    const contentWidth = pageWidth - doc.page.margins.left - doc.page.margins.right;
    const bottomLimit = doc.page.height - doc.page.margins.bottom - 18;

    const ensureSpace = (neededHeight: number) => {
      if (doc.y + neededHeight > bottomLimit) {
        doc.addPage();
      }
    };

    // Header Banner
    const headerTop = doc.y;
    doc.save();
    doc.roundedRect(doc.page.margins.left, headerTop, contentWidth, 74, 8).fill('#2459d3');
    doc.restore();

    doc
      .font('BodyBold')
      .fontSize(9)
      .fillColor('#dbe5ff')
      .text('FAHAMNI AI TUTOR · NOTES DE RÉVISION HORS LIGNE', doc.page.margins.left + 16, headerTop + 12, {
        width: contentWidth - 32,
      });

    doc
      .font('BodyBold')
      .fontSize(14)
      .fillColor('#ffffff')
      .text(cleanPdfText(conversation.title) || 'Session Tuteur IA', doc.page.margins.left + 16, headerTop + 28, {
        width: contentWidth - 32,
        ellipsis: true,
      });

    const subtitleText = `${cleanPdfText(conversation.subjectName)}  ·  ${account.studentProfile.educationLevel} (${account.studentProfile.branch})`;
    doc
      .font('Body')
      .fontSize(9)
      .fillColor('#e8efff')
      .text(subtitleText, doc.page.margins.left + 16, headerTop + 50, {
        width: contentWidth - 32,
        ellipsis: true,
      });

    doc.y = headerTop + 86;

    // Metadata strip
    doc
      .font('Body')
      .fontSize(8.5)
      .fillColor('#464b5a')
      .text(
        `Étudiant : ${cleanPdfText(account.fullName)}   |   Langue : ${formatDialectLabel(conversation.dialect)}   |   Style : ${formatToneLabel(conversation.tone)}`,
        doc.page.margins.left,
        doc.y,
        { width: contentWidth }
      );
    doc.moveDown(0.25);
    doc
      .font('Body')
      .fontSize(8)
      .fillColor('#6b7280')
      .text(
        `Exporté le ${formatDateTime(new Date())}  ·  Contenu pédagogique généré par IA (distinct des corrigés officiels ONEC).`,
        doc.page.margins.left,
        doc.y,
        { width: contentWidth }
      );

    doc.moveDown(0.75);
    doc
      .moveTo(doc.page.margins.left, doc.y)
      .lineTo(doc.page.margins.left + contentWidth, doc.y)
      .lineWidth(0.75)
      .strokeColor('#dde2f1')
      .stroke();
    doc.moveDown(0.9);

    if (messages.length === 0) {
      doc
        .font('Body')
        .fontSize(10)
        .fillColor('#4b5563')
        .text('Aucun message dans cette session pour le moment.', { width: contentWidth });
    }

    for (const msg of messages) {
      const isUser = msg.role === 'user';
      const timeLabel = formatDateTime(msg.createdAt);

      ensureSpace(64);

      // Sender header row
      doc
        .font('BodyBold')
        .fontSize(9.5)
        .fillColor(isUser ? '#111827' : '#2459d3')
        .text(isUser ? `${cleanPdfText(account.fullName) || 'Étudiant'}` : 'FAHAMNI AI Tutor', {
          continued: true,
        });

      doc
        .font('Body')
        .fontSize(8)
        .fillColor('#6b7280')
        .text(`   ${timeLabel}${msg.attachmentName ? `  ·  Pièce jointe : ${cleanPdfText(msg.attachmentName)}` : ''}`);

      doc.moveDown(0.3);

      const structured = msg.structuredJson;

      if (
        !isUser &&
        structured &&
        typeof structured === 'object' &&
        'steps' in structured &&
        Array.isArray(structured.steps)
      ) {
        // TutorStructuredResponse
        const intro = formatReadableMath(structured.intro ?? msg.content);
        if (intro) {
          ensureSpace(28);
          doc.font('Body').fontSize(9.5).fillColor('#1f2937').text(intro, {
            width: contentWidth,
            lineGap: 2,
          });
          doc.moveDown(0.45);
        }

        const expr = formatReadableMath(structured.expressionLatex);
        if (expr) {
          ensureSpace(34);
          const exprHeight = doc.heightOfString(expr, { width: contentWidth - 24 }) + 14;
          const boxY = doc.y;
          doc.save();
          doc.roundedRect(doc.page.margins.left, boxY, contentWidth, exprHeight, 6).fill('#eef2ff');
          doc.restore();
          doc
            .font('Mono')
            .fontSize(9.5)
            .fillColor('#1d4ed8')
            .text(expr, doc.page.margins.left + 12, boxY + 7, { width: contentWidth - 24 });
          doc.y = boxY + exprHeight + 8;
        }

        const steps = structured.steps as Array<Record<string, unknown>>;
        steps.forEach((step, idx) => {
          ensureSpace(44);
          const title = cleanPdfText(step.title) || `Étape ${idx + 1}`;
          const badge = cleanPdfText(step.badge);
          const explanation = formatReadableMath(step.explanation);
          const formula = formatReadableMath(step.formulaLatex);

          doc
            .font('BodyBold')
            .fontSize(9.5)
            .fillColor('#0f172a')
            .text(`${idx + 1}. ${title}${badge ? `  [${badge}]` : ''}`, {
              width: contentWidth,
            });

          if (explanation) {
            doc.moveDown(0.15);
            doc.font('Body').fontSize(9).fillColor('#334155').text(explanation, {
              width: contentWidth - 10,
              indent: 10,
              lineGap: 2,
            });
          }

          if (formula) {
            doc.moveDown(0.2);
            doc.font('Mono').fontSize(8.8).fillColor('#006b58').text(`→ ${formula}`, {
              width: contentWidth - 14,
              indent: 14,
            });
          }
          doc.moveDown(0.45);
        });

        const geoNote = formatReadableMath(structured.geometricNote);
        if (geoNote) {
          ensureSpace(30);
          doc
            .font('BodyBold')
            .fontSize(8.8)
            .fillColor('#006b58')
            .text('Interprétation & Méthode : ', { continued: true });
          doc.font('Body').fontSize(8.8).fillColor('#1f2937').text(geoNote, {
            width: contentWidth,
            lineGap: 1.5,
          });
          doc.moveDown(0.35);
        }

        const trap = formatReadableMath(structured.trapWarning);
        if (trap) {
          ensureSpace(30);
          doc
            .font('BodyBold')
            .fontSize(8.8)
            .fillColor('#b45309')
            .text('Piège à éviter (Barème ONEC) : ', { continued: true });
          doc.font('Body').fontSize(8.8).fillColor('#374151').text(trap, {
            width: contentWidth,
            lineGap: 1.5,
          });
          doc.moveDown(0.35);
        }
      } else if (
        !isUser &&
        structured &&
        typeof structured === 'object' &&
        'artifactType' in structured &&
        'artifact' in structured &&
        structured.artifact &&
        typeof structured.artifact === 'object'
      ) {
        const artifactType = String(structured.artifactType || '');
        const artifact = structured.artifact as Record<string, unknown>;
        const title = cleanPdfText(artifact.title) || 'Ressource Pédagogique IA';
        const summary = formatReadableMath(artifact.summary);

        ensureSpace(40);
        doc.font('BodyBold').fontSize(10).fillColor('#1e3a8a').text(title, { width: contentWidth });
        if (summary) {
          doc.moveDown(0.2);
          doc.font('Body').fontSize(9).fillColor('#334155').text(summary, {
            width: contentWidth,
            lineGap: 2,
          });
        }
        doc.moveDown(0.4);

        if (artifactType === 'QUIZ' && Array.isArray(artifact.questions)) {
          const questions = artifact.questions as Array<Record<string, unknown>>;
          questions.forEach((q, idx) => {
            ensureSpace(50);
            doc
              .font('BodyBold')
              .fontSize(9)
              .fillColor('#0f172a')
              .text(`Q${idx + 1}. ${formatReadableMath(q.prompt)}`, { width: contentWidth });
            const opts = Array.isArray(q.options) ? (q.options as unknown[]) : [];
            const correctIndex = Number(q.correctIndex ?? -1);
            opts.forEach((opt, optIdx) => {
              const marker = optIdx === correctIndex ? '[✓]' : '[ ]';
              doc
                .font(optIdx === correctIndex ? 'BodyBold' : 'Body')
                .fontSize(8.5)
                .fillColor(optIdx === correctIndex ? '#006b58' : '#374151')
                .text(`${marker} ${formatReadableMath(opt)}`, {
                  width: contentWidth - 14,
                  indent: 14,
                });
            });
            if (q.explanation) {
              doc
                .font('Body')
                .fontSize(8.5)
                .fillColor('#4b5563')
                .text(`Explication : ${formatReadableMath(q.explanation)}`, {
                  width: contentWidth - 14,
                  indent: 14,
                });
            }
            doc.moveDown(0.35);
          });
        } else if (artifactType === 'STUDY_PLAN' && Array.isArray(artifact.weeks)) {
          const weeks = artifact.weeks as Array<Record<string, unknown>>;
          weeks.forEach((wk) => {
            ensureSpace(40);
            doc
              .font('BodyBold')
              .fontSize(9)
              .fillColor('#0f172a')
              .text(`${cleanPdfText(wk.weekLabel)} — ${formatReadableMath(wk.focusGoal)}`, {
                width: contentWidth,
              });
            const chapters = Array.isArray(wk.keyChapters)
              ? (wk.keyChapters as unknown[]).map((c) => cleanPdfText(c)).join(', ')
              : '';
            if (chapters) {
              doc.font('Body').fontSize(8.5).fillColor('#374151').text(`Chapitres : ${chapters}`, {
                width: contentWidth - 12,
                indent: 12,
              });
            }
            if (wk.practiceMilestone) {
              doc
                .font('Body')
                .fontSize(8.5)
                .fillColor('#006b58')
                .text(`Objectif pratique : ${formatReadableMath(wk.practiceMilestone)}`, {
                  width: contentWidth - 12,
                  indent: 12,
                });
            }
            doc.moveDown(0.3);
          });
        } else if (artifactType === 'REVISION_SCHEDULE' && Array.isArray(artifact.days)) {
          const days = artifact.days as Array<Record<string, unknown>>;
          days.forEach((d) => {
            ensureSpace(28);
            doc
              .font('BodyBold')
              .fontSize(9)
              .fillColor('#0f172a')
              .text(
                `${cleanPdfText(d.dayLabel)} (${Number(d.durationMinutes) || 45} min) — ${formatReadableMath(d.focusTopic)}`,
                { width: contentWidth }
              );
            if (d.method) {
              doc.font('Body').fontSize(8.5).fillColor('#374151').text(`Méthode : ${formatReadableMath(d.method)}`, {
                width: contentWidth - 12,
                indent: 12,
              });
            }
            doc.moveDown(0.25);
          });
        }
      } else {
        // Plain text / user message
        const bodyText = formatReadableMath(msg.content);
        if (bodyText) {
          ensureSpace(28);
          doc
            .font('Body')
            .fontSize(9.5)
            .fillColor(isUser ? '#111827' : '#1f2937')
            .text(bodyText, {
              width: contentWidth,
              lineGap: 2,
            });
          doc.moveDown(0.4);
        }
      }

      // Subtle divider between messages
      doc.moveDown(0.35);
      ensureSpace(14);
      doc
        .moveTo(doc.page.margins.left, doc.y)
        .lineTo(doc.page.margins.left + contentWidth, doc.y)
        .lineWidth(0.5)
        .strokeColor('#eaedff')
        .stroke();
      doc.moveDown(0.65);
    }

    // Add consistent footers to all pages
    const pageRange = doc.bufferedPageRange();
    for (let i = 0; i < pageRange.count; i += 1) {
      doc.switchToPage(pageRange.start + i);
      const footerY = doc.page.height - 34;
      doc
        .moveTo(doc.page.margins.left, footerY - 6)
        .lineTo(doc.page.margins.left + contentWidth, footerY - 6)
        .lineWidth(0.5)
        .strokeColor('#dde2f1')
        .stroke();
      doc
        .font('Body')
        .fontSize(8)
        .fillColor('#6b7280')
        .text(
          `FAHAMNI AI Tutor · ${cleanPdfText(conversation.subjectName)} · Révision Hors Ligne`,
          doc.page.margins.left,
          footerY,
          { width: contentWidth - 90, lineBreak: false }
        );
      doc
        .font('BodyBold')
        .fontSize(8)
        .fillColor('#464b5a')
        .text(`Page ${i + 1} / ${pageRange.count}`, doc.page.margins.left + contentWidth - 80, footerY, {
          width: 80,
          align: 'right',
          lineBreak: false,
        });
    }

    doc.end();
  });
}
