# FAHAMNI — Algerian BAC Exam Scraping & Database Ingestion Guide

This document details the automated pipeline for scraping, downloading, sanitizing, and ingesting official Algerian Baccalaureate (BAC) examination papers and ministry solutions into the FAHAMNI platform database.

---

## 1. Overview & Architecture

The FAHAMNI platform relies on official Algerian ONEC BAC exam papers and official solutions to power:
1. **Exam Archive (`ExamArchiveView`)**: Interactive catalog filtering by program, year, stream/branch, and subject.
2. **Side-by-Side PDF Viewer (`SideBySideViewerView`)**: Dual-pane display showing the official exam Sujet on the left and official Corrigé solution on the right.
3. **AI Tutor Integration (`AITutorView`)**: Cross-referencing exam prompts with authoritative ONEC barèmes.

---

## 2. Scraping & Downloading (`npm run scrape:bac`)

The scraper script ([`scripts/scrape-algeria-bac-exams.ts`](file:///home/faroub/Documents/Projects/Fahamni-/scripts/scrape-algeria-bac-exams.ts)):
1. Fetches official yearly BAC archives from public Algerian educational repositories (such as `ency-education.com`).
2. Extracts pairs of Sujet (Exam) and Corrigé (Solution) PDF documents across all 6 main Baccalaureate branches:
   - `Sciences Expérimentales`
   - `Mathématiques`
   - `Techniques Mathématiques`
   - `Gestion et Économie`
   - `Lettres et Philosophie`
   - `Langues Étrangères`
3. Downloads the PDF binaries into [`exam_doc/`](file:///home/faroub/Documents/Projects/Fahamni-/exam_doc/) organized by year and branch slug.
4. Sanitizes PDF streams (`sanitizeActivePdfBuffer`) to strip potential active content or annotation triggers before storage.
5. Generates the structured [`exam_doc/manifest.json`](file:///home/faroub/Documents/Projects/Fahamni-/exam_doc/manifest.json) manifest file.

### CLI Usage

```bash
# Default run (downloads BAC 2022-2025 papers)
npm run scrape:bac

# Target specific years and set a limit on papers per year
npm run scrape:bac -- --years=2024,2025 --limit=20
```

---

## 3. Database Ingestion (`npm run ingest:bac`)

The ingestion engine ([`scripts/ingest-exam-docs.ts`](file:///home/faroub/Documents/Projects/Fahamni-/scripts/ingest-exam-docs.ts)):
1. Reads `exam_doc/manifest.json`.
2. Resolves or creates the required academic taxonomy (`subjects`, `branches`, `educationLevels`).
3. Creates or updates the `exams` table row with publication status `PUBLISHED` and verification status `VERIFIED`.
4. Converts `_sujet.pdf` to Base64 and executes `uploadAndLinkExamPdf` with target `ORIGINAL_EXAM` to link `exams.originalDocumentId`.
5. Converts `_corrige.pdf` to Base64 and executes `uploadAndLinkExamPdf` with target `OFFICIAL_SOLUTION` to link `examSolutions.solutionDocumentId` with `isOfficial = true`.

### CLI Usage (Local PostgreSQL or Neon `neon.tech`)

```bash
# If using Neon (neon.tech), configure DATABASE_URL (pooled) and DATABASE_URL_UNPOOLED (direct) in .env,
# then apply SQL migrations before ingesting exam documents:
npm run db:migrate

# Ingest all exam_doc papers (metadata + PDF binaries stored in PostgreSQL/Neon)
npm run ingest:bac

# Preview manifest without making database changes
npm run ingest:bac -- --dry-run
```

