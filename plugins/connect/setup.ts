/**
 * How an AI client reaches this map, built from where this server is. Plain
 * data, no I/O: the server plugin hands it to the page, and the tests check
 * it. Nothing is written into any folder (#129): a client reaches a map
 * through MCP alone, by the relay on the person's computer
 * (relay/README.md) or, for a map elsewhere, its MCP address and a token.
 *
 * A token is never in it. Where the server wants one, the texts hold
 * `TOKEN`, and the page puts the person's own in when they make one.
 */

/** Stands for the person's token in the texts until they make one. */
export const TOKEN = "<token>";

/** The one line that gives every AI tool on this computer the relay, reaching maps served here (scripts/archipelago.ts `connect`). */
export const LOCAL = "npm run map -- connect --local";

/** The SDK package on npm (scripts/sdk-package.ts `PACKAGE_NAME`): it runs connect with no clone. */
export const SDK = "archipelago-sdk";

/** The host connect links to when given none (relay/accounts.ts `HOST`). */
export const DEFAULT_HOST = "https://app.archipelago.tools";

/**
 * The one line that gives every AI tool on a computer the relay and links it to an account on a host
 * (relay/README.md), from npm, with no clone: `--host` only for a host other than the default.
 */
export const linkLine = (host: string) => {
  const h = host.replace(/\/+$/, "");
  return `npx ${SDK} connect${h === DEFAULT_HOST ? "" : ` --host ${h}`}`;
};

export interface Where {
  /** The adapter's `/mcp`. */
  mcp: string;
  /** Whether the server wants a token: the texts then hold `TOKEN`. */
  token: boolean;
  /** The name the MCP server is added under. */
  name?: string;
  /** On a guest map: where the guest goes to keep it (sign-up). */
  save?: string;
  /** On a guest map: where someone with an account signs in instead. */
  signin?: string;
  /** On a map behind sign-in: the signed-in person's account page (sign out, tokens, other maps). */
  account?: string;
  /** Where the page asks for a token (a path, POST `{name}` → `{name, token}`), instead of `connect.token`. */
  tokenAt?: string;
  /** On a server run from a checkout on this machine: the checkout, where `LOCAL` is run. */
  folder?: string;
  /** Behind a host that links computers to accounts: its address, for `npx archipelago-sdk connect --host` (`linkLine`). */
  host?: string;
  /** On a server run from a checkout: the map's name, when it is served by one, for `plugins add --map`. */
  map?: string;
}

export interface Setup {
  /** One line for a terminal: Claude Code's MCP entry for this map, with its token where it takes one. */
  mcp: string;
  /** Whether the texts hold `TOKEN`. */
  token: boolean;
  mcpUrl: string;
  /** On a server run from a checkout: the line that connects every AI tool here (`LOCAL`), and where to run it. */
  local?: { line: string; folder: string };
  /** Behind a host that links computers: the line that links one and gives every AI tool on it the relay. The MCP line is then the way by hand. */
  link?: string;
  /** On a guest map: where the guest goes to keep it. */
  save?: string;
  /** On a guest map: where someone with an account signs in instead. */
  signin?: string;
  /** On a map behind sign-in: the signed-in person's account page. */
  account?: string;
  /** Where the page asks for a token, when not through `connect.token`. */
  tokenAt?: string;
  /**
   * The one thing a person copies: a prompt for their AI tool, which connects itself to this map, then helps
   * them make their first plugin and put it on the map (`prompt`). Holds `TOKEN` where the server takes one.
   */
  prompt: string;
}

/**
 * What a client sends this map, for a person to read before they connect:
 * only its calls of the map's tools, and what the agent put in them.
 */
export function sends(mcpUrl: string): string {
  const u = new URL(mcpUrl);
  const local = ["127.0.0.1", "localhost", "[::1]"].includes(u.hostname);
  return (
    `A connected AI tool sends this map, ${local ? "on this computer" : `at ${u.host}`}, only its calls of the map's tools (recall, remember, forget, do) and what it put in them: ` +
    "never your files, prompts or its other work. Undo takes back what it remembered, not what it was told."
  );
}

const quote = (s: string) => (/[\s"]/.test(s) ? `"${s.replaceAll('"', '\\"')}"` : s);

/** The MCP line, and on a local server the line that connects every AI tool, for where this server is. */
export function setup(w: Where): Setup {
  const name = w.name ?? "archipelago";
  const header = w.token ? ` --header ${quote(`Authorization: Bearer ${TOKEN}`)}` : "";
  return {
    mcp: `claude mcp add --scope user --transport http ${name} ${w.mcp}${header}`,
    token: w.token,
    mcpUrl: w.mcp,
    ...(w.folder ? { local: { line: LOCAL, folder: w.folder } } : {}),
    ...(w.host ? { link: linkLine(w.host) } : {}),
    ...(w.save ? { save: w.save } : {}),
    ...(w.signin ? { signin: w.signin } : {}),
    ...(w.account ? { account: w.account } : {}),
    ...(w.tokenAt ? { tokenAt: w.tokenAt } : {}),
    prompt: prompt(w),
  };
}

/** The SDK from npm, the newest, with no question asked by npx (an agent's shell has no one to answer it). */
export const NPX = `npx -y ${SDK}@latest`;

/**
 * Node, which every command in the prompt runs on: checked first, and installed by the AI tool itself when it is
 * missing or older, since an AI tool (the Claude desktop app, Claude Code's own installer) doesn't need it.
 */
export const NODE =
  "You need Node 22.18 or later: check with node -v. If it is missing or older, install the current LTS yourself: " +
  "on Windows, winget install OpenJS.NodeJS.LTS; on macOS, brew install node (or the installer from nodejs.org); on Linux, nvm (nvm install --lts) or the system's package manager. " +
  "A shell opened before the install may not find it yet: then use its full path (on Windows, C:\\Program Files\\nodejs\\npx.cmd) or a new shell, and check node -v again before you go on.";

/**
 * The prompt a person pastes into their AI tool: the one way to start. The tool connects itself to this map
 * (the relay's line on this computer, the account link behind a host, or the MCP entry by hand), then helps the
 * person make a first plugin (`archipelago-sdk new`) and puts it on the map, asking only where a person must
 * choose or approve. Plain text, read by an agent and by a person alike.
 */
export function prompt(w: Where): string {
  const name = w.name ?? "archipelago";
  const local = !!w.folder;
  const host = !local && w.host ? w.host.replace(/\/+$/, "") : undefined;
  const linkCmd = host ? `${NPX} connect${host === DEFAULT_HOST ? "" : ` --host ${host}`}` : "";
  const chat = (stop: string) =>
    `If you can't run commands on my computer (you are a chat app, such as claude.ai or ChatGPT), tell me instead to add a custom connector with the address ${w.mcp} ` +
    `(claude.ai: Settings, Connectors, Add custom connector; ChatGPT: Plugins, Add custom MCP server), and ${stop}`;
  const connect = local
    ? [
        NODE,
        `Run: ${NPX} connect --local`,
        "It gives every AI tool on this computer (Claude Code, Codex, Cursor, Gemini CLI) one entry in its user-level settings, which reaches the maps served here. Nothing is written into any repository.",
        `Then run: ${NPX} status. It says which map sessions reach.`,
      ]
    : host
      ? [
          chat("stop there: making a plugin needs an AI tool that runs commands, such as Claude Code."),
          NODE,
          "Before you run the next command, tell me that a page will open in my browser where I approve this computer.",
          `Run: ${linkCmd}`,
          "It prints a code and opens the page, then waits up to 10 minutes for me to approve: run it so it can wait that long (a 10-minute timeout, or in the background), and show me the code and the address it prints. " +
            "Then it gives every AI tool on this computer (Claude Code, Codex, Cursor, Gemini CLI) one entry in its user-level settings, which reaches my maps from any folder. Nothing is written into any repository.",
          `Then run: ${NPX} status. It says which map sessions reach.`,
        ]
      : [
          `Add an MCP server named ${name}, over HTTP, at ${w.mcp}${w.token ? `, with the header "Authorization: Bearer ${TOKEN}"` : ""}, in your user-level settings, not in a repository.`,
          `In Claude Code that is: claude mcp add --scope user --transport http ${name} ${w.mcp}${w.token ? ` --header "Authorization: Bearer ${TOKEN}"` : ""}`,
          ...(w.mcp.startsWith("https://") ? [chat("skip step 2: making a plugin needs an AI tool that runs commands, such as Claude Code.")] : []),
        ];
  const mapFlag = w.map ? ` --map ${w.map}` : "";
  const putOn = local
    ? [
        `In ${w.folder}, run: npm run map -- plugins add <the plugin's folder>${mapFlag}`,
        w.map
          ? `Then restart the map so it loads it: npm run map -- down ${w.map}, then npm run map -- serve --map ${w.map}. Tell me where it is served.`
          : "Then tell me to restart the map, so it loads the plugin on its next start.",
      ]
    : host
      ? [
          "Ask me before you create a GitHub repository. Then push the plugin's folder to a new repository named after the plugin.",
          `Then tell me how to add it, in these words: on my map's page, click "Add a plugin" on Home (or Settings, then Plugins), paste the repository's address (https://github.com/<owner>/<name>) and press Add. A private repository's card then says "Waiting on you": press "Give access on GitHub" once. After each push, press Reload on its card. My map then runs it, sandboxed. If there is no Add there, my map doesn't run plugins: the person who runs it turns that on.`,
          "In a new session, with the map's tools, you can do this yourself, after asking me: do plugins.add with { from: <the repository's address> }, and plugins.reload with { name } after a push. Giving access on GitHub stays mine.",
        ]
      : ["Ask me how plugins are added to this map: the person who runs it adds them."];
  const steps = (lines: string[]) => lines.map((l) => `- ${l}`).join("\n");
  return [
    "Set me up with Archipelago, a map my AI tools and I keep together: connect yourself to it, then help me make my first plugin for it. Do each step yourself, and ask me only where a step says so.",
    "",
    "1. Connect to my map",
    steps(connect),
    "",
    "2. Make my first plugin",
    steps([
      "Ask me what I would like the map to do that it doesn't yet. One sentence is enough; if I have no idea, suggest two or three small ones from what you know of my work.",
      "Ask me which folder I keep code in, and make the plugin there, never in a temporary folder.",
      `There, run: ${NPX} new <name> (a short name, lower case, with dashes). Then cd into it and npm install.`,
      "Read the AGENTS.md it wrote, and follow it. Change the example it made into what I asked for, built from the map's own parts.",
      "Run npm run check and npm test until both pass. Then npm run try: it runs the plugin on a map of its own. Give me its address to look at, and stop it when I'm done.",
    ]),
    "",
    "3. Put it on my map",
    steps(putOn),
    "",
    "4. Finish",
    steps([
      "Tell me what you did, in a few lines, and to start a new session of you, in any folder: this one can't see the map's tools until it starts again.",
      "In a new session the map's tools are recall, remember, forget and do. My map's page shows each session as it begins.",
    ]),
  ].join("\n");
}

/** A text with the person's token put in. */
export const withToken = (text: string, token: string | undefined) => (token ? text.replaceAll(TOKEN, token) : text);
