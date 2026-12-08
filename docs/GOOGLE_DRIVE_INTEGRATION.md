# FAHAMNI — Google Drive External Exam & Solution Storage Integration Guide

This guide explains how to store, manage, and stream official Algerian Baccalaureate (BAC), BEM, and University exam papers and solution documents using **Google Drive** in the FAHAMNI platform.

---

## 1. Overview & Capability Summary

Yes! FAHAMNI fully supports storing exam and solution PDF documents on an **external Google Drive** folder or Google Drive repository.

### Key Capabilities
1. **Direct Google Drive Link Resolution**: FAHAMNI automatically converts any Google Drive share link (`https://drive.google.com/file/d/FILE_ID/view` or `https://drive.google.com/open?id=FILE_ID`) or raw file ID into high-speed direct download streams (`https://drive.google.com/uc?export=download&id=FILE_ID`).
2. **Zero Server Local Disk Requirement**: Exam PDFs (`_sujet.pdf`) and official solution PDFs (`_corrige.pdf`) hosted on Google Drive can be streamed and rendered directly by the web application (`ExamArchiveView` and `SideBySideViewerView`), eliminating local server disk storage needs.
3. **Allowlisted Security**: Google Drive hosts (`drive.google.com`, `docs.google.com`, `drive.usercontent.google.com`, `storage.googleapis.com`) are pre-approved in FAHAMNI's security matrix and CORS policies.
4. **Google Drive Sync CLI Tool (`npm run sync:drive`)**: Automatically resolves Google Drive file IDs, verifies PDF streams, updates `exam_doc/manifest.json`, and links the papers and solutions into PostgreSQL (`exams`, `documents`, and `examSolutions` tables).

---

## 2. Setting Up Your Google Drive Exam Storage Folder

### Step 1: Create or Organize Your Google Drive Folder
1. Create a Google Drive folder (e.g. `FAHAMNI_BAC_Exams_Archive`).
2. Inside your Google Drive folder, upload exam papers (`sujet.pdf`) and official solutions (`corrige.pdf`).
3. Set the Sharing permissions on the folder or files to **"Anyone with the link can view"** (Viewer mode).

### Step 2: Extracting Google Drive Links
You can use any of these link formats in `exam_doc/manifest.json` or CLI tools:
* **File View Link**: `https://drive.google.com/file/d/1A2B3C4D5E6F7G8H9I0J/view`
* **File Open Link**: `https://drive.google.com/open?id=1A2B3C4D5E6F7G8H9I0J`
* **Direct Download Link**: `https://drive.google.com/uc?export=download&id=1A2B3C4D5E6F7G8H9I0J`
* **Raw File ID**: `1A2B3C4D5E6F7G8H9I0J`

---

## 3. Using `manifest.json` with Google Drive Links

In [`exam_doc/manifest.json`](file:///home/faroub/Documents/Projects/Fahamni-/exam_doc/manifest.json), specify the Google Drive links in `examPdfUrl` and `solutionPdfUrl`:

```json
{
  "generatedAt": "2026-12-08T12:00:00.000Z",
  "sourceName": "Google Drive External BAC Archive",
  "exams": [
    {
      "slug": "bac-2024-mathematiques-sciences-experimentales",
      "title": "BAC 2024 — Mathématiques (Sciences Expérimentales)",
      "arabicTitle": "بكالوريا 2024 — الرياضيات (علوم تجريبية)",
      "program": "BAC",
      "year": 2024,
      "sessionLabel": "Session Principale",
      "subject": "Mathématiques",
      "branch": "Sciences Expérimentales",
      "coeff": 7,
      "durationMinutes": 210,
      "source": "Google Drive External Storage",
      "examPdfUrl": "https://drive.google.com/file/d/1A2B3C4D5E6F7G8H9I0J/view",
      "solutionPdfUrl": "https://drive.google.com/file/d/9Z8Y7X6W5V4U3T2S1R0Q/view",
      "visibility": "PUBLIC",
      "topics": ["Analyse & Fonctions", "Suites Numériques", "Probabilités"]
    }
  ]
}
```

---

## 4. Google Drive Sync & Ingestion Commands

```bash
# 1. Resolve Google Drive links in manifest.json and ingest into database
npm run sync:drive

# 2. Sync Google Drive folder and download local fallback PDF copies into exam_doc/
npm run sync:drive -- --download

# 3. Dry-run sync without making database changes
npm run sync:drive -- --dry-run
```

---

## 5. Web App PDF Viewing & Streaming

When a student accesses an exam or solution hosted on Google Drive:
* The web app (`SideBySideViewerView`) fetches the PDF stream via `/api/exams/:slug/pdf` or `/api/documents/:id`.
* The server streams the PDF directly from Google Drive while enforcing PDF security headers (`Content-Security-Policy`, `Cache-Control: no-store`, `Content-Disposition: inline`).
* Students can view and solve the exam paper side-by-side with the official Google Drive solution PDF in real time.
