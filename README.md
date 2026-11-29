# Jeff

![Jeff](packages/brand/assets/banner/jeff-banner-1500x500.png)

**Jeff** is a self-hosted workbench for machines you control. It brings folders, files, databases, AI sessions and web apps into one place, with a lightweight workspace that runs in your browser, on the desktop, or as a remote Android client.

Jeff is built for people who keep their own services, repositories and data on machines they control. There is no hosted account, no vendor backend and no telemetry.

## Public pages

- `/` — redirects to the workbench.
- `/app` — the workbench (sign-in required).

The installed server does not serve the landing page or documentation. The landing source lives in `landing/preview/` for separate local work only; it is not part of the installer, release or backend bundle.

## What it does

- Browse and edit project files with tabs, a file tree and unified search. The editor is a lightweight CodeMirror view with syntax highlighting, search and AI completion. The Explorer has a Modificados section that lists files changed against the current branch (plus unsaved buffers) and opens a simple side-by-side diff against HEAD. Git is read-only here: no staging, commits or branch UI.
- Run a real terminal attached to the server, with a draggable terminal height and working keyboard input.
- A visible browser and terminal in every conversation: the Jeff decides when to open a page or run a command, and you watch the same Chromium and PTY live. You can take over the browser or type in the terminal; there are no plan/build/debug modes and no hidden headless runs.
- Open projects from a searchable folder picker; names are derived automatically. The picker can also create a new folder under an allowed workspace root.
- Open projects as top-level tabs. Closing a project tab stops its terminal sessions and child processes without deleting the project.
- Use the real VS Code Material Icon Theme across the file tree and tabs.
- Search matches both file names and file content automatically with debounce, without pressing Enter.
- Ctrl+P opens and focuses the same unified search; conversations display streamed answers, tool activity, delegated agents and Markdown.
- Edit SQL table rows with primary-key safety.
- Connect to user data sources (PostgreSQL, MySQL/MariaDB, SQL Server, Oracle, ClickHouse, Cassandra, MongoDB, Redis, Elasticsearch and Neo4j), inspect schemas, run queries and inspect results. The app itself stores everything in SQLite.
- Configure each Jeff with its own instructions, skills, tool allowlist and a view of the files it actually created; conversations show files created in that channel.
- Run one Jeff per project with Jeff's native Rust harness, connecting directly to OpenAI, Anthropic, Ollama or compatible model APIs.
- Search and read the live web with Firecrawl (`web_search`, `web_scrape`), cached locally; results are bounded so they do not flood the conversation.
- Ask code questions through a local CodeGraph index (`codebase_explore`, `codebase_query`, `codebase_impact`); the CLI runs in the project root with a capped output, and no code leaves the machine.
- Configure the AI URL, API key and model in Settings → AI; API keys are encrypted at rest.
- Manage direct model connections and encrypted API keys from Settings → AI. The **Conexões de IA** tab adds named provider connections. Native MCP supports local stdio commands and remote Streamable HTTP endpoints with optional bearer tokens. Tool execution, delegation, cancellation, history and compaction belong to Jeff's backend.
- Enable editor autocomplete with an automatic lightweight model or a specific autocomplete model in Settings → AI.
- Add server folders as workspace roots in Settings → Workspace.
- Switch between projects without losing the state of the current one.
- Use the same backend from the browser, desktop app and Tauri Android client.
- Get an in-app toast when a new release is available; the button updates the server and reloads connected web clients.
- Receive in-app AI response notifications and Android push notifications through Firebase Cloud Messaging, including when the app is closed.
- Download the next desktop installer directly from the update toast, with checksum verification. Windows publishes both NSIS and MSI installers, and the toast prefers NSIS.
- Run desktop local mode with optional LAN sharing, show a one-time pairing QR, and open the same local workspace from the Android app by scanning it.
- Use a native-titlebar-only desktop shell with a compact header containing menus, project selector, editor status, and an agent rail.
- Discover agent capabilities through a compact tool catalog (`tool_search`, `tool_describe`, `tool_call`) instead of dumping every schema into the prompt.
- Personalize the web app with light/dark themes, the Jeff blue accent, sidebar width, editor and terminal typography, tab styles, and three global icon sets: Material, Phosphor Fill and Remix Fill. The icon choice applies to the entire interface and the file tree. Drag the sidebar, agent dock and terminal edges to resize them.

## Fases do port do OpenBot

O plano completo está em [`docs/plano-bot-orquestrador.md`](docs/plano-bot-orquestrador.md). Estado atual:

| Fase | Entrega | Estado |
| --- | --- | --- |
| 0 | DM com OpenCode funcional; fim das threads na UI; ícones de browser/terminal/arquivos/banco no topo da conversa, com brilho quando o bot usa | ✅ |
| 1 | Visual único de conversa no estilo Discord para DMs e canais de texto | ✅ (parcial: cartão de setup ainda aparece) |
| 2 | Atividade do bot em tempo real: cada ferramenta usada vira um evento na sala; ícones do topo acendem enquanto browser/terminal/arquivos estão em uso | ✅ |
| 3 | Tela **Meu Jeff**: perfil, skills, ferramentas, memória, rotinas e painéis de cada bot | ✅ |
| 4 | Bot cria rotinas e painéis como ferramentas (`create_routine`, `create_panel`) | ✅ |
| 5 | Browser/terminal/arquivos com catálogo unificado (`GET /api/tools`), sessões estáveis por engine e indicadores no cabeçalho | ✅ |

O catálogo único fica em `backend/src/features/tools/mod.rs`; todos os engines informam ao Jeff quais ferramentas usaram, e cada bot mantém uma sessão por harness mesmo depois de trocar de engine.

Cada entrega gera um turno com eventos `turn.started`, `assistant.delta`, `assistant.reasoning`, `tool.*` e `turn.completed`/`turn.failed`, transmitidos ao navegador por `GET /api/projects/{id}/rooms/{room}/events/stream`. A interface mostra o texto e as ferramentas enquanto o bot trabalha. Os prints de todas as telas desktop ficam em `docs/screenshots/`. A tela **Meu Jeff** abre modais de criação e edição no mesmo padrão do onboarding; a conversa mostra avatar e nome sem prefixo “BOT”, e o composer aceita anexos (salvos no projeto e referenciados na mensagem).
| 6 | Verificação com dev, screenshots, rotinas e conversa real com o bot | ✅ |

O erro `Expected a string starting with "ses" at ["sessionID"]` nas DMs vinha de um UUID v4 passado ao OpenCode. O Jeff agora gera IDs de sessão com o prefixo exigido pelo harness (`cli::opencode_session_id`) e normaliza sessões antigas inválidas.

## Repository layout

```text
backend/           Rust API; app composition, platform and feature modules
web/               React workbench; app, features and shared UI
desktop/           Tauri desktop entrypoint and packaging
mobile/            Tauri Android entrypoint, Kotlin and push integration
landing/site/      Published static landing page
landing/preview/   Independent React landing preview
packages/launcher/ Shared native launcher interface
packages/native/   Shared Tauri runtime source
packages/brand/    Brand assets and BrandMark
packages/ui/       Shared React UI primitives
packages/icons/    Shared icon components
scripts/           Development helpers
```

The backend embeds only the application. The landing page is never installed, embedded, released or served by the Jeff server.

Asset copies (file icons and brand) happen in each Vite config, so `npm run dev`/`npm run build` need no pre-step. Release versioning and component detection are inline steps in `.github/workflows/release.yml`.

## Architecture

```text
Browser (React)                     Tauri (desktop + Android)
        │                                    │
        └──────────── HTTPS / WSS ───────────┘
                          │
                    jeff (Rust)
        ├── auth and sessions
        ├── projects and workspace files
        ├── terminal (PTY over WebSocket)
        ├── database gateway
        ├── native agent runtime and direct model providers
        └── web target registry
                          │
        repositories · SQLite (app data) · user databases · model APIs
```

The Rust server is the only component that touches repositories, database credentials and shells. Clients are thin: they render tabs and stream data. The browser build is embedded in the Rust binary; desktop and Android clients use the same API. Desktop local mode embeds the Rust server in the Tauri process itself, so no separate server process is started.

## Security

- Passwords use Argon2id; sessions are stored as token hashes.
- Browser sessions use `HttpOnly`, `Secure` and `SameSite=Strict` cookies when `JEFF_SECURE_COOKIES=true`.
- Cookie-authenticated mutations require a double-submit CSRF token.
- Login and API endpoints have per-client rate limits.
- `X-Forwarded-For` is only trusted from loopback or the CIDRs in `JEFF_TRUSTED_PROXIES`.
- Model and MCP credentials are managed by the backend and are not exposed to the browser or model prompts.
- API responses use `Cache-Control: no-store` and responses are protected against framing.

## Run it

### Requirements

- Rust stable (1.90+ recommended)
- Node.js 22+
- Linux or macOS

### Development

```sh
cp .env.example .env
cargo run --manifest-path backend/Cargo.toml --bin jeff
```

In another terminal:

```sh
npm install
npm run dev:web
```

Landing source, separately (not part of the installable app):

```sh
npm run dev:landing
```

App: `http://localhost:5173/app/`. Landing source: `http://localhost:5174/`.

### Production build

```sh
make build
./bin/jeff
```

`make build` builds `web` and embeds it into the Rust binary. Open `http://127.0.0.1:8787`.

### One-command install

On a Debian/Ubuntu server or LXC:

```sh
curl -fsSL https://github.com/ferforastieri/jeff/releases/latest/download/install.sh | sudo sh
```

The installer creates the `jeff` user, installs the binary, creates a systemd
service and starts Jeff on port `8787`. The first account is created in the
app with email and password; it becomes the workspace admin. The installer also
installs the root-owned update helper used by the in-app update toast.

This is the only supported server installation. The desktop app is a client;
its self-hosted local mode embeds the same backend but is installed with the
desktop package. Android is a remote-only client.

The app data lives in a SQLite file under `JEFF_DATA_DIR` (`/var/lib/jeff/jeff.db`
by default). There is no database service to install or start. Stop Jeff before
copying `jeff.db` so SQLite checkpoints the WAL; a running copy must include the
`-wal` and `-shm` files.

The server installer can also provision a development environment on the
server, where Jeff's terminal and tools actually run:

```sh
curl -fsSL .../install.sh | sudo sh -s -- --components git,node,pnpm,rust,go,python
```

Use `--components all` or `--no-components`. The desktop launcher offers the
same optional tool selection for local workspaces; remote desktop, web and
mobile clients never install toolchains on the client machine.

### Releases

Every successful CI run on `main` publishes the next GitHub release
automatically. The version bump follows Conventional Commits across the commits
since the latest release:

- `fix:` — patch (`0.8.10` → `0.8.11`)
- `feat:` — small feature, minor (`0.8.10` → `0.9.0`)
- `feat!:` or `BREAKING CHANGE:` — large feature, major (`0.8.10` → `1.0.0`)
- other commit types — patch

The pipeline creates the tag, builds the server, APK and desktop installers, and
publishes the release. It never deploys to a server by itself.

Servers installed with `install.sh` expose an update toast when a newer release
exists. Clicking **Update** writes an authenticated update request; the
root-owned helper runs the same `install.sh` release flow, checks health and
rolls back on failure.

On the Android APK, the same action also asks Android's DownloadManager for the
latest signed APK. The first APK that contains this downloader must be installed
manually from the release; subsequent updates can download the next APK from the
toast. Installing the downloaded APK still requires the normal Android prompt.

### Desktop

Install the Windows or Linux package from the [latest release](https://github.com/ferforastieri/jeff/releases/latest). Desktop local mode is a self-hosted runtime embedded in the desktop package: it asks for a workspace folder, starts the same Rust backend, and updates with the desktop installer. Server mode asks only for a URL on first use and reconnects to the last server on later launches. The launcher also offers an optional development-environment installer for Git, Node.js, pnpm, Rust, Go and Python. The local backend keeps its master key and SQLite database under the app data directory; there is no database service to start.

The desktop and Android entrypoints share `packages/launcher/` and `packages/native/`; Android remains remote-only and does not compile the embedded server. Windows ships a Jeff-branded NSIS installer (per-user or per-machine, directory and shortcut choices, Portuguese/English/Spanish, MIT license) and an equivalent WiX MSI, both with the current brand artwork.

### Desktop and Android

Signed Android APKs are published on [GitHub Releases](https://github.com/ferforastieri/jeff/releases). They are remote-only.

The Tauri entrypoints live in `desktop/` and `mobile/`. The desktop can connect to a Jeff server or run the embedded local Rust backend. On Android it is a remote-only client: the WebView connects to the Jeff server URL configured on the launcher, and no local server or terminal runs on the phone.

For Android development, install JDK 21, Android SDK 36 and NDK 28.2, then:

```sh
npm ci
cd mobile
npm run icons
npm run tauri -- android build --debug --apk --target aarch64
```

The generated Android project is committed in `src-tauri/gen/android`; release signing reads the `ANDROID_KEYSTORE_*` environment variables. The Firebase client config (`app/google-services.json`) is not in git: CI writes it from the `GOOGLE_SERVICES_JSON` secret, and local Android builds expect a copy of that file at the same path (ignored by git). Use LAN, VPN or Tailscale for the server URL; do not expose the server directly to the internet.

## Configuration

| Variable | Default | Purpose |
| --- | --- | --- |
| `JEFF_ADDR` | `127.0.0.1:8787` | HTTP listen address |
| `JEFF_DATA_DIR` | `./data` | Master key, runtime data and the `jeff.db` SQLite file |
| `JEFF_WORKSPACES` | `/workspaces` | Colon-separated roots that projects may use |
| `JEFF_SECURE_COOKIES` | `false` | Require HTTPS for browser sessions; the installer sets `true` |
| `JEFF_TRUSTED_PROXIES` | empty | Comma-separated proxy IPs/CIDRs allowed to supply `X-Forwarded-For` |
| `JEFF_FIREBASE_CREDENTIALS_FILE` | empty | Firebase service-account JSON used by the server for Android push |
| `JEFF_FIREBASE_PROJECT_ID` | service-account project | Firebase project ID for Cloud Messaging |
| `JEFF_WEB_DIR` | embedded build | Serve a web build from disk in development |
| `JEFF_CHROMIUM` | auto-detected | Chromium binary used by the agent's visible browser |
| `JEFF_CODEGRAPH_BIN` | `codegraph` | CodeGraph CLI used by the native `codebase_*` agent tools; run `codegraph init` in each project |
| `JEFF_FIRECRAWL_API_KEY` | empty | Optional Firecrawl API key for `web_search`/`web_scrape`; higher rate limits than keyless access |
| `JEFF_UPDATE_REPO` | `ferforastieri/jeff` | GitHub repository used by the in-app update check |
| `JEFF_DEV_COMPONENTS` | empty | Server installer only: `git,node,pnpm,rust,go,python`, `all`, or `none` |

## Security

Jeff can read files, open shells and reach databases. Treat it as a remote administration tool:

- bind it to localhost, LAN or a VPN;
- put TLS in front of it;
- use a strong password and keep the data directory private;
- do not publish it on the public internet.

## License

MIT.

## Desktop

The client lives in `desktop/` and uses Tauri 2. The same project builds Windows and Linux installers, with a Tauri Android target for mobile. Server mode accepts any Jeff server URL; local mode embeds the Rust backend in the Tauri process, asks for a workspace folder, serves the UI on loopback (or on the LAN when phone pairing is enabled), and shuts the backend down when the app exits. Windows local terminals use ConPTY; Linux uses a PTY.
