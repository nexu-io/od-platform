function parseLocale(tag: unknown): Intl.Locale | undefined {
  if (typeof tag !== "string") return undefined;
  try {
    return new Intl.Locale(tag);
  } catch {
    // fail-open: invalid tags are skipped during locale negotiation.
    return undefined;
  }
}

export function negotiateLocale<Locale extends string>(
  requested: unknown,
  supported: readonly Locale[],
): Locale | undefined {
  const locale = parseLocale(requested);
  if (!locale) return undefined;
  const exact = locale.toString();
  const { language, script } = locale.maximize();
  let sameLanguage: Locale | undefined;
  let sameScript: Locale | undefined;
  for (const tag of supported) {
    const candidate = parseLocale(tag);
    if (!candidate) continue;
    if (candidate.toString() === exact) return tag;
    const maximized = candidate.maximize();
    if (maximized.language !== language) continue;
    sameLanguage ??= tag;
    if (maximized.script === script) sameScript ??= tag;
  }
  return sameScript ?? sameLanguage;
}
