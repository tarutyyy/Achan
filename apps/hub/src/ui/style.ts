export const STYLE = `
:root {
  color-scheme: light dark;
  --bg: light-dark(#f6f4ee, #17191c);
  --panel: light-dark(#fffefa, #1f2226);
  --ink: light-dark(#22252a, #e4e2dc);
  --sub: light-dark(#666a70, #9da1a8);
  --line: light-dark(#dcd8cc, #353a40);
  --link: light-dark(#1d5a8c, #8cc0ea);
  --name: light-dark(#1f7a4d, #7fcfa3);
  --warn: light-dark(#9a4a00, #f0b070);
  --warn-bg: light-dark(#fdf0dc, #38291a);
  --add: light-dark(#e2f3e4, #1d3524);
  --del: light-dark(#fae3e1, #40211f);
}
* { box-sizing: border-box; }
body {
  margin: 0; background: var(--bg); color: var(--ink);
  font: 16px/1.75 system-ui, "Hiragino Sans", "Noto Sans JP", sans-serif;
}
a { color: var(--link); text-underline-offset: 3px; }
a:focus-visible, button:focus-visible, input:focus-visible, textarea:focus-visible, select:focus-visible, summary:focus-visible {
  outline: 2px solid var(--link); outline-offset: 2px;
}
.top { border-bottom: 1px solid var(--line); background: var(--panel); }
.top nav {
  max-width: 60rem; margin: auto; padding: .6rem 1rem;
  display: flex; flex-wrap: wrap; gap: .3rem 1.4rem; align-items: baseline;
}
.top a { text-decoration: none; color: var(--ink); }
.top a[aria-current] { font-weight: 700; box-shadow: 0 2px var(--link); }
.top .brand { font-weight: 700; margin-right: .6rem; }
.top .out { margin-left: auto; color: var(--sub); font-size: .85rem; }
main { max-width: 60rem; margin: auto; padding: 1.5rem 1rem 5rem; }
h1 { font-size: 1.45rem; line-height: 1.4; margin: 0 0 .4rem; overflow-wrap: anywhere; text-wrap: balance; }
h2 { font-size: 1.05rem; margin: 2.2rem 0 .6rem; }
.lead, .meta { color: var(--sub); margin: 0; }
.meta { font-size: .85rem; overflow-wrap: anywhere; }
.rows { list-style: none; margin: .8rem 0; padding: 0; background: var(--panel); border: 1px solid var(--line); border-radius: 6px; }
.rows > li { padding: .65rem .9rem; border-top: 1px solid var(--line); }
.rows > li:first-child { border-top: 0; }
.rows .title { font-weight: 600; text-decoration: none; overflow-wrap: anywhere; }
.rows .title:hover { text-decoration: underline; }
.rows p { margin: .1rem 0 0; }
.empty { color: var(--sub); padding: 1rem 0; }
.tag { display: inline-block; border: 1px solid var(--line); border-radius: 4px; padding: 0 .4rem; font-size: .78rem; color: var(--sub); white-space: nowrap; }
.tag.live { color: var(--name); border-color: currentColor; }
.tag.note { color: var(--warn); border-color: currentColor; }
.alert { background: var(--warn-bg); color: var(--warn); border-radius: 6px; padding: .7rem .9rem; margin: 1rem 0; }
.alert a { color: inherit; }
.post { background: var(--panel); border: 1px solid var(--line); border-radius: 6px; padding: .7rem 1rem; margin: .7rem 0; scroll-margin-top: 1rem; }
.post:target { border-color: var(--link); }
.post header { font-size: .88rem; color: var(--sub); overflow-wrap: anywhere; }
.post header b { color: var(--name); }
.body { overflow-wrap: anywhere; }
.body > :first-child { margin-top: .4rem; }
.body > :last-child { margin-bottom: .2rem; }
.body h1, .body h2, .body h3 { font-size: 1.08rem; margin: 1.2rem 0 .4rem; }
.body pre, .diff { overflow-x: auto; background: var(--bg); border: 1px solid var(--line); border-radius: 4px; padding: .7rem .9rem; font-size: .85rem; line-height: 1.6; }
code { font-family: ui-monospace, "Noto Sans Mono CJK JP", monospace; font-size: .92em; }
.body blockquote { margin: .6rem 0; padding-left: .9rem; border-left: 3px solid var(--line); color: var(--sub); }
.body table { display: block; overflow-x: auto; border-collapse: collapse; }
.body th, .body td { border: 1px solid var(--line); padding: .25rem .6rem; }
.diff { white-space: pre-wrap; overflow-wrap: anywhere; }
.diff span { display: block; }
.diff .add { background: var(--add); }
.diff .del { background: var(--del); }
.diff .skip { color: var(--sub); }
form.search, .actions { display: flex; flex-wrap: wrap; gap: .5rem; margin: 1rem 0; align-items: end; }
input, select, textarea, button { font: inherit; color: inherit; background: var(--panel); border: 1px solid var(--line); border-radius: 5px; padding: .4rem .7rem; }
form.search input { flex: 1 1 14rem; min-width: 0; }
input[type="checkbox"] { padding: 0; accent-color: var(--link); }
textarea { width: 100%; }
.wide { flex: 1 1 100%; }
.wide input { width: 100%; }
.bulk > button { position: sticky; bottom: 1rem; }
button { cursor: pointer; }
button.main { background: var(--link); border-color: var(--link); color: var(--panel); font-weight: 600; }
button.danger { color: var(--warn); border-color: currentColor; }
details { margin: .6rem 0; }
summary { cursor: pointer; }
`;
