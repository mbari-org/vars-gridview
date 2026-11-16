// Cached reference lists from the knowledge base and Vampire Squid, so
// autocomplete and pickers don't hit the services on every use.

import { M3Error, type M3 } from "./m3";

export class KnowledgeBaseService {
  private conceptNames: Map<string, string | null> | null = null;
  private partNames: string[] | null = null;
  private sequenceNames: string[] | null = null;

  constructor(private readonly m3: Pick<M3, "kb" | "vampireSquid">) {}

  /** Every concept name, mapped to its canonical name once looked up. */
  async getConcepts(): Promise<Map<string, string | null>> {
    this.conceptNames ??= new Map((await this.m3.kb.concepts()).map((name) => [name, null]));
    return this.conceptNames;
  }

  /** The canonical name of *concept* (resolving aliases), or null if unknown. */
  async getConceptName(concept: string): Promise<string | null> {
    const concepts = await this.getConcepts();
    if (concepts.get(concept) == null) {
      let name: string | null = null;
      try {
        name = ((await this.m3.kb.concept<{ name?: string }>(concept))?.name as string | undefined) ?? null;
      } catch (error) {
        if (!(error instanceof M3Error) || error.status === 0) throw error;
      }
      concepts.set(concept, name);
    }
    return concepts.get(concept) ?? null;
  }

  /** Taxa under *concept*, itself included; empty if the KB doesn't know it. */
  async getDescendants(concept: string): Promise<string[]> {
    try {
      return (await this.m3.kb.taxa(concept)).map((t) => t.name);
    } catch (error) {
      if (error instanceof M3Error && error.status === 404) return [];
      throw error;
    }
  }

  /** Organism part names. */
  async getParts(): Promise<string[]> {
    this.partNames ??= (await this.m3.kb.taxa("organism part")).map((t) => t.name);
    return this.partNames;
  }

  async getVideoSequenceNames(): Promise<string[]> {
    this.sequenceNames ??= await this.m3.vampireSquid.sequenceNames();
    return this.sequenceNames;
  }

  /** Forget everything (on sign-in again). */
  invalidate(): void {
    this.conceptNames = this.partNames = this.sequenceNames = null;
  }
}
