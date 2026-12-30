import type { IngestQueueMessage, MacroSource } from "../types";

export const ALLOWED_INGEST_JOBS: IngestQueueMessage["job"][] = [
  "INGEST_SEC",
  "INGEST_MACRO",
  "BACKUP_DB",
  "RECOMPUTE_DERIVED"
];

export const MACRO_SOURCES: MacroSource[] = ["BLS", "EIA", "ECB", "FRB", "BEA"];
