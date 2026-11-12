import { describe, expect, it } from "vitest";
import {
  bundle,
  checkBody,
  decodeLink,
  encodeLink,
  fileName,
  fromBody,
  parseDocs,
  sameQuery,
  toBody,
  toDoc,
  type QueryBody,
} from "@/lib/querydoc";

const body: QueryBody = {
  filters: [
    { kind: "concept-tree", values: ["Siphonophorae"] },
    { kind: "depth", values: [], min: 200, max: null },
  ],
  vector: { model: "siglip2", text: "a red jelly, 深海" },
  page_size: 500,
};

describe("query documents", () => {
  it("drop builder-only state: ids and expanded descendants", () => {
    const state = fromBody(body);
    state.filters[0].expanded = ["Apolemia"];
    const back = toBody(state.filters, state.vector, state.pageSize);
    expect(back).toEqual({
      filters: [
        { kind: "concept-tree", values: ["Siphonophorae"] },
        { kind: "depth", values: [], min: 200 },
      ],
      vector: { model: "siglip2", text: "a red jelly, 深海" },
      page_size: 500,
    });
    expect(state.filters[0].id).not.toBe(fromBody(body).filters[0].id);
  });

  it("compare by what they ask, not page size or nulls", () => {
    expect(sameQuery(body, { ...body, page_size: 20 })).toBe(true);
    expect(sameQuery(body, { ...body, vector: null })).toBe(false);
  });

  it("round-trip through a link, unicode included", () => {
    const code = encodeLink(body);
    expect(code).toMatch(/^[A-Za-z0-9_-]+$/);
    expect(sameQuery(decodeLink(code), body)).toBe(true);
  });

  it("parse a document, a list, a bundle or a bare body", () => {
    const doc = toDoc("Reds", "notes", body);
    expect(parseDocs(JSON.stringify(doc))[0]).toMatchObject({ name: "Reds", description: "notes" });
    const many = bundle([
      { name: "A", description: "", body },
      { name: "B", description: "", body },
    ]);
    expect(parseDocs(JSON.stringify(many)).map((d) => d.name)).toEqual(["A", "B"]);
    expect(parseDocs(JSON.stringify([body, body]), "file").map((d) => d.name)).toEqual(["file 1", "file 2"]);
    expect(parseDocs(JSON.stringify({ filters: [] }), "x")[0].body.page_size).toBe(2000);
  });

  it("refuse what can't run", () => {
    expect(() => parseDocs("nope")).toThrow("Not JSON");
    expect(() => checkBody({ filters: [{ kind: "made-up", values: [] }] })).toThrow("Unknown filter");
    expect(() => checkBody({ filters: [{ kind: "concept", values: [3] }] })).toThrow("values must be text");
    expect(() => checkBody({ vector: { text: "x" } })).toThrow("needs a model");
    expect(checkBody({ page_size: 999999 }).page_size).toBe(20000);
  });

  it("name files from the query name", () => {
    expect(fileName("Red jellies (Ventana)!")).toBe("red-jellies-ventana.gridview.json");
    expect(fileName("***")).toBe("query.gridview.json");
  });
});
