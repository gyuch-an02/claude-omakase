// The kinds of work a person can choose from, in their language.
import { plainTitle as catalogTitle, workGroups, type WorkGroup } from "../role-picks.js";

// Labels and titles are written "English · 한국어".
const inLanguage = (text: string, korean: boolean): string => {
  const [english, hangul] = text.split(" · ");
  return (korean && hangul) || english!;
};

export const works = (korean: boolean): WorkGroup[] => workGroups().map((g) => ({ ...g, label: inLanguage(g.label, korean) }));

/** Plain title for a catalog id whose own name says little ("docx"). */
export function plainTitle(id: string, korean: boolean): string | undefined {
  const title = catalogTitle(id);
  return title && inLanguage(title, korean);
}
