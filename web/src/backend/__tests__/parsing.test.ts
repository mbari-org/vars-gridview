// Ports tests/test_query_rows.py, test_query_constraints.py,
// test_depth_range_result.py and test_skips.py, plus the value helpers.

import { describe, expect, it } from "vitest";
import { toConstraints } from "@/lib/filters";
import { buildRequest, mergeConstraints, toWire } from "../query";
import { parseRow, QUERY_SELECT_COLUMNS, RowError } from "../rows";
import { repairBox } from "../skips";
import { formatIso, getTimestamp, parseIso } from "../time";
import { parseTsv } from "../tsv";
import { asNumber, parseUuid, pyRound } from "../values";

const HEADERS = [...QUERY_SELECT_COLUMNS];

function cells(overrides: Partial<Record<(typeof QUERY_SELECT_COLUMNS)[number], string>> = {}): string[] {
  const base: Record<string, string> = {
    video_reference_uuid: "11111111-1111-1111-1111-111111111111",
    imaged_moment_uuid: "22222222-2222-2222-2222-222222222222",
    observation_uuid: "33333333-3333-3333-3333-333333333333",
    association_uuid: "44444444-4444-4444-4444-444444444444",
    image_reference_uuid: "",
    video_sequence_name: "seq-a",
    chief_scientist: "null",
    camera_platform: "Ventana",
    dive_number: "2916",
    video_start_timestamp: "2024-01-02T03:04:05Z",
    video_container: "video/mp4",
    video_uri: "https://example/video.mp4",
    video_width: "1920",
    video_height: "1080",
    index_elapsed_time_millis: "1234",
    index_recorded_timestamp: "2024-01-02T03:04:06Z",
    index_timecode: "00:00:01:00",
    image_url: "https://example/image.jpg",
    image_format: "image/jpeg",
    observer: "observer-a",
    concept: "Some concept",
    link_name: "bounding box",
    to_concept: "self",
    link_value: '{"x":1,"y":2,"width":3,"height":4}',
    depth_meters: "1000.1",
    latitude: "36.7",
    longitude: "-122.0",
    oxygen_ml_per_l: "2.1",
    pressure_dbar: "100.5",
    salinity: "34.2",
    temperature_celsius: "7.8",
    light_transmission: "0.4",
    observation_group: "group-a",
    ...overrides,
  };
  return HEADERS.map((h) => base[h]);
}

describe("parseTsv", () => {
  it("splits the header from non-empty rows", () => {
    expect(parseTsv("a\tb\n1\t2\n\n3\t\n")).toEqual({ header: ["a", "b"], rows: [["1", "2"], ["3", ""]] });
  });
});

describe("parseRow", () => {
  it("parses representative TSV data", () => {
    const row = parseRow(HEADERS, cells());
    expect(row.video_reference_uuid).toBe("11111111-1111-1111-1111-111111111111");
    expect(row.image_reference_uuid).toBeNull();
    expect(row.chief_scientist).toBeNull();
    expect(row.video_width).toBe(1920);
    expect(row.video_height).toBe(1080);
    expect(row.index_elapsed_time_millis).toBe(1234);
    expect(row.video_start_timestamp).toBe(parseIso("2024-01-02T03:04:05Z"));
    expect(row.index_recorded_timestamp).not.toBeNull();
    expect(row.link_name).toBe("bounding box");
    expect(row.depth_meters).toBe(1000.1);
  });

  it("rejects an invalid UUID", () => {
    expect(() => parseRow(HEADERS, cells({ video_reference_uuid: "not-a-uuid" }))).toThrow(RowError);
  });

  it("rejects missing columns", () => {
    const h = HEADERS.slice(0, 3);
    expect(() => parseRow(h, cells().slice(0, 3))).toThrow(/Field required/);
  });

  it("normalizes null-like tokens and whitespace", () => {
    const row = parseRow(
      HEADERS,
      cells({ image_reference_uuid: "  NULL  ", chief_scientist: "  ", video_start_timestamp: " null ", index_recorded_timestamp: "" }),
    );
    expect(row.image_reference_uuid).toBeNull();
    expect(row.chief_scientist).toBeNull();
    expect(row.video_start_timestamp).toBeNull();
    expect(row.index_recorded_timestamp).toBeNull();
  });

  it("rejects an invalid timestamp", () => {
    expect(() => parseRow(HEADERS, cells({ video_start_timestamp: "not-a-timestamp" }))).toThrow(
      "Invalid video_start_timestamp",
    );
  });

  it("rejects a header/row length mismatch", () => {
    expect(() => parseRow(HEADERS.slice(0, 2), ["11111111-1111-1111-1111-111111111111"])).toThrow(
      "Header/row length mismatch",
    );
  });

  it("rejects an invalid number", () => {
    expect(() => parseRow(HEADERS, cells({ video_width: "not-a-number" }))).toThrow(/video_width/);
    expect(() => parseRow(HEADERS, cells({ video_width: "19.5" }))).toThrow(/video_width/);
  });

  it("lowercases UUIDs and ignores extra columns", () => {
    const row = parseRow([...HEADERS, "extra"], [...cells({ association_uuid: "44444444-4444-4444-4444-44444444444A" }), "x"]);
    expect(row.association_uuid).toBe("44444444-4444-4444-4444-44444444444a");
  });
});

describe("query constraints", () => {
  it("serializes depth constraints without unset keys", () => {
    expect(toWire({ column: "depth_meters", min: 100 })).toEqual({ column: "depth_meters", min: 100 });
    expect(toWire({ column: "depth_meters", max: 2500 })).toEqual({ column: "depth_meters", max: 2500 });
    expect(toWire({ column: "depth_meters", minmax: [100, 2500] })).toEqual({ column: "depth_meters", minmax: [100, 2500] });
    expect(toWire({ column: "depth_meters", min: 100, max: null, equals: null })).toEqual({ column: "depth_meters", min: 100 });
  });

  it("serializes like and notlike", () => {
    expect(toWire({ column: "link_value", like: '%"verifier":%' })).toEqual({ column: "link_value", like: '%"verifier":%' });
    expect(toWire({ column: "link_value", notlike: '%"verifier":%' })).toEqual({ column: "link_value", notlike: '%"verifier":%' });
    expect(toWire({ column: "link_value", notlike: null })).toEqual({ column: "link_value" });
  });

  it("merges equality constraints per column and keeps the rest", () => {
    const merged = mergeConstraints([
      { column: "concept", equals: "A" },
      { column: "depth_meters", min: 5 },
      { column: "concept", in: ["B", "A"] },
      { column: "observer", equals: "x" },
      { column: "observer", in: ["x"] },
      { column: "concept", like: "N%" },
    ]);
    expect(merged).toEqual([
      { column: "concept", like: "N%" },
      { column: "concept", in: ["A", "B"] },
      { column: "depth_meters", min: 5 },
      { column: "observer", equals: "x" },
    ]);
  });

  it("builds the localization query", () => {
    const request = buildRequest([{ column: "concept", in: ["Aegina"] }], 10, 20);
    expect(request).toEqual({
      select: [...QUERY_SELECT_COLUMNS],
      where: [
        { column: "link_name", equals: "bounding box" },
        { column: "concept", equals: "Aegina" },
      ],
      orderBy: ["index_recorded_timestamp"],
      limit: 10,
      offset: 20,
    });
  });
});

// tests/test_depth_range_result.py tested the Qt dialog; the web app's depth
// filter takes its place, checked through to the wire format.
describe("depth range filter", () => {
  const depth = (min: number | null, max: number | null) =>
    toConstraints({ id: "1", kind: "depth", values: [], min, max }).map((c) => toWire(c));

  it("uses minmax for both ends, min or max for one, nothing for neither", () => {
    expect(depth(100, 2500)).toEqual([{ column: "depth_meters", minmax: [100, 2500] }]);
    expect(depth(100, null)).toEqual([{ column: "depth_meters", min: 100 }]);
    expect(depth(null, 2500)).toEqual([{ column: "depth_meters", max: 2500 }]);
    expect(depth(null, null)).toEqual([]);
    expect(depth(0, 100)).toEqual([{ column: "depth_meters", minmax: [0, 100] }]);
  });
});

describe("repairBox", () => {
  it.each([
    [{ x: -5, y: 3, width: 20, height: 10 }, [0, 3, 15, 10]],
    [{ x: 1.4, y: 2.6, width: 9.5, height: 4 }, [1, 3, 10, 4]],
    [{ x: 4, y: -2.2, width: "7", height: 6 }, [4, 0, 7, 4]],
  ])("rounds and clips %j", (box, fixed) => {
    const out = repairBox(JSON.stringify({ ...box, verifier: "kevin" }))!;
    expect([out.x, out.y, out.width, out.height]).toEqual(fixed);
    expect(out.verifier).toBe("kevin");
  });

  it.each([
    "not json",
    JSON.stringify({ x: 1, y: 1, width: 5 }),
    JSON.stringify({ x: -20, y: 0, width: 10, height: 5 }),
    JSON.stringify({ x: 1, y: 1, width: 5, height: 5 }),
    JSON.stringify({ x: "a", y: 1, width: 5, height: 5 }),
    null,
  ])("leaves %s alone", (linkValue) => {
    expect(repairBox(linkValue)).toBeNull();
  });
});

describe("values and time", () => {
  it("rounds half to even like Python", () => {
    expect([0.5, 1.5, 2.5, -0.5, -1.5, 2.6, -2.2].map(pyRound)).toEqual([0, 2, 2, 0, -2, 3, -2]);
  });

  it("parses UUIDs in Python's forms", () => {
    expect(parseUuid("{4444444444444444444444444444444A}")).toBe("44444444-4444-4444-4444-44444444444a");
    expect(() => parseUuid("nope")).toThrow();
  });

  it("reads identity numbers", () => {
    expect([" 7 ", "+3", "x", null, "1.5"].map(asNumber)).toEqual([7, 3, null, null, null]);
  });

  it("parses and formats ISO 8601 with microseconds and offsets", () => {
    expect(formatIso(parseIso("2024-01-01T00:00:05Z"))).toBe("2024-01-01T00:00:05Z");
    expect(formatIso(parseIso("2024-01-01T00:00:05.123Z"))).toBe("2024-01-01T00:00:05.123000Z");
    expect(formatIso(parseIso("2024-01-01 00:00:05.5-07:00"))).toBe("2024-01-01T07:00:05.500000Z");
    expect(formatIso(parseIso("2024-01-01"))).toBe("2024-01-01T00:00:00Z");
    expect(() => parseIso("2024-02-30T00:00:00Z")).toThrow();
  });

  it("works out timestamps from elapsed time or timecode", () => {
    const start = parseIso("2024-01-01T00:00:00Z");
    expect(getTimestamp(start, null, 1500)).toBe(start + 1_500_000);
    expect(getTimestamp(start, null, null, "01:02:03:10")).toBe(start + 3723_000_000);
    expect(getTimestamp(start, 42)).toBe(42);
    expect(getTimestamp(null, null, 5)).toBeNull();
    expect(getTimestamp(start, null, null, "bad")).toBeNull();
  });
});
