import { openDesktopPricing } from "../desktop/host.ts";
import { campaignPricingHref, openPricing } from "./pricing.ts";
import type { SessionOptions, SessionView } from "./session-types.ts";
import { isPlainObject, type TrackEvent } from "@opendesignai/contracts";
import { readResponse } from "../service.ts";
import type { sessionApi } from "./api.ts";
import type { oneTapAttribution } from "./attribution.ts";
import { loadGoogleIdentity } from "./google.ts";

const loginErrors = new Set([
  "INVALID_ID_TOKEN",
  "CHALLENGE_INVALID",
  "ORIGIN_NOT_ALLOWED",
  "ACCOUNT_BANNED",
  "ACCOUNT_FROZEN",
  "EMAIL_DOMAIN_BLOCKED",
  "LINK_CONFIRM_REQUIRED",
  "NETWORK_TIMEOUT",
  "AUTH_UNAVAILABLE",
  "ONE_TAP_UNAVAILABLE",
  "UNKNOWN",
]);
const planTiers = new Set(["free", "go", "plus", "pro", "max"]);
const telemetryCode = /^[A-Za-z0-9_.-]{1,128}$/u;
const cleanCode = (value: unknown) =>
  typeof value === "string" && telemetryCode.test(value) ? value : undefined;

export function oneTap(options: {
  api: ReturnType<typeof sessionApi>;
  attribution: ReturnType<typeof oneTapAttribution>;
  track(event: TrackEvent): Promise<unknown>;
  signedIn(current: () => boolean): Promise<boolean>;
  pricing: ((appUserId?: string) => void) | undefined;
  failed(): void;
}) {
  const { api, attribution, track } = options;
  let active: AbortController | undefined;
  let attempted = false;

  function cancel() {
    active?.abort();
    active = undefined;
  }

  function start(suppressed: boolean, current: () => boolean) {
    if (attempted || !api.canSignIn || window.parent !== window) return;
    attempted = true;
    const attemptId = crypto.randomUUID();
    const props = { surface: "motion_web", attempt_id: attemptId };
    const promptAttempt = (wasSuppressed: boolean) => {
      void track({
        event: "onetap_prompt_attempt",
        properties: {
          ...props,
          device_type: window.innerWidth >= 768 ? "desktop" : "mobile",
          suppressed: wasSuppressed,
        },
      });
    };
    const observedOutcomes = new Set<string>();
    const observed = (outcome: string, reason: string) => {
      if (observedOutcomes.has(outcome)) return;
      observedOutcomes.add(outcome);
      void track({
        event: "onetap_prompt_observed",
        properties: { ...props, outcome, reason: cleanCode(reason) ?? "unknown" },
      });
    };
    const failed = (code: unknown) => {
      void track({
        event: "onetap_login_failed",
        properties: {
          ...props,
          error_code: typeof code === "string" && loginErrors.has(code) ? code : "UNKNOWN",
        },
      });
    };
    if (suppressed) {
      promptAttempt(true);
      observed("suppressed_after_logout", "suppressed_after_logout");
      return;
    }

    const controller = new AbortController();
    active = controller;
    const { signal } = controller;

    async function prompt() {
      if (signal.aborted || !current()) return;
      const response = await api.challenge(attemptId, signal);
      if (signal.aborted || response?.status === 404) return;
      const challenge: unknown = await readResponse(response);
      if (signal.aborted || !current()) return;
      if (!response?.ok || !isPlainObject(challenge)) {
        failed(isPlainObject(challenge) ? challenge.code : "AUTH_UNAVAILABLE");
        return;
      }
      const { challengeId, nonce, clientId } = challenge;
      if (
        typeof challengeId !== "string" ||
        !challengeId ||
        typeof nonce !== "string" ||
        !nonce ||
        typeof clientId !== "string" ||
        !clientId
      ) {
        failed("ONE_TAP_UNAVAILABLE");
        return;
      }
      const google = await loadGoogleIdentity(signal);
      if (signal.aborted || !current()) return;
      if (!google) {
        observed("script_load_failed", "script_load_failed");
        return;
      }

      let exchanged = false;
      google.initialize({
        client_id: clientId,
        nonce,
        auto_select: false,
        cancel_on_tap_outside: false,
        callback: ({ credential, select_by }) => {
          const idToken = credential?.trim();
          if (signal.aborted || exchanged || !idToken) return;
          exchanged = true;
          void track({
            event: "onetap_credential_received",
            properties: { ...props, select_by: cleanCode(select_by) ?? "unknown" },
          });
          void exchangeCredential(challengeId, idToken).catch(() => {
            if (!signal.aborted) options.failed();
          });
        },
      });
      signal.addEventListener("abort", () => google.cancel?.(), { once: true });
      promptAttempt(false);
      google.prompt((moment) => {
        if (signal.aborted) return;
        if (moment.isDisplayed?.()) observed("displayed", "displayed");
        else if (moment.isNotDisplayed?.())
          observed("skipped", moment.getNotDisplayedReason?.() ?? "not_displayed");
        else if (moment.isSkippedMoment?.())
          observed("skipped", moment.getSkippedReason?.() ?? "skipped");
        else if (moment.isDismissedMoment?.())
          observed("dismissed", moment.getDismissedReason?.() ?? "dismissed");
      });
    }

    async function exchangeCredential(challengeId: string, idToken: string) {
      const landing = attribution.collect();
      if (signal.aborted || !current()) return;
      const response = await api.exchange({ challengeId, idToken, ...landing }, signal);
      const data: unknown = await readResponse(response);
      if (signal.aborted || !current()) return;
      if (!response?.ok || !isPlainObject(data) || data.authenticated !== true) {
        failed(isPlainObject(data) ? data.code : "AUTH_UNAVAILABLE");
        options.failed();
        return;
      }
      if (!(await options.signedIn(current)) || signal.aborted) return;
      const plan = typeof data.planTier === "string" ? data.planTier.trim().toLowerCase() : "";
      const tier = planTiers.has(plan) ? plan : "unknown";
      const upgrade = tier === "free" || tier === "go" ? options.pricing : undefined;
      const attributionProperties = Object.fromEntries(
        Object.entries({
          ref: landing.referralCode,
          utm_source: landing.attribution.utmSource,
          utm_medium: landing.attribution.utmMedium,
          utm_campaign: landing.attribution.utmCampaign,
          utm_content: landing.attribution.utmContent,
          utm_term: landing.attribution.utmTerm,
        }).flatMap(([key, value]) => {
          const code = cleanCode(value);
          return code ? [[key, code]] : [];
        }),
      );
      await track({
        event: "onetap_login_success",
        properties: {
          ...props,
          is_new_user: data.isNewUser === true,
          plan_tier: tier,
          post_login_action: upgrade ? "redirect_pricing" : "in_place",
          ...attributionProperties,
        },
      });
      if (upgrade && !signal.aborted) {
        const userId =
          isPlainObject(data.user) && typeof data.user.appUserId === "string"
            ? data.user.appUserId
            : undefined;
        upgrade(userId);
      }
    }

    const timer = setTimeout(
      () =>
        void prompt().catch(() => {
          if (!signal.aborted) failed("ONE_TAP_UNAVAILABLE");
        }),
      2000,
    );
    signal.addEventListener("abort", () => clearTimeout(timer), { once: true });
  }
  return { cancel, start };
}

export function openOneTapPricing(
  options: SessionOptions,
  view: SessionView,
  upgrade: string | undefined,
  appUserId?: string,
) {
  const expectedAppUserId = appUserId ?? view.appUserId;
  const at = new Date();
  const url = campaignPricingHref({
    desktop: Boolean(options.desktop),
    pricing: options.pricing,
    authHandoff:
      !options.studio && !view.dev && view.upgradeHandoff !== false ? upgrade : undefined,
    locale: options.locale,
    trackingProduct: options.trackingProduct(),
    source: "onetap",
    at,
    attribution: options.pricingAttribution?.(at),
    requireAuth: true,
    ...(expectedAppUserId && { expectedAppUserId }),
  });
  if (!url) return;
  if (options.desktop?.hasMethod("window", "openExternal")) {
    void openDesktopPricing(options.desktop, url);
  } else openPricing(url, Boolean(options.desktop));
}
