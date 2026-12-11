import type { Listing } from './types';

export const EMBEDDING_DIMS = 1536;

export function cosine(a: number[], b: number[]): number {
  let dot = 0;
  let na = 0;
  let nb = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    dot += a[i]! * b[i]!;
    na += a[i]! * a[i]!;
    nb += b[i]! * b[i]!;
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

/** The text that represents a listing for semantic search. */
export function listingEmbeddingText(
  l: Pick<
    Listing,
    | 'address'
    | 'neighborhood'
    | 'city'
    | 'property_type'
    | 'listing_type'
    | 'beds'
    | 'baths'
    | 'price'
    | 'amenities'
    | 'description'
    | 'pet_policy'
    | 'parking'
  >,
): string {
  return [
    `${l.property_type} for ${l.listing_type} at ${l.address}, ${l.neighborhood ?? ''} ${l.city ?? ''}`,
    `${l.beds ?? '?'} bed ${l.baths ?? '?'} bath, price ${l.price}`,
    l.amenities.length ? `Amenities: ${l.amenities.join(', ')}` : '',
    l.parking ? `Parking: ${l.parking}` : '',
    l.pet_policy ? `Pets: ${l.pet_policy}` : '',
    l.description ?? '',
  ]
    .filter(Boolean)
    .join('\n');
}

export interface Embedder {
  embed(text: string): Promise<number[]>;
  readonly mock: boolean;
}

/** Deterministic hashed bag-of-words embedding (synchronous). Used in mock mode and for seed data. */
export function hashEmbedding(text: string): number[] {
  const v = new Array<number>(EMBEDDING_DIMS).fill(0);
  for (const t of text.toLowerCase().match(/[a-z0-9]+/g) ?? []) {
    if (t.length < 3) continue;
    let h = 2166136261;
    for (let i = 0; i < t.length; i++) {
      h ^= t.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    v[Math.abs(h) % EMBEDDING_DIMS]! += 1;
  }
  return v;
}

export class MockEmbedder implements Embedder {
  readonly mock = true;
  async embed(text: string): Promise<number[]> {
    return hashEmbedding(text);
  }
}

export class OpenAIEmbedder implements Embedder {
  readonly mock = false;
  constructor(
    private apiKey: string,
    private model: string,
  ) {}
  async embed(text: string): Promise<number[]> {
    const res = await fetch('https://api.openai.com/v1/embeddings', {
      method: 'POST',
      headers: { Authorization: `Bearer ${this.apiKey}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ model: this.model, input: text, dimensions: EMBEDDING_DIMS }),
    });
    if (!res.ok) throw new Error(`Embeddings API ${res.status}: ${await res.text()}`);
    const json = (await res.json()) as { data: { embedding: number[] }[] };
    return json.data[0]!.embedding;
  }
}
