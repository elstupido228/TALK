// Автономные страницы модулей (калькулятор, мониторинг): исходник — фрагмент <title>…<style>…</style> + разметка + скрипты.
// Оборачивается в полный документ; при каждом запросе вокруг модуля подставляется меню портала (app/shell.js).
const shell = require("./shell");

const OPEN = "<!--__SHELL_OPEN__-->", CLOSE = "<!--__SHELL_CLOSE__-->";

// JSON внутри <script>: «</script>» и разделители строк U+2028/U+2029 не должны оборвать скрипт.
const LS = String.fromCharCode(0x2028), PS = String.fromCharCode(0x2029), BS = String.fromCharCode(92);
const jsonForScript = (v) => JSON.stringify(v).split("<").join(BS + "u003c").split(LS).join(BS + "u2028").split(PS).join(BS + "u2029");

// Подстановка плейсхолдеров без String.replace (в подставляемом коде встречается «$»); каждый — ровно один раз.
function fill(src, parts) {
  let page = src;
  for (const [ph, val] of Object.entries(parts)) {
    const n = page.split(ph).length - 1;
    if (n !== 1) throw new Error(`плейсхолдер ${ph} встречается ${n} раз(а)`);
    page = page.split(ph).join(val);
  }
  return page;
}

function wrap(fragment) {
  const cut = fragment.indexOf("</style>") + "</style>".length;
  return `<!doctype html>
<html lang="ru">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
${fragment.slice(0, cut)}
<style>
[hidden]{display:none!important} /* как в исходной обёртке test_page.py: атрибут hidden сильнее display в стилях модуля */
body{margin:0}
.sh-main>.inline-form button{font:inherit;min-height:44px;color:var(--sh-ink);background:var(--sh-side);border:1px solid var(--sh-line);border-radius:8px}
/* Общие стили рабочих модулей. Цвета зон риска задаёт сам модуль. */
.sh-main .wrap{gap:14px;padding-block:18px 48px;min-width:0}
.sh-main .top{gap:12px;padding-bottom:12px;align-items:center}
.sh-main .top .meta{gap:5px;max-width:none;flex-basis:100%}
.sh-main :is(h1,h2,.v-title){font-family:var(--heading);line-height:1.25}
.sh-main h1{letter-spacing:-.02em}
.sh-main .seg{flex-wrap:wrap;border-radius:10px;max-width:100%;padding:3px;gap:2px;align-self:start}
.sh-main .seg button{border-radius:7px;min-height:36px;padding:6px 11px;line-height:1.25}
.sh-main .seg button[aria-pressed=true]{color:var(--accent);background:var(--accent-soft);font-weight:600;box-shadow:inset 0 0 0 1px var(--accent)}
.sh-main .seg[role=tablist]{padding:0;border:0;border-radius:0;background:transparent}
.sh-main .seg[role=tablist] button{border-radius:0;color:var(--muted)}
.sh-main .seg[role=tablist] button[aria-pressed=true]{color:var(--accent);background:transparent;box-shadow:inset 0 -3px var(--accent)}
.sh-main .seg button:hover{background:var(--sunken)}
.sh-main .seg button:focus-visible{outline:2px solid var(--ink);outline-offset:-3px}
.sh-main .panel,.sh-main .tiles,.sh-main .verdict{border-radius:14px}
.sh-main .panel{padding:14px 16px;gap:10px}
.sh-main .tabpane{gap:14px}
.sh-main .tile{padding:12px;gap:3px}
.sh-main .eyebrow{letter-spacing:.025em;line-height:1.35}
.sh-main .tile .eyebrow{text-transform:none;letter-spacing:0}
.sh-main .tile .v{font-size:23px}
.sh-main .srcline,.sh-main .legend{gap:5px 12px}
.sh-main .btn{border-radius:10px}
.sh-main .btn:not(.ghost){border-radius:14px}
.sh-main .btn:disabled{opacity:1;color:var(--muted);background:var(--sunken);border-color:var(--line)}
.sh-main .drop{border-radius:10px;padding:16px;gap:8px}
.sh-main .drop:not(.over){background:var(--bg);border-color:var(--muted)}
.sh-main .verdict .v-main,.sh-main .v-date{padding:14px;gap:5px}
.sh-main .status:empty,.sh-main .docs:empty{display:none}
.sh-main :is(.step .n,tr.group td,.small,.eyebrow,.chip,.zone,.legend,.status,.note,.mark,.check,.doc,table,thead th,label.f,details.explain,.kv,.signal,.wrap input,.wrap select,.wrap textarea,.wrap .btn,.seg button,.explain summary,.cell-link,.th-sort){font-size:14px}
.sh-main .wrap :is(.btn,.seg button,summary,.th-sort,.cell-link):not(:disabled){cursor:pointer}
.sh-main .wrap select{max-width:100%}
.sh-main .wrap input::placeholder{color:var(--muted);opacity:1}
.sh-main .wrap :is(input.t,select){border-color:var(--muted)}
.sh-main #mapFactors input[type=number]{background:var(--surface);color:var(--ink);border:1px solid var(--muted);border-radius:6px;padding:4px}
.sh-main #mapFactors input[type=number]:disabled{color:var(--muted);border-color:var(--line);background:var(--sunken);opacity:1}
.sh-main .wrap :is(input,textarea,select):focus-visible{outline:2px solid var(--accent);outline-offset:1px}
.sh-main .wrap input[type=file].file-control{position:absolute;width:1px;height:1px;overflow:hidden;clip-path:inset(50%);padding:0}
.sh-main label:has(+ .file-control:focus-visible){outline:2px solid var(--accent);outline-offset:3px}
.sh-main table :is(td,th){font-variant-numeric:tabular-nums}
.sh-main .wrap :is(input,select,textarea){accent-color:var(--accent)}
@media(max-width:980px){
  .sh-main .tiles .tile:last-child:nth-child(odd){grid-column:1/-1;border-bottom:0}
}
@media(max-width:760px){
  .sh-main .wrap{padding:14px 16px 40px;gap:12px}
  .sh-main .panel{padding:12px}
  .sh-main .top{gap:10px}
  .sh-main h1{font-size:22px}
  .sh-main .seg[role=tablist]{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));width:100%;gap:2px 6px}
  .sh-main .seg[role=group]{width:100%}
  .sh-main .seg button{padding:6px;flex:auto}
  .sh-main .wrap :is(.seg button,.btn,summary,.cell-link,.th-sort,select,input:not([type=hidden],[type=file]),textarea,button){min-height:44px;min-width:44px}
  .sh-main .wrap input[type=checkbox]{margin:0;cursor:pointer}
  .sh-main .wrap .btn{overflow-wrap:anywhere}
  .sh-main .wrap .chip{white-space:normal;overflow-wrap:anywhere}
  .sh-main .wrap :is(.drop,.drop>div,.top>div){max-width:100%;min-width:0}
  .sh-main .btn{display:inline-flex;align-items:center;justify-content:center;white-space:normal;max-width:100%}
  .sh-main .check{gap:6px;grid-template-columns:auto minmax(0,1fr)}
  .sh-main .check .chip{grid-column:2;justify-self:start}
  .sh-main .tile .v{font-size:21px}
}
</style>
</head>
<body>
${OPEN}
${fragment.slice(cut)}
${CLOSE}
</body>
</html>`;
}

// Меню портала вокруг модуля; active — пункт меню, который подсвечивается
function withBar(html, user, active) {
  return html.replace(OPEN, () => shell.open(user, active)).replace(CLOSE, () => shell.close());
}

module.exports = { wrap, withBar, fill, jsonForScript };
