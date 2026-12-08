const required = ["snapshot", "app"] as const;

export const metricsRegistry = [
  {
    key: "assetArchive",
    allowedAttributes: [],
    eventName: "od.gateway.asset_archive",
    owner: "platform",
    payloadSchema: required,
    verification: "observe",
  },
  {
    key: "navigation",
    allowedAttributes: ["country", "colo", "cache_status"],
    eventName: "od.shell.navigation.${phase}",
    owner: "platform",
    payloadSchema: required,
    verification: "observe",
  },
  {
    key: "preloadError",
    allowedAttributes: ["unsaved", "outcome", "first_in_session"],
    eventName: "od.shell.preload_error",
    owner: "platform",
    payloadSchema: required,
    verification: "observe",
  },
  {
    key: "preloadRetrySuccess",
    allowedAttributes: ["unsaved", "outcome"],
    eventName: "od.shell.preload_retry_success",
    owner: "platform",
    payloadSchema: required,
    verification: "observe",
  },
  {
    key: "releaseMismatch",
    allowedAttributes: [],
    eventName: "od.shell.release_mismatch",
    owner: "platform",
    payloadSchema: required,
    verification: "observe",
  },
] as const;
