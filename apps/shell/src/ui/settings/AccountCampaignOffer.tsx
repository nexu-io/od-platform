import { useId, useState } from "react";
import type { CampaignView } from "../../campaigns/runtime.ts";
import { CampaignText } from "../Campaigns.tsx";
import { useShell, useShellLanguage } from "../context.ts";

export function AccountCampaignOffer({
  offer,
  signedIn,
  busy,
}: {
  offer: CampaignView;
  signedIn: boolean;
  busy: boolean;
}) {
  const { links, openCampaignCheckout, session } = useShell();
  const { t } = useShellLanguage();
  const titleId = useId();
  const [checkoutFailed, setCheckoutFailed] = useState(false);
  const { copy } = offer;
  const title = copy[signedIn ? "account.upgradeTitle" : "account.signedOutTitle"];
  const label = copy[signedIn ? "account.upgrade" : "account.signIn"];
  if (!title || !label || (signedIn ? !links.billingConsole : !session.canSignIn)) return null;

  const open = async () => {
    if (!signedIn) {
      session.requestSignIn({ hookId: "settings_signin" });
      return;
    }
    setCheckoutFailed(false);
    const result = await openCampaignCheckout({
      hookId: "settings_subscription",
      attribution: { campaignId: offer.campaignId, placement: offer.placement },
    });
    setCheckoutFailed(!result.ok || !result.data.opened);
  };

  return (
    <section className="od-settings__card od-account-campaign" aria-labelledby={titleId}>
      <div className="od-account-campaign__heading">
        <h2 id={titleId}>
          <CampaignText view={offer} text={title} />
        </h2>
        <span className="od-account-campaign__tag">{copy["account.planTag"]}</span>
      </div>
      <p>{copy["account.models"]}</p>
      {signedIn && (
        <ul className="od-account-campaign__offers">
          <li className="od-account-campaign__tag">
            <CampaignText view={offer} text={copy["account.maxOffer"] ?? ""} />
          </li>
          <li className="od-account-campaign__tag">
            <CampaignText view={offer} text={copy["account.modelOffer"] ?? ""} />
          </li>
        </ul>
      )}
      <div className="od-settings__actions">
        <button type="button" disabled={busy} onClick={() => void open()}>
          {label}
        </button>
      </div>
      {checkoutFailed && <p role="alert">{t("Could not open billing.")}</p>}
    </section>
  );
}
