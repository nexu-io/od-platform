import React from "react";
import * as JSX from "react/jsx-runtime";
import ReactDOM from "react-dom";

export function sharedReact() {
  return {
    react: share(React, React.version),
    "react/jsx-runtime": share(JSX, React.version),
    "react-dom": share(ReactDOM, ReactDOM.version),
  };
}

function share(lib: object, version: string) {
  return {
    version,
    lib: () => lib,
    shareConfig: { singleton: true, strictVersion: true, requiredVersion: version },
  };
}
