export interface Distribution {
  identity: {
    appId: string;
    productName: string;
  };
  activation: {
    primary: string;
  };
  bridge: {
    global: string;
  };
  build: {
    targets: readonly string[];
    artifactName: string;
    iconRef: string;
  };
}
