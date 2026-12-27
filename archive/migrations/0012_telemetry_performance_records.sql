-- Migration 0012: Telemetry Performance Records & Web Vitals Ingestion
CREATE TABLE IF NOT EXISTS "telemetry_performance_records" (
	"id" serial PRIMARY KEY NOT NULL,
	"metric_name" text NOT NULL,
	"metric_value" double precision NOT NULL,
	"rating" text NOT NULL,
	"route_id" text,
	"client_timestamp" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "telemetry_valid_metric_name" CHECK ("telemetry_performance_records"."metric_name" IN ('LCP', 'FCP', 'CLS', 'FID', 'INP', 'TTFB', 'RouteLoad', 'PdfRender')),
	CONSTRAINT "telemetry_valid_rating" CHECK ("telemetry_performance_records"."rating" IN ('good', 'needs-improvement', 'poor')),
	CONSTRAINT "telemetry_value_non_negative" CHECK ("telemetry_performance_records"."metric_value" >= 0)
);

CREATE INDEX IF NOT EXISTS "telemetry_metric_name_idx" ON "telemetry_performance_records" USING btree ("metric_name");
CREATE INDEX IF NOT EXISTS "telemetry_route_id_idx" ON "telemetry_performance_records" USING btree ("route_id");
CREATE INDEX IF NOT EXISTS "telemetry_created_at_idx" ON "telemetry_performance_records" USING btree ("created_at");
