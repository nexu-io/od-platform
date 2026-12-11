import { useEffect, useRef, useState, type ReactNode } from "react";
import type { StatisticsConsentStatus } from "../../../../../registry/statistics-consent.ts";
import { statisticsConsentApi } from "../../tracking/statistics-consent.ts";
import { useShell, useShellLanguage } from "../context.ts";

const api = statisticsConsentApi();

export function StatisticsConsent({ fallback }: { fallback: ReactNode }) {
  const { tracking } = useShell();
  const { t } = useShellLanguage();
  const [status, setStatus] = useState<StatisticsConsentStatus | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [saving, setSaving] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const pending = useRef<AbortController | null>(null);

  useEffect(() => () => pending.current?.abort(), []);

  useEffect(() => {
    const controller = new AbortController();
    void api.read(controller.signal).then(
      (value) => {
        if (controller.signal.aborted) return;
        setStatus(value);
        setFailed(false);
      },
      () => {
        if (!controller.signal.aborted) setFailed(true);
      },
    );
    return () => controller.abort();
  }, [attempt]);

  async function change(granted: boolean) {
    if (!status || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    setSaving(true);
    setFailed(false);
    if (!granted) tracking.setConsent(false);
    try {
      await api.write(granted, status.revision, controller.signal);
      if (controller.signal.aborted) return;
      const current = await api.read(controller.signal);
      if (!current || current.granted !== granted) throw new Error("Choice not confirmed");
      if (!controller.signal.aborted) {
        if (granted) tracking.setConsent(true);
        setStatus(current);
      }
    } catch {
      if (!controller.signal.aborted) setFailed(true);
    } finally {
      pending.current = null;
      if (!controller.signal.aborted) setSaving(false);
    }
  }

  if (status === null && !failed) return fallback;
  return (
    <>
      <label className="od-settings__row">
        {t("Share usage data")}
        <input
          type="checkbox"
          checked={status?.granted === true}
          disabled={!status || failed || saving || (status.blocked && !status.granted)}
          onChange={(event) => void change(event.currentTarget.checked)}
        />
      </label>
      <p>
        {t(
          "Allow usage statistics for Test release selection. Changes apply on the next full navigation.",
        )}
      </p>
      {status?.blocked && (
        <p role="status">{t("Your browser’s privacy settings block release selection.")}</p>
      )}
      {failed && (
        <>
          <p role="alert">{t("Could not save settings")}</p>
          <button type="button" onClick={() => setAttempt((value) => value + 1)}>
            {t("Retry")}
          </button>
        </>
      )}
    </>
  );
}
