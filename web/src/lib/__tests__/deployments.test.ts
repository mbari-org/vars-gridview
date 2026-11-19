import { describe, expect, it } from "vitest";
import { deploymentKey, remember, sameVectors, vectorsFor } from "@/lib/deployments";

const DEFAULTS = { qdrant_url: "http://q:6333", qdrant_collection: "vars", embeddings_url: "http://e:5000" };
const TEST = { qdrant_url: "http://t:6333/", qdrant_collection: " test ", embeddings_url: "" };

describe("deployments", () => {
  it("keys Raziel URLs loosely", () => {
    expect(deploymentKey(" HTTPS://Gehenna/config/ ")).toBe("https://gehenna/config");
  });

  it("remembers a choice per deployment, and forgets one equal to the server's", () => {
    let kept = remember({}, "https://gehenna/config", TEST, DEFAULTS);
    expect(vectorsFor(kept, "https://Gehenna/config/", DEFAULTS)).toEqual({
      qdrant_url: "http://t:6333",
      qdrant_collection: "test",
      embeddings_url: "",
    });
    expect(vectorsFor(kept, "https://m3/config", DEFAULTS)).toEqual(DEFAULTS);

    kept = remember(kept, "https://gehenna/config", { ...DEFAULTS, qdrant_url: "http://q:6333/" }, DEFAULTS);
    expect(kept).toEqual({});
  });

  it("compares choices ignoring spacing and trailing slashes", () => {
    expect(sameVectors(DEFAULTS, { ...DEFAULTS, embeddings_url: " http://e:5000/" })).toBe(true);
    expect(sameVectors(DEFAULTS, TEST)).toBe(false);
  });
});
