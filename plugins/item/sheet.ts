/** The item page's sheet: style tokens only. */
import { sheet } from "../../spec/style.ts";

export const STYLE = sheet(`
.ip { padding:var(--space-4) 0 var(--space-5); line-height:var(--leading); container:ip / inline-size; }
.ip-head { display:flex; gap:var(--space-3); align-items:flex-start; padding:var(--space-2) var(--space-5) var(--space-2); }
.ip-head .t { flex:1; min-width:0; font-weight:var(--bold); font-size:var(--text-l); letter-spacing:-0.01em; line-height:1.3; overflow-wrap:anywhere; display:-webkit-box; -webkit-line-clamp:3; -webkit-box-orient:vertical; overflow:hidden; }
.ip-x { font:inherit; background:none; border:0; color:var(--dim); cursor:pointer; padding:0 var(--space-2); }
.ip-x:hover { color:var(--fg); }
.ip-mk { width:1.1em; text-align:center; flex:none; display:inline-block; }
.ip-mk.s-fresh { color:var(--mark-fresh); } .ip-mk.s-moving { color:var(--mark-moving); } .ip-mk.s-done { color:var(--mark-done); } .ip-mk.s-gone { color:var(--mark-gone); }
.ip-sub { display:flex; flex-wrap:wrap; align-items:center; gap:var(--space-1) var(--space-4); padding:0 var(--space-5) var(--space-4); color:var(--dim); font-size:var(--text-m); }
.ip-acts { padding:var(--space-3) var(--space-5) 0; display:flex; flex-wrap:wrap; gap:var(--space-3); }
.ip-acts:empty { display:none; }
/* What another plugin offers for the item (merge, share, forget): quiet words in a row, not a wall of buttons; a fill's own primary button keeps its look. */
.ip-acts { column-gap:var(--space-5); }
.ip-acts .ui-btn:not(.primary) { background:none; border:0; padding:var(--space-1) 0; color:var(--dim); }
.ip-acts .ui-btn:not(.primary):hover:not(:disabled) { color:var(--fg); }
.ip-fields { display:grid; grid-template-columns:minmax(6rem, max-content) minmax(0, 1fr); gap:var(--space-2) var(--space-4); margin:0; padding:0 var(--space-5) var(--space-2); font-size:var(--text-m); }
.ip-fields dt { color:var(--dim); white-space:nowrap; overflow:hidden; text-overflow:ellipsis; max-width:10rem; }
.ip-fields dd { margin:0; min-width:0; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; font-variant-numeric:tabular-nums; }
.ip-label { margin-top:var(--space-4); padding:var(--space-4) var(--space-5) var(--space-2); border-top:1px solid var(--line); color:var(--fg); font-size:var(--text-m); font-weight:var(--bold); }
.ip-fold { display:flex; gap:var(--space-2); align-items:center; width:100%; text-align:left; font-family:inherit; background:none; border-left:0; border-right:0; border-bottom:0; cursor:pointer; }
.ip-fold svg { width:12px; height:12px; transition:transform .15s ease-out; }
.ip-fold[aria-expanded="true"] svg { transform:rotate(90deg); }
.ip-fold:hover { color:var(--fg); }
.ip-note { margin:var(--space-1) var(--space-5) var(--space-2); }
.ip-note p { margin:0 0 var(--space-2); }
.ip-note ul, .ip-note ol { margin:0 0 var(--space-2); padding-left:1.3em; }
.ip-note blockquote { margin:0 0 var(--space-2); padding-left:var(--space-3); border-left:2px solid var(--line); color:var(--dim); }
.ip-note pre { margin:0 0 var(--space-2); font-family:var(--mono); font-size:var(--text-s); white-space:pre-wrap; background:var(--panel); padding:var(--space-2); border-radius:var(--radius); }
.ip-note code { font-family:var(--mono); font-size:.92em; background:var(--panel); padding:0 3px; border-radius:var(--radius); }
.ip-pic { display:block; margin:var(--space-2) 0; }
.ip-pic img { display:block; box-sizing:border-box; max-width:100%; height:auto; border:1px solid var(--line); border-radius:var(--radius); }
.ip-cap { display:block; margin-top:var(--space-1); color:var(--dim); font-size:var(--text-s); }
.ip-note table { border-collapse:collapse; margin:0 0 var(--space-2); font-size:var(--text-s); }
.ip-note th, .ip-note td { border-bottom:1px solid var(--line); padding:1px var(--space-2); text-align:left; vertical-align:top; }
.ip-fold { margin:0 0 var(--space-1); }
.ip-fold > summary { cursor:pointer; font-weight:var(--bold); list-style:none; }
.ip-fold > summary::-webkit-details-marker { display:none; }
.ip-fold > summary::before { content:""; display:inline-block; width:10px; height:10px; margin-right:calc(1em - 10px); background:var(--dim); -webkit-mask:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='black' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4.5 2.5 8 6l-3.5 3.5'/%3E%3C/svg%3E\") center / contain no-repeat; mask:url(\"data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 12 12' fill='none' stroke='black' stroke-width='1.6' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M4.5 2.5 8 6l-3.5 3.5'/%3E%3C/svg%3E\") center / contain no-repeat; transition:transform .15s ease-out; }
.ip-fold[open] > summary::before { transform:rotate(90deg); }
.ip-fold[open] > summary { margin-bottom:var(--space-1); }
.ip-fold > :not(summary) { margin-left:1em; }
.ip-ref { cursor:pointer; color:inherit; text-decoration:underline; text-decoration-color:var(--line); text-underline-offset:2px; }
.ip-ref:hover { text-decoration-color:var(--fg); }
.ip-ref .ip-mk { width:auto; margin-right:2px; font-size:.85em; }
.ip-near { padding:0 var(--space-5); display:flex; flex-direction:column; gap:var(--space-2); font-size:var(--text-m); }
.ip-kind { color:var(--dim); font-size:var(--text-s); }
.ip-end { display:flex; gap:var(--space-2); align-items:baseline; cursor:pointer; padding:1px var(--space-2); border-radius:var(--radius); white-space:nowrap; }
.ip-end .v { min-width:0; overflow:hidden; text-overflow:ellipsis; }
.ip-end:hover { background:color-mix(in srgb, var(--pick) 14%, transparent); }
.ip-more { font:inherit; font-size:var(--text-s); background:none; border:0; color:var(--dim); cursor:pointer; padding:0 var(--space-2); text-align:left; }
.ip-more:hover { color:var(--fg); }
.ip-hist { padding:0 var(--space-5); display:flex; flex-direction:column; gap:var(--space-2); }
.ip-change { border-left:2px solid var(--line); padding:0 0 0 var(--space-3); }
.ip-change.undone { opacity:.55; }
.ip-change.undone .ip-line { text-decoration:line-through; }
.ip-change-head { display:flex; gap:var(--space-2); align-items:baseline; font-size:var(--text-s); }
.ip-who { font-weight:var(--bold); }
.ip-right { margin-left:auto; }
.ip-why { font-size:var(--text-s); color:var(--dim); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ip-line { font-size:var(--text-s); overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
.ip-refused { font-size:var(--text-s); color:var(--failed); }
.ip-undo { font:inherit; font-size:var(--text-s); background:none; border:0; color:var(--pick); padding:0; cursor:pointer; text-decoration:underline; text-underline-offset:2px; }
.ip-undo:hover { color:var(--fg); }
.ip-dim { color:var(--dim); }
.ip-foot { margin-top:var(--space-4); border-top:1px solid var(--line); }
.ip-id { padding:var(--space-4) var(--space-5) 0; color:var(--quiet); font-size:var(--text-xs); font-family:var(--mono); }
.ip-btn { font:inherit; background:var(--bg); border:1px solid var(--control-line); color:var(--control-fg); border-radius:var(--radius); padding:var(--space-2) var(--space-4); cursor:pointer; }
.ip-btn:hover { border-color:var(--fg); }
@container ip (max-width: 20rem) { .ip-fields { grid-template-columns:minmax(0, 1fr); gap:0; } .ip-fields dd { margin-bottom:var(--space-2); } }
`);
