import { useEffect, useState, type FormEvent } from "react";
import { useShell, useShellLanguage } from "../context.ts";
import { createToken, listAccess, removeAccess, type AccessKind } from "./account-access.ts";

const accessLabels = {
  tokens: {
    heading: "Personal access tokens",
    refresh: "Refresh tokens",
    empty: "No active personal access tokens yet.",
    listError: "Could not load personal access tokens.",
    removeError: "Could not revoke token",
    remove: "Revoke",
    confirm: "Confirm revocation",
  },
  connections: {
    heading: "Connected applications",
    refresh: "Refresh connections",
    empty: "No connected applications yet.",
    listError: "Could not load connected applications.",
    removeError: "Could not disconnect application.",
    remove: "Disconnect",
    confirm: "Confirm disconnection",
  },
} as const;

export function AccessSettings({ kind, disabled }: { kind: AccessKind; disabled: boolean }) {
  const { services } = useShell();
  const { locale, t } = useShellLanguage();
  const [list, setList] = useState<{
    revision: number;
    rows: Awaited<ReturnType<typeof listAccess>>;
  }>();
  const [revision, setRevision] = useState(0);
  const [pending, setPending] = useState(false);
  const [confirmId, setConfirmId] = useState<string>();
  const [removeFailed, setRemoveFailed] = useState(false);
  const labels = accessLabels[kind];
  const prefix = services.product;
  const rows = list?.revision === revision ? list.rows : undefined;

  useEffect(() => {
    const request = new AbortController();
    void listAccess(prefix, kind, request.signal).then((value) => {
      if (!request.signal.aborted) setList({ revision, rows: value });
    });
    return () => request.abort();
  }, [prefix, kind, revision]);

  function refresh() {
    setRevision((value) => value + 1);
  }

  async function remove(id: string) {
    setRemoveFailed(false);
    setPending(true);
    try {
      if (await removeAccess(prefix, kind, id)) {
        setConfirmId(undefined);
        refresh();
      } else {
        setRemoveFailed(true);
      }
    } finally {
      setPending(false);
    }
  }

  return (
    <section className="od-settings__card" aria-label={t(labels.heading)}>
      <div className="od-settings__row">
        <h2>{t(labels.heading)}</h2>
        <button
          type="button"
          disabled={disabled || pending || rows === undefined}
          onClick={refresh}
        >
          {t(labels.refresh)}
        </button>
      </div>
      {kind === "tokens" && <TokenForm disabled={disabled || pending} onCreated={refresh} />}
      {rows === undefined && <p role="status">{t("Loading…")}</p>}
      {rows === null && <p role="alert">{t(labels.listError)}</p>}
      {rows?.length === 0 && <p role="status">{t(labels.empty)}</p>}
      {!!rows?.length && (
        <ul className="od-settings__list">
          {rows.map(({ id, name, detail, expiresAt }) => {
            const timestamp = expiresAt === undefined ? NaN : Date.parse(expiresAt);
            return (
              <li key={id} className="od-settings__row">
                <div>
                  <strong>{name}</strong>
                  {detail && <p className="od-settings__muted">{detail}</p>}
                  {Number.isFinite(timestamp) && (
                    <p className="od-settings__muted">
                      {t("Expires")} ·{" "}
                      {new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(timestamp)}
                    </p>
                  )}
                </div>
                {confirmId === id ? (
                  <div className="od-settings__actions">
                    <button
                      type="button"
                      disabled={disabled || pending}
                      onClick={() => void remove(id)}
                    >
                      {t(labels.confirm)}
                    </button>
                    <button
                      type="button"
                      disabled={pending}
                      onClick={() => setConfirmId(undefined)}
                    >
                      {t("Cancel")}
                    </button>
                  </div>
                ) : (
                  <button
                    type="button"
                    disabled={disabled || pending}
                    onClick={() => setConfirmId(id)}
                  >
                    {t(labels.remove)}
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {removeFailed && <p role="alert">{t(labels.removeError)}</p>}
    </section>
  );
}

const expirations = {
  30: "30 days",
  90: "90 days",
  365: "1 year",
  never: "No expiration",
} as const;

function TokenForm({ disabled, onCreated }: { disabled: boolean; onCreated(): void }) {
  const { services } = useShell();
  const { t } = useShellLanguage();
  const [name, setName] = useState("");
  const [expiration, setExpiration] = useState("90");
  const [pending, setPending] = useState(false);
  const [failed, setFailed] = useState(false);
  const [secret, setSecret] = useState<string>();
  const [copyStatus, setCopyStatus] = useState("");

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (disabled || pending || secret || !name.trim()) return;
    setPending(true);
    setFailed(false);
    try {
      const token = await createToken(
        services.product,
        name.trim(),
        expiration === "never" ? null : Number(expiration),
      );
      if (token) {
        setSecret(token);
        setName("");
        onCreated();
      } else {
        setFailed(true);
      }
    } finally {
      setPending(false);
    }
  }

  async function copy() {
    if (!secret) return;
    try {
      await navigator.clipboard.writeText(secret);
      setCopyStatus("Token copied");
    } catch {
      setCopyStatus("Could not copy token");
    }
  }

  return (
    <>
      {secret && (
        <div className="od-settings__secret">
          <strong>{t("Copy your new token now")}</strong>
          <p>{t("For security, this token is shown once and cannot be retrieved later.")}</p>
          <code>{secret}</code>
          <div className="od-settings__actions">
            <button type="button" onClick={() => void copy()}>
              {t("Copy token")}
            </button>
            <button
              type="button"
              onClick={() => {
                setCopyStatus("");
                setSecret(undefined);
              }}
            >
              {t("Dismiss")}
            </button>
          </div>
          {copyStatus && <p role="status">{t(copyStatus)}</p>}
        </div>
      )}
      <form className="od-settings__actions" onSubmit={(event) => void create(event)}>
        <label>
          {t("Token name")}
          <input
            type="text"
            required
            maxLength={100}
            value={name}
            disabled={disabled || pending}
            onChange={(event) => setName(event.currentTarget.value)}
          />
        </label>
        <label>
          {t("Expiration")}
          <select
            value={expiration}
            disabled={disabled || pending}
            onChange={(event) => setExpiration(event.currentTarget.value)}
          >
            {Object.entries(expirations).map(([value, label]) => (
              <option key={value} value={value}>
                {t(label)}
              </option>
            ))}
          </select>
        </label>
        <button type="submit" disabled={disabled || pending || !!secret || !name.trim()}>
          {t("Create token")}
        </button>
      </form>
      {failed && <p role="alert">{t("Could not create token")}</p>}
    </>
  );
}
