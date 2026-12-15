import { seenCookieName } from "../../../../registry/campaign-schema.ts";
import type { CampaignSeen } from "../../../../registry/campaign-types.ts";
import type { ShellStorage } from "../storage/preference.ts";

const bannerKey = (id: string) => `campaign.${id}.dismissedOn`;
const modalKey = (id: string) => `campaign.${id}.modalSeen`;

function localDay(now: Date) {
  return `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
}

function cookieDomain(domain: string | undefined) {
  const host = location.hostname.toLowerCase();
  const scope = domain?.replace(/^\./u, "").toLowerCase();
  return scope && (host === scope || host.endsWith(`.${scope}`)) ? `; Domain=${scope}` : "";
}

export function createCampaignFatigue(storage: ShellStorage, mountBase?: string) {
  const cookieName = (id: string, config?: CampaignSeen) =>
    (mountBase ? "omm_" : "") + seenCookieName(id, config);
  const dismissed = new Map<string, string>();
  const seen = new Set<string>();

  function markSeen(id: string, config?: CampaignSeen) {
    seen.add(id);
    try {
      const secure = location.protocol === "https:" ? "; Secure" : "";
      document.cookie = `${cookieName(id, config)}=1; Path=${mountBase ?? "/"}; SameSite=Lax${mountBase ? "" : cookieDomain(config?.domain)}${secure}`;
    } catch {
      // fail-open: Fall back to shell session storage when cookies are restricted.
    }
    try {
      void storage.set(modalKey(id), "1", "session");
    } catch {
      // fail-open: The in-memory record suppresses repeat displays on this page.
    }
  }

  return {
    bannerDismissed(id: string, now: Date) {
      const today = localDay(now);
      if (dismissed.get(id) === today) return true;
      try {
        return storage.get(bannerKey(id)) === today;
      } catch {
        // fail-open: The in-memory dismissal was already checked.
        return false;
      }
    },
    dismissBanner(id: string, now: Date) {
      const today = localDay(now);
      dismissed.set(id, today);
      try {
        void storage.set(bannerKey(id), today);
      } catch {
        // fail-open: The in-memory dismissal still applies.
      }
    },
    markSeen,
    modalSeen(id: string, config?: CampaignSeen) {
      if (seen.has(id)) return true;
      try {
        if (storage.get(modalKey(id), "session") === "1") return true;
      } catch {
        // fail-open: The session cookie still applies.
      }
      try {
        const cookie = `${cookieName(id, config)}=1`;
        return document.cookie.split(";").some((pair) => pair.trim() === cookie);
      } catch {
        // fail-open: The in-memory and session storage records were already checked.
        return false;
      }
    },
    acceptHandoffs(campaigns: Iterable<{ id: string; seen: CampaignSeen }>) {
      const url = new URL(location.href);
      let changed = false;
      for (const { id, seen: config } of campaigns) {
        const param = config.handoffParam;
        if (!param || !url.searchParams.getAll(param).includes("1")) continue;
        markSeen(id, config);
        url.searchParams.delete(param);
        changed = true;
      }
      if (changed) {
        try {
          history.replaceState(history.state, "", url);
        } catch {
          // fail-open: The handoff was already recorded.
        }
      }
    },
  };
}
