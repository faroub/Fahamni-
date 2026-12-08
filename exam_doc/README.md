# FAHAMNI Algerian Exam Documents Directory (`exam_doc/`)

This directory stores official downloaded examination papers (`_sujet.pdf`), official solution sheets (`_corrige.pdf`), and their structured metadata manifest (`manifest.json`) organized into **exactly 3 top-level program folders**:

1. **`bac/`** — Algerian Baccalaureate Exams & Solutions (2008–2026)
2. **`bem/`** — Brevet d'Enseignement Moyen Exams & Solutions (2011–2026)
3. **`university/`** — LMD & Higher Education Exams & Solutions (2024–2026)

---

## Directory Layout

```
exam_doc/
├── manifest.json
├── README.md
├── bac/
│   ├── 2024/
│   │   ├── mathematiques/
│   │   │   ├── bac_2024_mathematiques_mathematiques_sujet.pdf
│   │   │   └── bac_2024_mathematiques_mathematiques_corrige.pdf
│   │   └── sciences-experimentales/
│   │       ├── bac_2024_physique-chimie_sciences-experimentales_sujet.pdf
│   │       └── bac_2024_physique-chimie_sciences-experimentales_corrige.pdf
│   └── 2023/
│       ...
├── bem/
│   ├── 2024/
│   │   ├── bem_2024_mathematiques_sujet.pdf
│   │   └── bem_2024_mathematiques_corrige.pdf
│   └── 2023/
│       ...
└── university/
    └── 2024/
        └── mathematiques-informatique-lmd/
            ├── univ_2024_p1_sujet.pdf
            └── univ_2024_p1_corrige.pdf
```

---

## CLI Commands

### 1. Scrape & Download Exams Across All Programs
```bash
# Scrape BAC, BEM, and University exams
npm run scrape:bac

# Scrape specific BAC years with limit
npm run scrape:bac -- --years=2020,2021,2022,2023,2024 --limit=75
```

### 2. Ingest `exam_doc/` Manifest & PDFs into Database
```bash
# Ingest into active database
npm run ingest:bac

# Dry-run mode (preview without database changes)
npm run ingest:bac -- --dry-run
```

### 3. Sync External Google Drive Storage
```bash
# Sync with external Google Drive folder ID
npm run sync:drive -- --folderId=1KHZ-BpFhEPJOmC_bGryCgkzi6P1swXYr
```
