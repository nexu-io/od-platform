import type {
  CampaignCta,
  CampaignMedia,
} from "../packages/contracts/src/capabilities/campaigns.ts";
import pricingCompatibility from "./pricing-compatibility.json" with { type: "json" };
import type { CampaignSeen } from "./campaign-types.ts";

export const CAMPAIGNS_PATH = "/__od/campaigns";
export const CAMPAIGNS_SCRIPT_ID = "od-public-campaigns";
export const CAMPAIGNS_TTL_MS = 60_000;

type ObjectValue = Record<string, unknown>;
type PathCheck = (value: unknown) => value is string;
const shellPlacements = new Set([
  "shell.banner",
  "shell.modal",
  "shell.pricingBadge",
  "shell.accountOffer",
  "shell.upgradeOffer",
]);
const placementName = /^[a-z][a-z0-9-]*:[A-Za-z0-9_.-]+$/u;
const identifier = /^[A-Za-z0-9_.:-]{1,128}$/u;
const campaignId = /^[A-Za-z0-9_-]{1,128}$/u;
const cookieName = /^od_[A-Za-z0-9_-]{1,128}_seen$/u;
const cookieDomain = /^\.?(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*$/iu;
const mediaOrigins = new Set(["https://open-design.ai", "https://r.open-design.ai"]);
const entrySources = new Set([pricingCompatibility.entrySource]);
const modes = ["web", "embedded", "desktop"] as const;
const states = ["any", "signed-in", "signed-out", "reauth-required", "unavailable"] as const;
const ctaKinds = ["pricing", "console", "checkout", "path"] as const;
const mediaKinds = ["image", "video"] as const;

function invalid(path: string, expected: string): never {
  throw new TypeError(`${path} must be ${expected}`);
}

function object(value: unknown, path: string): ObjectValue {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    invalid(path, "an object");
  return value as ObjectValue;
}

function array<T>(value: unknown, path: string, read: (item: unknown, path: string) => T): T[] {
  if (!Array.isArray(value)) invalid(path, "an array");
  return value.map((item: unknown, index) => read(item, `${path}[${index}]`));
}

function matching(value: unknown, path: string, pattern: RegExp, expected: string): string {
  if (typeof value !== "string" || !pattern.test(value)) invalid(path, expected);
  return value;
}

function oneOf<T extends string>(value: unknown, path: string, allowed: readonly T[]): T {
  const match = allowed.find((item) => item === value);
  if (match === undefined) invalid(path, allowed.join(" or "));
  return match;
}

function optional<Key extends string, T>(
  raw: ObjectValue,
  key: Key,
  path: string,
  read: (value: unknown, path: string) => T,
): Partial<Record<Key, T>> {
  if (!Object.hasOwn(raw, key)) return {};
  return { [key]: read(raw[key], `${path}.${key}`) } as Record<Key, T>;
}

function code(value: unknown, path: string) {
  return matching(value, path, identifier, "an identifier");
}

function timestamp(value: unknown, path: string) {
  const time = matching(
    value,
    path,
    /^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/u,
    "an ISO 8601 timestamp with a timezone",
  );
  const day = new Date(`${time.slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(Date.parse(time)) || day.toISOString().slice(0, 10) !== time.slice(0, 10))
    invalid(path, "a real date");
  return time;
}

export function campaignCycleMs(value: string): number {
  const weeks = /^P(\d+)W$/u.exec(value);
  if (weeks) return Number(weeks[1]) * 604_800_000;
  const parts = /^P(?:(\d+)D)?(?:T(?=\d)(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/u.exec(
    value,
  );
  if (!parts) return NaN;
  const [, days = "0", hours = "0", minutes = "0", seconds = "0"] = parts;
  return (
    ((Number(days) * 24 + Number(hours)) * 3600 + Number(minutes) * 60 + Number(seconds)) * 1000
  );
}

function cycle(value: unknown, path: string): string {
  const ms = typeof value === "string" ? campaignCycleMs(value) : NaN;
  if (typeof value !== "string" || !Number.isSafeInteger(ms) || ms < 1000)
    invalid(path, "a fixed ISO 8601 duration of at least one second");
  return value;
}

function integer(value: unknown, path: string, minimum: number) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < minimum)
    invalid(path, `an integer greater than or equal to ${minimum}`);
  return value;
}

function readCountdown(value: unknown, path: string) {
  const raw = object(value, path);
  const mode = oneOf(raw.mode, `${path}.mode`, ["rolling", "until-end"]);
  if (mode === "until-end") return { mode } as const;
  const { capAtEnd = true } = raw;
  if (typeof capAtEnd !== "boolean") invalid(`${path}.capAtEnd`, "a boolean");
  return {
    mode: "rolling" as const,
    cycle: cycle(raw.cycle, `${path}.cycle`),
    anchor: timestamp(raw.anchor, `${path}.anchor`),
    capAtEnd,
  };
}

function text(value: unknown, path: string) {
  if (
    typeof value !== "string" ||
    !value.trim() ||
    /[<>{}*]/u.test(
      value
        .replaceAll(/\*\*[^*]+\*\*/gu, (match) => match.slice(2, -2))
        .replaceAll(/\{(?:days|hours|minutes|seconds)\}/gu, ""),
    )
  )
    invalid(path, "plain text with optional bold and countdown placeholders");
  return value;
}

function readCopy(input: unknown, path: string) {
  const raw = object(input, path);
  const messages = Object.fromEntries(
    Object.entries(object(raw.messages, `${path}.messages`)).map(([name, dictionary]) => {
      const location = `${path}.messages.${name}`;
      try {
        Intl.getCanonicalLocales(name);
      } catch {
        invalid(location, "a valid locale");
      }
      return [
        name,
        Object.fromEntries(
          Object.entries(object(dictionary, location)).map(([key, value]) => [
            code(key, location),
            text(value, `${location}.${key}`),
          ]),
        ),
      ];
    }),
  );
  return { default: oneOf(raw.default, `${path}.default`, Object.keys(messages)), messages };
}

function readMedia(value: unknown, path: string): CampaignMedia {
  const raw = object(value, path);
  const kind = oneOf(raw.kind, `${path}.kind`, mediaKinds);
  const url = typeof raw.src === "string" && !/[\s\\]/u.test(raw.src) ? URL.parse(raw.src) : null;
  if (!url || url.username || url.password || !mediaOrigins.has(url.origin))
    invalid(`${path}.src`, "an HTTPS URL on an approved media origin");
  return { kind, src: url.href };
}

function readSeen(input: unknown, path: string): CampaignSeen {
  const raw = object(input, path);
  return {
    ...optional(raw, "cookie", path, (value, key) =>
      matching(value, key, cookieName, "a campaign seen cookie name"),
    ),
    ...optional(raw, "domain", path, (value, key) =>
      matching(value, key, cookieDomain, "a DNS domain"),
    ),
    ...optional(raw, "handoffParam", path, (value, key) =>
      matching(value, key, cookieName, "a campaign seen query key"),
    ),
  };
}

function readAudience(input: unknown, path: string, isInAppPath: PathCheck) {
  const raw = object(input, path);
  const { products = [], modes: audienceModes = [], paths = [], signedIn: state = "any" } = raw;
  const signedIn = state === true ? "signed-in" : state === false ? "signed-out" : state;
  return {
    products: array(products, `${path}.products`, code),
    modes: array(audienceModes, `${path}.modes`, (value, key) => oneOf(value, key, modes)),
    paths: array(paths, `${path}.paths`, (value, key) => {
      if (!isInAppPath(value) || /[?#]/u.test(value)) invalid(key, "a same-origin path prefix");
      return value;
    }),
    signedIn: oneOf(signedIn, `${path}.signedIn`, states),
  };
}

function readAttribution(input: unknown, path: string, legacy: boolean) {
  const raw = object(input, path);
  return {
    ...optional(raw, "utmCampaign", path, code),
    ...optional(raw, "entrySource", path, (value, key) =>
      legacy ? code(value, key) : oneOf(value, key, [...entrySources]),
    ),
  };
}

function readCta(value: unknown, path: string, isInAppPath: PathCheck): CampaignCta {
  const raw = object(value, path);
  const kind = oneOf(raw.kind, `${path}.kind`, ctaKinds);
  const medium = code(raw.medium, `${path}.medium`);
  if (kind === "path") {
    if (!isInAppPath(raw.to)) invalid(`${path}.to`, "a same-origin path");
    return { kind, medium, to: raw.to };
  }
  if (Object.hasOwn(raw, "to")) invalid(`${path}.to`, "omitted for billing destinations");
  return { kind, medium };
}

function readPlacement(
  name: string,
  input: unknown,
  path: string,
  isInAppPath: PathCheck,
  legacy: boolean,
) {
  const raw = object(input, path);
  const startsAt =
    raw.startsAt === undefined ? undefined : timestamp(raw.startsAt, `${path}.startsAt`);
  const endsAt = raw.endsAt === undefined ? undefined : timestamp(raw.endsAt, `${path}.endsAt`);
  if (startsAt && endsAt && Date.parse(startsAt) >= Date.parse(endsAt))
    invalid(`${path}.endsAt`, "after startsAt");
  const cta = raw.cta === undefined ? undefined : object(raw.cta, `${path}.cta`);
  const { medium, kind, to } = cta ?? {};
  return {
    ...(startsAt && { startsAt }),
    ...(endsAt && { endsAt }),
    ...optional(raw, "priority", path, (value, key) =>
      integer(value, key, Number.MIN_SAFE_INTEGER),
    ),
    ...optional(raw, "excludeModes", path, (value, key) =>
      array(value, key, (item, index) => oneOf(item, index, modes)),
    ),
    ...(cta && {
      cta:
        legacy && kind === undefined && to === undefined
          ? { medium: code(medium, `${path}.cta.medium`) }
          : readCta(cta, `${path}.cta`, isInAppPath),
    }),
    ...optional(raw, "hookId", path, code),
    ...optional(raw, "media", path, (value, key) => array(value, key, readMedia)),
    ...(name === "shell.banner" &&
      optional(raw, "dismiss", path, (value, key) => oneOf(value, key, ["local-day"]))),
    ...(name === "shell.modal" && optional(raw, "variant", path, code)),
    ...(name === "shell.modal" && optional(raw, "seen", path, readSeen)),
    ...(name === "shell.pricingBadge" && optional(raw, "text", path, code)),
  };
}

function readCampaign(value: unknown, path: string, isInAppPath: PathCheck, allowLegacy: boolean) {
  const raw = object(value, path);
  const legacy = allowLegacy && raw.revision === undefined && raw.copy === undefined;
  const window = object(raw.window, `${path}.window`);
  const startsAt = timestamp(window.startsAt, `${path}.window.startsAt`);
  const endsAt = timestamp(window.endsAt, `${path}.window.endsAt`);
  if (Date.parse(startsAt) >= Date.parse(endsAt))
    invalid(`${path}.window.endsAt`, "after startsAt");
  const { placements: entries = {}, audience = {}, attribution = {} } = raw;
  const placements = Object.fromEntries(
    Object.entries(object(entries, `${path}.placements`))
      .filter(([name]) => shellPlacements.has(name) || placementName.test(name))
      .map(([name, placement]) => [
        name,
        readPlacement(name, placement, `${path}.placements.${name}`, isInAppPath, legacy),
      ]),
  );
  return {
    id: matching(raw.id, `${path}.id`, campaignId, "a campaign identifier"),
    ...(!legacy && { revision: integer(raw.revision, `${path}.revision`, 1) }),
    window: { startsAt, endsAt },
    audience: readAudience(audience, `${path}.audience`, isInAppPath),
    attribution: readAttribution(attribution, `${path}.attribution`, legacy),
    ...optional(raw, "countdown", path, readCountdown),
    ...(!legacy && { copy: readCopy(raw.copy, `${path}.copy`) }),
    placements,
  };
}

export type Campaign = ReturnType<typeof readCampaign>;
export type CampaignSlot = NonNullable<Campaign["placements"][string]>;

export function readCampaignDocument(value: unknown, isInAppPath: PathCheck, allowLegacy = false) {
  const raw = object(value, "document");
  if (raw.schemaVersion !== 1) invalid("schemaVersion", "1");
  const campaigns = array(raw.campaigns, "campaigns", (entry, path) =>
    readCampaign(entry, path, isInAppPath, allowLegacy),
  );
  const ids = new Set<string>();
  const cookies = new Set<string>();
  const handoffs = new Set<string>();
  for (const campaign of campaigns) {
    if (ids.has(campaign.id)) invalid("campaign.id", "unique");
    ids.add(campaign.id);
    const modal = campaign.placements["shell.modal"];
    if (!modal) continue;
    const cookie = seenCookieName(campaign.id, modal.seen);
    const handoff = modal.seen?.handoffParam;
    if (cookies.has(cookie)) invalid("modal.seen.cookie", "unique");
    cookies.add(cookie);
    if (!handoff) continue;
    if (handoffs.has(handoff)) invalid("modal.seen.handoffParam", "unique");
    handoffs.add(handoff);
  }
  return {
    schemaVersion: 1 as const,
    ...optional(raw, "serverTime", "document", timestamp),
    campaigns,
  };
}

export function seenCookieName(id: string, seen?: CampaignSeen) {
  return seen?.cookie ?? `od_campaign_${id}_seen`;
}
