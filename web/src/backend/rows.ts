// Typed rows of the localization query (QUERY_SELECT_COLUMNS).

import { parseIso, type Micros } from "./time";
import { parseInteger, parseNumber, parseUuid } from "./values";

export const QUERY_SELECT_COLUMNS = [
  "video_reference_uuid",
  "imaged_moment_uuid",
  "observation_uuid",
  "association_uuid",
  "image_reference_uuid",
  "video_sequence_name",
  "chief_scientist",
  "camera_platform",
  "dive_number",
  "video_start_timestamp",
  "video_container",
  "video_uri",
  "video_width",
  "video_height",
  "index_elapsed_time_millis",
  "index_recorded_timestamp",
  "index_timecode",
  "image_url",
  "image_format",
  "observer",
  "concept",
  "link_name",
  "to_concept",
  "link_value",
  "depth_meters",
  "latitude",
  "longitude",
  "oxygen_ml_per_l",
  "pressure_dbar",
  "salinity",
  "temperature_celsius",
  "light_transmission",
  "observation_group",
] as const;

/** One query row. UUIDs are canonical lowercase; timestamps are UTC micros. */
export interface Row {
  video_reference_uuid: string;
  imaged_moment_uuid: string;
  observation_uuid: string;
  association_uuid: string;
  image_reference_uuid: string | null;

  video_sequence_name: string | null;
  chief_scientist: string | null;
  camera_platform: string | null;
  dive_number: string | null;

  video_start_timestamp: Micros | null;
  video_container: string | null;
  video_uri: string | null;
  video_width: number | null;
  video_height: number | null;

  index_elapsed_time_millis: number | null;
  index_recorded_timestamp: Micros | null;
  index_timecode: string | null;

  image_url: string | null;
  image_format: string | null;

  observer: string | null;
  concept: string | null;
  observation_group: string | null;

  link_name: string | null;
  to_concept: string | null;
  link_value: string | null;

  depth_meters: number | null;
  latitude: number | null;
  longitude: number | null;
  oxygen_ml_per_l: number | null;
  pressure_dbar: number | null;
  salinity: number | null;
  temperature_celsius: number | null;
  light_transmission: number | null;
}

type Kind = "uuid" | "uuid?" | "str?" | "int?" | "float?" | "time?";

const FIELDS: Record<keyof Row, Kind> = {
  video_reference_uuid: "uuid",
  imaged_moment_uuid: "uuid",
  observation_uuid: "uuid",
  association_uuid: "uuid",
  image_reference_uuid: "uuid?",
  video_sequence_name: "str?",
  chief_scientist: "str?",
  camera_platform: "str?",
  dive_number: "str?",
  video_start_timestamp: "time?",
  video_container: "str?",
  video_uri: "str?",
  video_width: "int?",
  video_height: "int?",
  index_elapsed_time_millis: "int?",
  index_recorded_timestamp: "time?",
  index_timecode: "str?",
  image_url: "str?",
  image_format: "str?",
  observer: "str?",
  concept: "str?",
  observation_group: "str?",
  link_name: "str?",
  to_concept: "str?",
  link_value: "str?",
  depth_meters: "float?",
  latitude: "float?",
  longitude: "float?",
  oxygen_ml_per_l: "float?",
  pressure_dbar: "float?",
  salinity: "float?",
  temperature_celsius: "float?",
  light_transmission: "float?",
};

/** A row that could not be read; *field* names the column at fault. */
export class RowError extends Error {
  constructor(
    readonly field: string | null,
    readonly reason: string,
  ) {
    super(field ? `${field}: ${reason}` : reason);
  }
}

/** Blank and "null" cells are missing values; others are trimmed. */
function normalize(value: string): string | null {
  const trimmed = value.trim();
  return trimmed === "" || trimmed.toLowerCase() === "null" ? null : trimmed;
}

function convert(field: string, kind: Kind, value: string | null): unknown {
  if (value === null) {
    if (kind === "uuid") throw new RowError(field, "Input should be a valid UUID");
    return null;
  }
  try {
    switch (kind) {
      case "uuid":
      case "uuid?":
        return parseUuid(value);
      case "int?":
        return parseInteger(value);
      case "float?":
        return parseNumber(value);
      case "time?":
        return parseIso(value);
      default:
        return value;
    }
  } catch (error) {
    if (kind === "time?") throw new RowError(null, `Invalid ${field}: ${value}`);
    throw new RowError(field, (error as Error).message);
  }
}

/**
 * Parse one TSV row. Every Row column must be present (extra ones are
 * ignored).
 *
 * @throws RowError if a column is missing or a value does not parse.
 */
export function parseRow(headers: string[], row: string[]): Row {
  if (headers.length !== row.length) {
    throw new RowError(null, `Header/row length mismatch: ${headers.length} headers, ${row.length} values`);
  }
  const values = new Map<string, string | null>();
  headers.forEach((h, i) => values.set(h, normalize(row[i])));
  const out: Record<string, unknown> = {};
  // Timestamps first, as the Python parser checks them before the rest.
  const fields = (Object.entries(FIELDS) as [keyof Row, Kind][]).sort(
    ([, a], [, b]) => Number(b === "time?") - Number(a === "time?"),
  );
  for (const [field, kind] of fields) {
    if (!values.has(field)) throw new RowError(field, "Field required");
    out[field] = convert(field, kind, values.get(field) ?? null);
  }
  return out as unknown as Row;
}
