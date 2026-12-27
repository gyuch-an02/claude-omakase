// Types for hooks/retrieval.mjs, so the TypeScript side can import the same pure-JS module the .mjs hooks use.

export interface RankableEntry {
  id: string;
  name: string;
  description: string;
  search_terms?: string[];
}

export const STOPWORDS: Set<string>;
export const MAX_PROMPT_CHARS: number;
export function pickForWork<T extends RankableEntry & { titles?: string[] }>(
  entries: T[],
  prompt: string
): Array<{ entry: T; size: number; reasons: string[] }>;
