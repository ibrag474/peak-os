# Peak OS development instructions

## Investigation requests

When the user asks to investigate, treat the task as read-only unless they also
explicitly ask for changes. Inspect the available evidence and report findings,
verification limits, and any proposed fix. Do not edit repository files or apply
a fix without that explicit request.

Peak OS targets a minimal Debian installation that boots into customized
Firefox without a traditional desktop environment. Develop on Linux Mint
using Firefox, Node.js 26 LTS, npm, and Git. Essential applications and Help
must work offline.

## Project boundaries

- `apps/settings` contains React feature modules, CSS Modules, and a typed API
  client. Keep Linux commands, paths, D-Bus, and hardware code out of the frontend.
- `services/peakd` is the unprivileged Fastify daemon. Keep request validation,
  authorization, event delivery, static serving, and hardware providers separate.
  Serve installed assets and versioned REST and SSE endpoints on loopback port 3800.
- `packages/contracts` owns the Zod schemas, inferred API types, and error codes.
  Keep both ends synchronized with the shared contract.
- `packages/ui` owns shared tokens and reusable React, Radix, and Lucide UI.
  Keep application logic in the owning feature.
- The assembled workspace keeps substantive documentation in
  `../new-docs/content`. `docs` holds the legacy standalone Help. `tests/e2e`
  exercises the compiled application in Firefox. `packaging/debian` is reserved
  for packaging.

## Implementation and design

- Use strict TypeScript, named functions where they clarify intent, and small
  modules grouped by responsibility. Use PascalCase for React components,
  kebab-case for folders, and role-based daemon file names such as
  `wifi.routes.ts`. Preserve existing contracts when extending behavior.
- Keep dependencies minimal. Use npm workspaces and track the npm lockfile.
  Avoid framework or infrastructure changes without a concrete requirement.
- Use theme tokens and system fonts. Preserve semantic HTML, accessible
  labels, keyboard navigation, visible focus, reduced motion, 44 px app touch
  targets, and layouts for desktop, tablet, and narrow screens.
- Implement hardware access behind typed providers. Fail visibly when a
  configured provider cannot start. Keep NetworkManager on system D-Bus
  and use scoped Polkit authorization for real mutations.

## Workflow

- Use `npm install` and `npm run dev` for the mock stack. Use `npm run build`
  and `npm run start` for the compiled mock stack. Run `npm run dev:system`
  from a Linux terminal for authenticated NetworkManager scanning. Add
  `-- --connect` for temporary connections or `-- --profiles` for private saved networks.
  Add `--radio` after the npm argument separator to allow system-wide Wi-Fi radio control.
- Run relevant `npm run typecheck`, `npm run lint`, `npm run test`, and
  `npm run test:e2e` checks before finishing. Run `npm run format` as needed.
  Keep tests deterministic and independent of real hardware. Run both Python
  helper suites under `services/peakd/tests` after changing the D-Bus helpers.
- Update the relevant handbook article for features, architecture, and API
  changes. Run `npm --prefix ../new-docs run docs:build` in the assembled
  workspace. Use relative links, local assets, and static navigation that works
  from the filesystem without JavaScript. Keep the README short.
- Keep changes focused. Review Git status and diffs and use conventional,
  meaningful commits. Preserve user files and history. Get explicit permission
  before publishing or pushing. Never invent Git identity or commit secrets.

## Security

Treat websites and observed network data as untrusted. Keep loopback Host
and Origin checks, session permissions, CSRF defenses, and frame restrictions.
Validate requests, sanitize responses, and keep passwords out of logs, URLs,
browser storage, and events. Require authenticated local sessions and scoped
application permissions before enabling real hardware mutations. Modify host
configuration only when the task specifically requires it and authorization
is available.

## Milestones

0.1 establishes the monorepo, daemon, Settings layout, and offline Help.
0.2 implements simulated Wi-Fi. 0.3 adds live NetworkManager discovery and
scanning through narrow system D-Bus calls. 0.4 adds temporary open and
Personal Wi-Fi connections with a separate live permission. 0.5 adds an opt-in
scope for private saved profiles with NetworkManager-owned credentials.
Save new credentials automatically after a successful join in that mode.
Keep auto-connect as a separate preference.
0.6 adds Wi-Fi connectivity checks, captive portal sign-in and error recovery.
Keep portal navigation user-initiated and isolated from Settings. The simulator
must never contact a portal. Require explicit `--radio` for real radio changes.
See `docs/roadmap.html` for later milestones.
