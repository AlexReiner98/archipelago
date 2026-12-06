/**
 * The sign-in pages the bridge serves under `/signin` (index.ts): plain
 * HTML, one primary button, in the page's light or dark. Their script reaches
 * the bridge by the page's own path, so they work at `/signin` on the
 * bridge's port and at `/bridge/signin` behind a host. Pure: words in, HTML out.
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);

const STYLE = `
:root { color-scheme: light dark; --ink:#1d1d1f; --soft:#5c5c66; --line:#d6d6dc; --bg:#fafafa; --card:#fff; --go:#2456d6; --on-go:#fff; --bad:#b3261e; }
@media (prefers-color-scheme: dark) { :root { --ink:#ececf1; --soft:#a4a4ae; --line:#3a3a42; --bg:#141418; --card:#1d1d22; --go:#7aa2ff; --on-go:#0b1020; --bad:#ff8a80; } }
* { box-sizing: border-box; }
body { margin:0; min-height:100vh; display:grid; place-items:center; background:var(--bg); color:var(--ink); font:16px/1.5 system-ui, sans-serif; }
main { width:min(26rem, 92vw); background:var(--card); border:1px solid var(--line); border-radius:12px; padding:2rem; }
h1 { font-size:1.35rem; margin:0 0 .5rem; }
p { margin:.5rem 0 1.25rem; color:var(--soft); }
.go, .other { display:block; width:100%; padding:.7rem 1rem; border-radius:8px; font:inherit; font-weight:600; text-align:center; text-decoration:none; cursor:pointer; margin-top:.6rem; }
.go { background:var(--go); color:var(--on-go); border:none; }
.other { background:none; color:var(--ink); border:1px solid var(--line); }
.bad { color:var(--bad); }
`;

const SCRIPT = `
const base = location.pathname.replace(/\\/signin(\\/.*)?$/, "/signin");
const b64u = (b) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\\+/g, "-").replace(/\\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));
const post = async (p, body) => (await fetch(base + p, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) })).json();
const say = (t) => { const e = document.getElementById("said"); e.textContent = t; e.className = "bad"; };
`;

function shell(title: string, body: string, script = ""): string {
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title><style>${STYLE}</style></head><body><main>${body}</main>${script ? `<script type="module">${SCRIPT}${script}</script>` : ""}</body></html>`;
}

/** The page where a person signs in: the host's provider first, a passkey besides. */
export function signInPage(o: { title: string; oidc?: string; passkey: boolean; error?: string; signedIn?: string; home?: string }): string {
  if (o.signedIn) {
    return shell(
      `Signed in to ${o.title}`,
      `<h1>You're signed in to ${esc(o.title)}</h1><p>As ${esc(o.signedIn)}.</p><a class="go" href="${esc(o.home ?? "/app/")}">Open the map</a><button class="other" id="out">Sign out</button><p id="said"></p>`,
      `document.getElementById("out").onclick = async () => { await post("/out", {}); location.reload(); };`,
    );
  }
  const first = o.oidc ? `<a class="go" href="" id="oidc">Sign in with ${esc(o.oidc)}</a>` : "";
  const key = o.passkey ? `<button class="${o.oidc ? "other" : "go"}" id="key">Sign in with a passkey</button>` : "";
  return shell(
    `Sign in to ${o.title}`,
    `<h1>Sign in to ${esc(o.title)}</h1><p${o.error ? ' class="bad"' : ""} id="said">${esc(o.error ?? "This map is shared. Sign in to see it and work on it.")}</p>${first}${key}`,
    `const o = document.getElementById("oidc"); if (o) o.href = base + "/oidc";
const k = document.getElementById("key");
if (k) k.onclick = async () => {
  try {
    const opt = await post("/passkey/options", {});
    if (opt.error) return say(opt.error);
    const c = await navigator.credentials.get({ publicKey: { challenge: unb64u(opt.challenge), rpId: opt.rpId, userVerification: "preferred", timeout: 120000 } });
    const r = c.response;
    const v = await post("/passkey/verify", { hold: opt.hold, id: c.id, clientDataJSON: b64u(r.clientDataJSON), authenticatorData: b64u(r.authenticatorData), signature: b64u(r.signature) });
    if (v.ok) location.href = v.home; else say(v.error);
  } catch (e) { say("No passkey was used. " + (e && e.message ? e.message : "")); }
};`,
  );
}

/** The page an invite link opens: make a passkey, and be signed in. */
export function invitePage(o: { title: string }): string {
  return shell(
    `You're invited to ${o.title}`,
    `<h1>You're invited to ${esc(o.title)}</h1><p id="said">Make a passkey on this device to sign in. You'll use it each time you come back.</p><button class="go" id="make">Make a passkey</button>`,
    `const code = location.hash.slice(1);
if (!code) say("This link has no invite in it. Open the whole link you were sent.");
document.getElementById("make").onclick = async () => {
  try {
    const opt = await post("/invite/options", { code });
    if (opt.error) return say(opt.error);
    const c = await navigator.credentials.create({ publicKey: {
      challenge: unb64u(opt.challenge), rp: { id: opt.rpId, name: opt.rpName },
      user: { id: unb64u(opt.user), name: opt.email, displayName: opt.name },
      pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -8 }, { type: "public-key", alg: -257 }],
      authenticatorSelection: { residentKey: "required", userVerification: "preferred" }, attestation: "none", timeout: 120000 } });
    const r = c.response;
    const v = await post("/invite/verify", { code, hold: opt.hold, id: c.id, clientDataJSON: b64u(r.clientDataJSON), authenticatorData: b64u(r.getAuthenticatorData()), publicKey: b64u(r.getPublicKey()), alg: r.getPublicKeyAlgorithm() });
    if (v.ok) location.href = v.home; else say(v.error);
  } catch (e) { say("No passkey was made. " + (e && e.message ? e.message : "")); }
};`,
  );
}
