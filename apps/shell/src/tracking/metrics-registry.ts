const required = ["snapshot", "app"] as const;

export const metricsRegistry = [
  {
    key: "assetArchive",
    eventName: "od.gateway.asset_archive",
    owner: "platform",
    payloadSchema: required,
    verification: "observe",
  },
  {
    key: "navigation",
    eventName: "od.shell.navigation.${phase}",
    owner: "platform",
    payloadSchema: required,
    verification: "observe",
  },
  {
    key: "preloadError",
    eventName: "od.shell.preload_error",
    owner: "platform",
    payloadSchema: required,
    verification: "observe",
  },
  {
    key: "preloadRetrySuccess",
    eventName: "od.shell.preload_retry_success",
    owner: "platform",
    payloadSchema: required,
    verification: "observe",
  },
  {
    key: "releaseMismatch",
    eventName: "od.shell.release_mismatch",
    owner: "platform",
    payloadSchema: required,
    verification: "observe",
  },
] as const;
