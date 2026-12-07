/**
 * Sign-in, page side: who is signed in, as a fact at the end of the top
 * bar: "Signed in as Pat", ticked, and to someone who isn't an owner of a
 * map with owners, "Signed in as Pat: you see what's shared with you";
 * its title says the email, and a click opens the sign-in page, where they
 * sign out. Asks `signin.me` once, and again when the page comes back into
 * view.
 *
 * On a shared map nobody signed in on this browser is sent to the sign-in
 * page at once: every call would be refused. On a map no one signs in to
 * (no `signin.me` on the server) it shows nothing. Injects action.invoke
 * and slot.fill. Writes nothing.
 */
import { h } from "preact";
import { useEffect, useState } from "preact/hooks";
import htm from "htm";
import type { ActionInvoke } from "../../spec/action.ts";
import type { SlotFill } from "../../spec/slot.ts";
import type { Context, Plugin } from "../../runtime/core.ts";
import { addUi, TopItem } from "../../sdk/ui.ts";

const html: (s: TemplateStringsArray, ...v: unknown[]) => any = (htm as unknown as { bind(f: typeof h): any }).bind(h);

export interface SignInViewConfig {
  /** Where the sign-in page is. Default `/bridge/signin`, where a host in front serves the bridge. */
  signin?: string;
}

/** What `signin.me` answers. */
export type Me = { signed_in: true; person: string; name: string; email: string; owner?: boolean; sees?: "all" | "shared" } | { signed_in: false; ways?: string[] };

/** The top bar's fact, or nothing to show. Pure. */
export function lineOf(me: Me | undefined): { text: string; title: string } | undefined {
  if (!me?.signed_in) return undefined;
  const shared = me.sees === "shared";
  const role = me.owner ? "an owner of this map: you see everything on it" : shared ? "on this map: you see what is shared with you, and everything in it" : "on this map";
  return { text: shared ? `Signed in as ${me.name}: you see what's shared with you` : `Signed in as ${me.name}`, title: `You are signed in as ${me.email}, ${role}. Everything you change is recorded as yours.\nClick to sign out.` };
}

const signinView: Plugin<SignInViewConfig> = {
  id: "signin",
  about: "Shows who is signed in to a shared map.",
  category: "system",
  inject: ["action.invoke", "slot.fill"],
  apply(ctx: Context, config: SignInViewConfig = {}) {
    addUi(ctx);
    const page = config.signin ?? "/bridge/signin";
    const invoke = ctx.get<ActionInvoke>("action.invoke");
    let asked: Promise<Me | undefined> | undefined;
    const ask = () =>
      (asked ??= invoke
        .invoke({ action: "signin.me", input: {}, authority: { of: "human", basis: "the page says who is signed in" }, reason: "show who is signed in" })
        .then((out) => (out.ok ? (out.output as unknown as Me) : undefined))
        .catch((err: Error) => {
          // The bridge refuses a shared map's calls until someone signs in: off to sign in.
          if (/Sign in first/.test(err?.message ?? "")) location.assign(page);
          return undefined;
        }));
    const shown = new Set<() => void>();
    ctx.effect(() => {
      const back = () => {
        if (document.visibilityState !== "visible") return;
        asked = undefined;
        for (const on of shown) on();
      };
      document.addEventListener("visibilitychange", back);
      return () => document.removeEventListener("visibilitychange", back);
    });
    const Line = () => {
      const [me, set] = useState<Me | undefined>();
      useEffect(() => {
        let live = true;
        const on = () => void ask().then((x) => live && set(x));
        on();
        shown.add(on);
        return () => {
          live = false;
          shown.delete(on);
        };
      }, []);
      const l = lineOf(me);
      return l ? html`<a class="si-top" href=${page}><${TopItem} tone="done" title=${l.title}>${l.text}</${TopItem}></a>` : null;
    };
    ctx.effect(() => {
      const style = document.createElement("style");
      style.textContent = ".si-top { color:inherit; text-decoration:none; }";
      document.head.append(style);
      return () => style.remove();
    });
    ctx.get<SlotFill>("slot.fill").fill({ slot: "top", name: "signin", view: Line });
    void ask();
  },
};

export default signinView;
