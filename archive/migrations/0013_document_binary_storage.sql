-- Migration 0013: Persist PDF binary payloads in PostgreSQL/Neon for stateless & serverless deployments
ALTER TABLE "documents" ADD COLUMN IF NOT EXISTS "pdf_data" bytea;
