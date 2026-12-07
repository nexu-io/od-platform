import { useId, useState } from "react";
import type { CampaignView } from "../../campaigns/runtime.ts";
import { CampaignText } from "../Campaigns.tsx";
import { useShell, useShellLanguage } from "../context.ts";

const seedreamArtwork = new URL("../../campaigns/assets/bytedance-color.svg", import.meta.url).href;
const modelArtwork = new Map([
  ["GPT Image 2.0", new URL("../../campaigns/assets/openai.svg", import.meta.url).href],
  ["Nano Banana 2", new URL("../../campaigns/assets/nano-banana-color.svg", import.meta.url).href],
  ["Seedream 5.0", seedreamArtwork],
  ["Seedream 5.5", seedreamArtwork],
]);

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
  const models = (copy["account.models"] ?? "").split("｜").map((model) => model.trim());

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
    <section className="od-account-campaign" aria-labelledby={titleId} data-signed-in={signedIn}>
      <div className="od-account-campaign__heading">
        <h2 id={titleId}>
          <CampaignText view={offer} text={title} />
        </h2>
        <span className="od-account-campaign__tag">{copy["account.planTag"]}</span>
      </div>
      <div className="od-account-campaign__benefits">
        <p className="od-account-campaign__models">
          {models.map((model, index) => {
            const icon = modelArtwork.get(model);
            return (
              <span key={model}>
                {icon && <img src={icon} alt="" width={14} height={14} />}
                {model}
                {index < models.length - 1 && (
                  <span className="od-account-campaign__separator" aria-hidden="true">
                    ｜
                  </span>
                )}
              </span>
            );
          })}
        </p>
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
      </div>
      <div className="od-account-campaign__action">
        <button type="button" disabled={busy} onClick={() => void open()}>
          {label}
          <span aria-hidden="true">↗</span>
        </button>
      </div>
      {checkoutFailed && <p role="alert">{t("Could not open billing.")}</p>}
    </section>
  );
}
