/** Separa "Guerras Secretas 01 (2015)" em série e número. */
export function parseSeries(title: string): { series: string; issue: number | null } {
  const clean = title.replace(/[([{][^)\]}]*[)\]}]/g, ' ').replace(/\s+/g, ' ').trim();
  const m = clean.match(
    /^(.+?)[\s\-–,:#]*(?:n[ºo°.]?\s*|#|vol\.?\s*|ed\.?\s*)?(\d{1,4})(?:\s+(?:19|20)\d\d)?(?:\s*(?:de|of|\/)\s*\d+)?(?:\s.*)?$/i,
  );
  if (!m) return { series: clean || title, issue: null };
  return { series: m[1].replace(/[\s\-–,:#]+$/, ''), issue: Number(m[2]) };
}

export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();

export const seriesKey = (title: string) => fold(parseSeries(title).series);
