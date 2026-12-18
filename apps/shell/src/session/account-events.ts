import type { SessionOptions } from "./session-types.ts";

export function trackSignIn(options: SessionOptions) {
  void options.track({
    event: "ui_click",
    properties: {
      page_name: "settings",
      area: "account",
      element: "sign_in",
      hook_id: "header_signin",
    },
  });
}

export function trackSignOut(options: SessionOptions) {
  return options.tracking.flushBeforeLeaving((signal) =>
    options.track(
      {
        event: "ui_click",
        properties: { page_name: "settings", area: "account", element: "sign_out" },
      },
      signal,
    ),
  );
}
