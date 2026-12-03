/**
 * In-app paths: every path a product hands the shell to navigate to later (`chrome@1`
 * `navigate.to` and `back.fallback`, every `returnTo`). The shell must not be talked into
 * leaving the app, so it accepts only paths `isInAppPath()` accepts.
 */

/**
 * True for a path inside the app: it starts with a single `/`; it has no backslash,
 * whitespace or control character (browsers drop or rewrite those, turning `/\evil.example`
 * into `//evil.example`); and its path part has no empty (`//`) or dot (`.`, `..`) segments,
 * so normalising it cannot produce `//host`. A query and a hash may follow.
 * `/explore?tab=new#top` passes; `//evil.example/x`, `/\evil.example`, `https://x` do not.
 */
export function isInAppPath(value: unknown): value is string {
  if (typeof value !== "string" || !value.startsWith("/")) return false;
  for (const char of value) {
    const code = char.codePointAt(0) ?? 0;
    if (code <= 0x20 || code === 0x7f || char === "\\" || /\s/u.test(char)) return false;
  }
  const path = value.split(/[?#]/, 1)[0] ?? "";
  if (path === "/") return true;
  return path
    .slice(1)
    .split("/")
    .every((segment, index, segments) =>
      segment === ""
        ? index === segments.length - 1 && index > 0
        : segment !== "." && segment !== "..",
    );
}
