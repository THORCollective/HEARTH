export type HuntCategory = "Flames" | "Embers" | "Alchemy";
export type HuntSeverity =
  | "critical"
  | "high"
  | "medium"
  | "low"
  | "informational";
export type HuntStatus = "current" | "stale" | "retired";
/** Mirrors DATA_SOURCE_CATEGORIES in scripts/hunt_schema.py. */
export type DataSourceCategoryId =
  | "endpoint"
  | "windows"
  | "network"
  | "cloud"
  | "identity"
  | "email"
  | "web_proxy"
  | "application"
  | "macos"
  | "appliance";

/** Mirrors VALIDATION_STATUSES in scripts/hunt_schema.py. */
export type ValidationStatus = "validated" | "untested";

/** Result of replaying the hunt's Sigma rule against recorded attack data. */
export interface HuntValidation {
  status: ValidationStatus;
  /** ISO date the replay last ran. */
  date: string;
  /** Repo path of the Sigma rule, e.g. validation/H560.yml. Set when validated. */
  rule?: string;
}

export interface DetectionQuery {
  platform: string;
  description?: string;
  query: string;
}

export interface Hunt {
  id: string;
  category: HuntCategory;
  title: string;
  tactic: string;
  notes: string;
  tags: string[];
  techniques?: string[];
  severity?: HuntSeverity;
  status?: HuntStatus;
  related_hunt_ids?: string[];
  required_data_sources?: string[];
  /** Every telemetry category useful for running this hunt; holding any
   *  one of them is enough to run at least part of it. */
  data_source_categories?: DataSourceCategoryId[];
  detection_queries?: DetectionQuery[];
  false_positive_notes?: string;
  validation?: HuntValidation;
  submitter: { name: string; link: string };
  why: string;
  references: string;
  file_path: string;
  /** ISO 8601 date the hunt first landed in git; may be absent on older data. */
  created?: string;
}
