import { JsonReporter } from "vitest/node";

export default class CheckJsonReporter extends JsonReporter {
  constructor() {
    super({});
  }

  override async onTestRunEnd(modules: Parameters<JsonReporter["onTestRunEnd"]>[0]) {
    try {
      await super.onTestRunEnd(modules);
    } catch {
      console.warn("Performance: could not save Vitest timings.");
    }
  }
}
