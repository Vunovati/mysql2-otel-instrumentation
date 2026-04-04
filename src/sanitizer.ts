/** Matches the contrib instrumentation's masking behavior. */
export function defaultMaskingHook(query: string): string {
  return query
    .replace(/\b\d+\b/g, "?")
    .replace(/(["'])(?:(?=(\\?))\2.)*?\1/g, "?");
}

export function getSpanName(query: string): string;
export function getSpanName(query: string | undefined): string | undefined;
export function getSpanName(query: string | undefined): string | undefined {
  if (query == null) return undefined;
  const firstSpace = query.indexOf(" ");
  if (firstSpace !== -1) {
    return query.substring(0, firstSpace);
  }
  return query;
}
