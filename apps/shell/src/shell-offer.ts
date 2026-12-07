import {
  BILLING_V1,
  CHROME_V1,
  EVENTS_V1,
  I18N_V1,
  PROJECTS_V1,
  STORAGE_V1,
  TRACKING_V1,
  type HostOffer,
} from "@opendesignai/contracts";
import { billingStatus } from "./billing/summary.ts";
import { offerOf } from "./bridge/product-bridge.ts";
import { CAMPAIGNS_ID } from "./campaigns/source.ts";
import { createModels } from "./models/models.ts";
import { serviceEndpoint } from "./service.ts";
import { sessionProvider } from "./session/provider.ts";

export function shellOffer(productService?: string): HostOffer {
  const models = createModels(productService, () => {});
  return offerOf([
    sessionProvider(undefined, productService),
    {
      id: BILLING_V1.id,
      ...billingStatus(Boolean(serviceEndpoint(productService, "account/summary"))),
    },
    ...(models.configured ? [models.provider] : []),
    { id: CAMPAIGNS_ID },
    TRACKING_V1,
    I18N_V1,
    EVENTS_V1,
    STORAGE_V1,
    CHROME_V1,
    PROJECTS_V1,
  ]);
}
