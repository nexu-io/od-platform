import type { LegacyStorageKey } from "@opendesignai/contracts";

export const MOTION_LOCALE_KEY = "motion.studio.locale";
export const LEGACY_THEME_KEY = "hf-studio-ui-preferences";

export const SHELL_LEGACY_KEYS: readonly LegacyStorageKey[] = [
  {
    key: "campaign.black_friday_2026.dismissedOn",
    legacy: "openmotion.black-friday-banner.dismissed-on",
  },
  {
    key: "campaign.black_friday_2026.modalSeen",
    legacy: "od_bf_magi2_modal_seen",
    area: "session",
  },
  { key: "device-id", legacy: "openmotion:tracking:device_id" },
  { key: "locale", legacy: MOTION_LOCALE_KEY },
  { key: "theme", legacy: LEGACY_THEME_KEY },
  { key: "auth.pending-intent", legacy: "openmotion.auth.pending-draft.v1", area: "session" },
  { key: "auth.home-draft", legacy: "motion.home.draft.v1" },
  { key: "auth.studio-drafts", legacy: "openmotion.studio.drafts.v1", area: "session" },
  { key: "auth.had-session", legacy: "openmotion.auth.had-session.v1", area: "session" },
  { key: "auth.one-tap-suppress-once", legacy: "od_onetap_suppressed_once", area: "session" },
  { key: "auth.logout-sync", legacy: "om_onetap_logout_sync" },
  { key: "auth.one-tap-attribution", legacy: "om_onetap_attribution_v1" },
  { key: "auth.silent-opt-out", legacy: "om_od_silent_signin_opt_out" },
];

export interface LegacyValue {
  key: string;
  readOnly?: boolean;
  read(raw: string): string | null;
  merge(value: string | null, raw: string | null): string | null;
}

export function legacyValue(owner: string, key: string, area: string): LegacyValue {
  if (key !== LEGACY_THEME_KEY || area !== "local") {
    const readOnly =
      owner === "shell" &&
      (key === "openmotion.black-friday-banner.dismissed-on" || key === "od_bf_magi2_modal_seen");
    return { key, readOnly, read: (raw) => raw, merge: (value) => value };
  }
  const shell = owner === "shell";
  return {
    key,
    read(raw) {
      const parsed = readPreferences(raw);
      if (!parsed) return shell ? null : raw;
      if (!shell && Object.keys(select(parsed, true)).length === 0) return raw;
      return serialize(select(parsed, shell));
    },
    merge(value, raw) {
      const old = readPreferences(raw) ?? {};
      if (shell && value === null && Object.keys(select(old, true)).length === 0) return raw;
      const next = readPreferences(value);
      if (value !== null && !next) {
        if (shell || Object.keys(select(old, true)).length > 0) {
          throw new Error("legacy preferences must be a JSON object");
        }
        return value;
      }
      if (
        !shell &&
        next &&
        Object.keys(select(old, true)).length === 0 &&
        Object.keys(select(next, true)).length === 0
      )
        return value;
      // The old SPA stores theme and product preferences in the same JSON object.
      return serialize({ ...select(old, !shell), ...select(next ?? {}, shell) });
    },
  };
}

function readPreferences(raw: string | null): Record<string, unknown> | null {
  if (raw === null) return null;
  try {
    const data: unknown = JSON.parse(raw);
    return typeof data === "object" && data !== null && !Array.isArray(data)
      ? (data as Record<string, unknown>)
      : null;
  } catch {
    // fail-open: malformed legacy preferences contain no recoverable shell theme.
    return null;
  }
}

function select(preferences: Record<string, unknown>, shell: boolean) {
  return Object.fromEntries(
    Object.entries(preferences).filter(
      ([key]) => (key === "theme" || key === "embeddedTheme") === shell,
    ),
  );
}

function serialize(data: Record<string, unknown>): string | null {
  return Object.keys(data).length === 0 ? null : JSON.stringify(data);
}
