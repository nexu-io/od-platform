export const RELEASE_HEADER = "x-od-release";
export const RELEASE_META = "od-release";
export const RELEASE_DIGEST: RegExp = /^sha256:[0-9a-f]{64}$/u;
export const prepareRequest: unique symbol = Symbol.for("od.shell.prepareRequest");
export type DocumentTransport = {
  [prepareRequest]?: (
    input: string | Request | URL,
    init?: RequestInit,
  ) => [string | Request | URL, RequestInit] | undefined;
};
