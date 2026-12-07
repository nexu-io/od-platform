import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ModuleFederationPlugin } from "@module-federation/enhanced/rspack";
import { rspack, type Configuration } from "@rspack/core";
import React from "react";
import ReactDOM from "react-dom";

function shares(requiredVersion: string) {
  return { requiredVersion, singleton: true, strictVersion: true, import: false as const };
}
const client = "od_alpha_client";
const server = "od_alpha_server";
const config = [client, server].map((name): Configuration => {
  const node = name === server;
  return {
    mode: "production",
    context: import.meta.dirname,
    target: node ? "async-node" : "web",
    entry: {},
    output: {
      path: resolve(import.meta.dirname, "dist/remote", node ? "server" : "client"),
      uniqueName: name,
      publicPath: "auto",
    },
    module: {
      rules: [
        {
          test: /\.tsx?$/u,
          loader: "builtin:swc-loader",
          options: {
            jsc: {
              parser: { syntax: "typescript", tsx: true },
              transform: { react: { runtime: "automatic" } },
            },
          },
        },
      ],
    },
    resolve: { extensions: [".tsx", ".ts", ".js"] },
    plugins: [
      new ModuleFederationPlugin({
        name,
        filename: "remoteEntry.js",
        ...(node && {
          library: { type: "commonjs-module" },
          remoteType: "script",
          runtimePlugins: [
            fileURLToPath(import.meta.resolve("@module-federation/node/runtimePlugin")),
          ],
        }),
        dts: false,
        exposes: node
          ? { "./Server": "./src/stream-server.ts" }
          : { "./Hydrate": "./src/stream-view.tsx" },
        shared: {
          react: shares(React.version),
          "react/jsx-runtime": shares(React.version),
          "react-dom": shares(ReactDOM.version),
        },
      }),
    ],
  };
});
await new Promise<void>((resolveBuild, reject) => {
  const compiler = rspack(config);
  compiler.run((error, stats) => {
    compiler.close((closeError) => {
      if (error ?? closeError) reject(error ?? closeError);
      else if (stats?.hasErrors()) reject(new Error(stats.toString({ all: false, errors: true })));
      else resolveBuild();
    });
  });
});
