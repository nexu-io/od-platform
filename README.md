# od-platform

> [!WARNING]
> **Experimental.** This repository is an early pilot and is **not** the official OpenDesign
> entry point. The shell here is a temporary copy used to validate the platform contract with
> OpenMotion; APIs, packages and layout will change without notice. For the product, see
> [open-design](https://github.com/nexu-io/open-design).

The OpenDesign platform: shell, contracts, shell SDK, gateway and deployment config for
openX product apps. Product apps (Motion, Game, …) live in their own repositories.

Status: early pilot (B0 skeleton). See `AGENTS.md` for layout and commands.

```sh
corepack enable
pnpm install
pnpm check
```

## License

Apache-2.0. The text is in [`LICENSE`](LICENSE); every package published from `packages/`
carries the same file.
