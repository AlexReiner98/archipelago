/**
 * The page host of boxes (spec/box.md): fills each box's slot with a
 * sandboxed frame from the box server's origin, and answers its messages.
 * A message is a box's by the window it came from, never by what it says.
 * Calls go to the bridge as the plugin (`boxActor`), never as the person at
 * the page; only `BOX_CALLS` pass. The tokens go to each frame on `ready`
 * and whenever they change.
 *
 * One entry of this plugin per plugin folder that declares boxes
 * (runtime/folders.ts `boxEntries`), with the bridge's address added by the
 * page (app/boot.ts).
 */
import { h } from "preact";
import { useCallback, useRef } from "preact/hooks";
import htm from "htm";
import { BOX_CALLS, boxActor, CHANNEL, SANDBOX, type BoxAnswer, type BoxDef, type BoxTokens } from "../../spec/box.ts";
import type { Actor, Json } from "../../spec/common.ts";
import type { SlotFill } from "../../spec/slot.ts";
import { CHANGED, TOKENS } from "../../spec/style.ts";
import type { Context, Plugin } from "../../runtime/core.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export interface BoxHostConfig {
  /** The plugin folder's name: who its boxes act as. */
  plugin: string;
  /** The repository the plugin came from (`acme/job-search`), when the host knows it: the views menu shows it (plugins/views). */
  repo?: string;
  boxes: BoxDef[];
  /** The box server, ending in `/`: a box's frame is `<origin><plugin>/<src>`. */
  origin: string;
  /** The bridge, ending in `/` (app/boot.ts adds it). */
  bridge?: string;
}

/** Calls the map as an actor: what the host hands a box's calls to. */
export type CallAs = (actor: Actor, key: string, method: string, args: Json[]) => Promise<Json>;

/**
 * Answers one message from a box, or undefined when it is no call: what
 * isn't in `BOX_CALLS` is refused here, and nothing is called.
 */
export async function answer(plugin: string, msg: unknown, call: CallAs): Promise<BoxAnswer | undefined> {
  const m = msg as { channel?: unknown; id?: unknown; key?: unknown; method?: unknown; args?: unknown };
  if (!m || typeof m !== "object" || m.channel !== CHANNEL || typeof m.id !== "number" || typeof m.key !== "string") return undefined;
  const at = { channel: CHANNEL, id: m.id } as const;
  if (typeof m.method !== "string" || !Object.hasOwn(BOX_CALLS, m.key) || !BOX_CALLS[m.key]!.includes(m.method))
    return { ...at, error: `a box may not call ${m.key}.${String(m.method)}` };
  if (!Array.isArray(m.args)) return { ...at, error: "args: a list" };
  let args = m.args as Json[];
  if (m.key === "action.invoke") {
    // On the box's own judgment: no person told it, whatever it says.
    const inv = args[0] as { authority?: { basis?: unknown } } | null;
    if (!inv || typeof inv !== "object" || Array.isArray(inv)) return { ...at, error: "invoke: { action, input, reason }" };
    const basis = typeof inv.authority?.basis === "string" ? inv.authority.basis : `the ${plugin} box`;
    args = [{ ...(inv as Record<string, Json>), authority: { of: "agent", basis } }];
  }
  try {
    return { ...at, value: await call(boxActor(plugin), m.key, m.method, args) };
  } catch (err) {
    const refusal = (err as { refusal?: Json }).refusal;
    return { ...at, error: (err as Error).message ?? String(err), ...(refusal ? { refusal } : {}) };
  }
}

/** The bridge's `/call`, naming the actor (plugins/bridge/server.ts `agentActor`). */
export const bridgeCall = (bridge: string, f: typeof fetch = fetch): CallAs => async (actor, key, method, args) => {
  const res = await f(bridge + "call", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key, method, args, actor }) });
  const out = (await res.json()) as { value?: Json; error?: string; refusal?: Json };
  if (out.error !== undefined) throw Object.assign(new Error(out.error), out.refusal ? { refusal: out.refusal } : {});
  return out.value ?? null;
};

/**
 * Every token as the page has it at `el`: its value there, else its plain
 * one. Raw, quotes kept, as a custom property holds it.
 */
export function tokensAt(get: (name: string) => string): Record<string, string> {
  return Object.fromEntries(Object.entries(TOKENS).map(([name, plain]) => [name, get(name).trim() || plain]));
}

const host: Plugin<BoxHostConfig> = {
  id: "box",
  about: "Shows a plugin's own views in a frame of their own.",
  category: "system",
  inject: ["slot.fill"],
  apply(ctx: Context, config: BoxHostConfig) {
    const call = config.bridge ? bridgeCall(config.bridge) : async () => {
      throw new Error("no bridge: this page has no way to the map");
    };
    const frames = new Set<HTMLIFrameElement>();
    const tokensFor = (el: HTMLIFrameElement): BoxTokens => ({
      channel: CHANNEL,
      tokens: tokensAt((name) => getComputedStyle(el).getPropertyValue(`--${name}`)),
    });
    // An opaque origin can't be named: `*`. What goes is the plugin's own answers and the tokens.
    const send = (el: HTMLIFrameElement, m: BoxAnswer | BoxTokens) => el.contentWindow?.postMessage(m, "*");
    const restyle = () => frames.forEach((el) => send(el, tokensFor(el)));

    ctx.effect(() => {
      const onMessage = async (e: MessageEvent) => {
        const el = [...frames].find((f) => f.contentWindow === e.source);
        if (!el) return;
        const m = e.data as { channel?: unknown; ready?: unknown; height?: unknown };
        if (!m || m.channel !== CHANNEL) return;
        if (m.ready === true) return send(el, tokensFor(el));
        if (typeof m.height === "number" && Number.isFinite(m.height)) {
          el.style.height = `${Math.max(0, Math.min(m.height, 10000))}px`;
          return;
        }
        const out = await answer(config.plugin, e.data, call);
        if (out && frames.has(el)) send(el, out);
      };
      const dark = matchMedia("(prefers-color-scheme: dark)");
      addEventListener("message", onMessage);
      document.addEventListener(CHANGED, restyle);
      dark.addEventListener("change", restyle);
      return () => {
        removeEventListener("message", onMessage);
        document.removeEventListener(CHANGED, restyle);
        dark.removeEventListener("change", restyle);
      };
    });

    const fill = ctx.get<SlotFill>("slot.fill");
    for (const box of config.boxes) {
      const src = new URL(`${encodeURIComponent(config.plugin)}/${box.src.replaceAll("\\", "/")}`, config.origin).href;
      const View = () => {
        // Heard from as soon as it is in the page: an effect runs a frame later, and a box that
        // loads sooner says `ready` to no one, so it never gets its tokens.
        const at = useRef<HTMLIFrameElement | null>(null);
        const ref = useCallback((el: HTMLIFrameElement | null) => {
          if (at.current) frames.delete(at.current);
          at.current = el;
          if (el) frames.add(el);
        }, []);
        return html`<iframe
          ref=${ref}
          src=${src}
          sandbox=${SANDBOX}
          referrerpolicy="no-referrer"
          title=${box.title ?? box.name}
          data-box=${`${config.plugin}/${box.name}`}
          style="display:block;width:100%;height:100%;min-height:120px;border:0;background:transparent"
        ></iframe>`;
      };
      fill.fill({ slot: box.slot, name: box.name, ...(box.title ? { title: box.title } : {}), ...(box.when ? { when: box.when } : {}), view: View });
    }
  },
};

export default host;
