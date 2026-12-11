export const STATISTICS_CONSENT_PATH = "/__od/statistics-consent/v1";
export const STATISTICS_CONSENT_COOKIE = "__Host-od-statistics-visitor";
export const STATISTICS_CONSENT_ORIGIN = "https://apps-test.powerformer.net";

export type StatisticsConsentStatus = {
  granted: boolean;
  blocked: boolean;
  revision: string;
};
