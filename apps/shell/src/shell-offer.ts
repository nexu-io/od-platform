import {
  isInAppPath,
  BILLING_V1,
  CHROME_V1,
  EVENTS_V1,
  I18N_V1,
  MODELS_V1,
  PROJECTS_V1,
  SESSION_V1,
  STORAGE_V1,
  TRACKING_V1,
  type HostOffer,
} from "@opendesignai/contracts";
import { billingStatus } from "./billing/summary.ts";
import { offerOf } from "./bridge/product-bridge.ts";
import { CAMPAIGNS_ID } from "./campaigns/source.ts";
import { serviceEndpoint } from "../../../registry/service-endpoint.ts";

export function shellOffer(productService?: string): HostOffer {
  const configured = Boolean(serviceEndpoint(productService, "account/summary", isInAppPath));
  return offerOf([
    { id: SESSION_V1.id, status: configured ? "available" : "degraded" },
    { id: BILLING_V1.id, ...billingStatus(configured) },
    ...(configured ? [MODELS_V1] : []),
    { id: CAMPAIGNS_ID },
    TRACKING_V1,
    I18N_V1,
    EVENTS_V1,
    STORAGE_V1,
    CHROME_V1,
    PROJECTS_V1,
  ]);
}
