export function serviceEndpoint(
  prefix: string | undefined,
  path: string,
  isInAppPath: (value: unknown) => value is string,
) {
  if (!prefix || !isInAppPath(prefix) || /[?#]/.test(prefix)) return;
  return `${prefix.replace(/\/+$/u, "")}/${path}`;
}
