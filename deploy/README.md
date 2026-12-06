# deploy

Deployment config for the platform. Filled in by B8:

- gateway image (serves the shell's static assets and routes `/api/<product>/*`)
- self-hosting compose file that pulls each product service image by registry version

## Gateway image

Build the default image from the repository root.

```sh
docker build --tag od-platform-gateway:empty .
```

For a Motion image, build `packages/motion` in OpenMotion and pack it with `npm pack`.
Place the tarball at `.compose/motion.tgz` in the Docker build context.

```sh
mkdir -p .compose
cp /path/to/opendesignai-motion.tgz .compose/motion.tgz
docker build --build-arg OD_MOTION_TARBALL=.compose/motion.tgz \
  --tag od-platform-gateway:motion .
```

The Motion image ships with `compose/registry.motion.json` as its default registry.
Mount an environment-specific file at `/app/registry/products.json` with
`products[].serviceUrl` set to the Motion service reachable from the gateway.
To serve a local composed build directly from the gateway, run this from the
repository root and open `http://localhost:8787/motion/explore`.

```sh
OD_SHELL_DIR="$PWD/.compose/dist" OD_REGISTRY_PATH="$PWD/compose/registry.motion.json" \
  node apps/gateway/src/main.ts
```
