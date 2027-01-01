export const fontStylesheet = 'https://cdn.jsdmirror.com/npm/lxgw-wenkai-screen-webfont@1.7.0/lxgwwenkaiscreen.css'

const dark = `color-scheme:dark;--bg-canvas:#151618;--bg-surface:#1C1E21;--bg-subtle:#25282C;--bg-editorial:#202226;--bg-hover:#23272D;
    --ink-primary:#ECEAE4;--ink-secondary:#C4C1B8;--ink-muted:#9D9A91;--visited:#A2A098;
    --accent:#84B0E4;--accent-hover:#A4C6EE;--accent-soft:#213044;--on-accent:#12161B;
    --seal-red:#EE7B6B;--seal-red-hover:#F59B8E;--seal-red-bg:#38201D;
    --border:#2E3136;--border-strong:#454950;--mark-bg:#5A4A18;--today-ring:#48C2B5;--today-ring-on:#0F2725;
    --backdrop:rgba(0,0,0,.58);--shadow-dialog:0 16px 44px rgba(0,0,0,.48)`
const darkLogo = 'filter:invert(.92) hue-rotate(180deg)'

export const styles = `
:root {
  color-scheme: light dark;
  --bg-canvas:#FAF8F4;--bg-surface:#FFF;--bg-subtle:#F2EFE9;--bg-editorial:#F6F3EC;--bg-hover:#F2F4F8;
  --ink-primary:#181817;--ink-secondary:#43423D;--ink-muted:#5F5E58;--visited:#5B5B57;
  --accent:#1B3A63;--accent-hover:#122846;--accent-soft:#EAEFF6;--on-accent:#FFF;
  --seal-red:#A83223;--seal-red-hover:#831F14;--seal-red-bg:#FCEEEB;
  --border:#E4E0D7;--border-strong:#CBC5B8;--mark-bg:#F4E4A3;--today-ring:#14736D;--today-ring-on:#6BE0D1;
  --backdrop:rgba(24,24,23,.34);--shadow-dialog:0 16px 40px rgba(24,24,23,.16);
  --radius-sm:4px;--radius-md:6px;--container-max:1120px;--reading-max:760px;--gutter:116px;--gap:32px;
  --font-editorial:"LXGW WenKai Screen","Kaiti SC","STKaiti",Georgia,serif;
  --font-ui:system-ui,-apple-system,"PingFang SC","Hiragino Sans GB","Microsoft YaHei",sans-serif;
  /* 图标用渐变画：样式表里不能出现内嵌图片，隐私核验会当作附件拦下发布。 */
  --stroke-down:linear-gradient(45deg,transparent 42%,var(--ink-muted) 42% 58%,transparent 58%);--stroke-up:linear-gradient(-45deg,transparent 42%,var(--ink-muted) 42% 58%,transparent 58%);
  --lens:radial-gradient(circle at 6.5px 6.5px,transparent 4px,var(--ink-muted) 4.5px 5.3px,transparent 5.8px);--header-height:56px;color:var(--ink-primary);background:var(--bg-canvas);
  font:15px/1.6 var(--font-ui);font-variant-numeric:tabular-nums;scroll-padding-top:calc(var(--header-height) + 12px);
}
/* :where 不加权重，打印样式仍能盖过所选主题。 */
:root:where([data-theme="light"]){color-scheme:light}
:root:where([data-theme="dark"]){${dark}}
:where([data-theme="dark"]) .brand img{${darkLogo}}
@media(prefers-color-scheme:dark){
  :root:where(:not([data-theme])){${dark}}
  :where(:root:not([data-theme])) .brand img{${darkLogo}}
}
* { box-sizing: border-box }
body { margin: 0; min-height: 100vh; display: flex; flex-direction: column; overflow-wrap: anywhere }
[hidden] { display: none !important }
.sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap }
a { color: var(--accent); text-decoration: none }
a:hover { color: var(--accent-hover); text-decoration: underline; text-underline-offset: .2em }
:focus-visible { outline: 2px solid var(--accent); outline-offset: 2px }
button, input, select { font: inherit; color: inherit; min-width: 0 }
button, summary { cursor: pointer }
button:disabled { cursor: default; opacity: .5 }
input:not([type="checkbox"]), select, .pager button, .filter-bar button {
  background: var(--bg-surface); border: 1px solid var(--border-strong); border-radius: var(--radius-sm); padding: 0 10px; height: 36px }
input[type="search"]::placeholder { color: var(--ink-muted) }
input[type="checkbox"] { accent-color: var(--accent); margin: 0; width: 15px; height: 15px }
h1, h2, h3, p, ol, ul { margin: 0 }
h1, .headline { font-family: var(--font-editorial) }
h1 { font-size: clamp(27px, 3.2vw, 36px); line-height: 1.3; font-weight: 400; letter-spacing: .01em; text-wrap: pretty }
h2 { font-size: 18px; line-height: 1.4 }
h3 { font-size: 15px; line-height: 1.55 }
small, time { white-space: nowrap }
mark { background: var(--mark-bg); color: inherit; border-radius: 2px }
.wrap { width: min(var(--container-max), calc(100% - 48px)); margin-inline: auto }
.skip { position: fixed; top: -10rem; left: 1rem; background: var(--bg-surface); padding: 8px 12px; z-index: 5 }
.skip:focus { top: 8px }
.site-header { position: sticky; z-index: 4; top: 0; background: var(--bg-canvas); border-bottom: 1px solid var(--border) }
.mast { position: relative; display: flex; align-items: center; justify-content: space-between; gap: clamp(14px, 2.5vw, 34px); height: 55px }
.brand { display: inline-flex; align-items: center; flex: none; gap: 8px; white-space: nowrap; color: var(--ink-primary); line-height: 1 }
.brand:hover { text-decoration: none }
.brand img { width: 24px; height: 24px }
.brand-en { font: 600 16px/1 var(--font-ui); letter-spacing: -.01em }
.main-nav { display: flex; align-items: stretch; gap: clamp(6px, 1vw, 16px); height: 100%; flex: 1; min-width: 0; white-space: nowrap; font-size: 14px }
.main-nav a { display: flex; align-items: center; padding: 0 5px; border-bottom: 2px solid transparent; color: var(--ink-secondary) }
.main-nav a:hover { text-decoration: none; background: var(--bg-hover); color: var(--accent) }
.main-nav a.active { border-color: var(--accent); color: var(--accent); font-weight: 650 }
.source-nav { display: flex; align-items: stretch }
.source-nav > a { padding-right: 1px }
#source-toggle, #search-toggle { background: transparent; border: 0; color: var(--accent); padding: 0 }
#source-toggle { min-width: 24px }
#source-toggle[aria-expanded="true"] { background: var(--accent-soft) }
.source-panel { position: absolute; top: 100%; right: 10%; z-index: 5; width: min(540px, 100%); max-height: min(480px, 72vh);
  overflow: auto; padding: 12px 16px; background: var(--bg-surface); border: 1px solid var(--border-strong); border-radius: 0 0 var(--radius-md) var(--radius-md) }
.source-panel section + section { border-top: 1px solid var(--border); margin-top: 8px; padding-top: 8px }
.source-panel h2 { font-size: 12px; color: var(--ink-muted); margin-bottom: 3px }
.source-panel ul { list-style: none; padding: 0; display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 2px 4px }
.source-panel a { display: block; padding: 4px; font-size: 13px }
.mast-tools { display: flex; align-items: center; gap: 12px }
.mast-search { position: relative; width: clamp(126px, 15vw, 204px) }
.mast-search input:not([type="checkbox"]) { width: 100%; height: 32px; padding-right: 32px; font-size: 13px; background: transparent; border-color: var(--border) }
.mast-search input:focus { background: var(--bg-surface) }
.mast-search kbd { font: inherit; position: absolute; top: 6px; right: 8px; font-size: 12px; color: var(--ink-muted); pointer-events: none }
.mast-search input:not(:placeholder-shown) + kbd { display: none }
.mast-search-close { display: none }
.rss-link { white-space: nowrap; font-size: 13px }
.rss-link, .mast-tools .sponsor-mast { color: var(--ink-secondary) }
#search-toggle { display: none }
.search-icon { display: block; position: relative; width: 13px; height: 13px; border: 1.5px solid currentColor; border-radius: 50%; margin-right: 4px }
.search-icon::after { content: ''; position: absolute; width: 6px; height: 1.5px; background: currentColor; bottom: -2px; right: -5px; transform: rotate(45deg) }
main { flex: 1; padding: 34px 0 64px }
main:focus { outline: none }
.site-footer { border-top: 1px solid var(--border); color: var(--ink-muted); font-size: 12px }
.site-footer .wrap { min-height: 55px; display: flex; align-items: center; justify-content: space-between; gap: 10px }
.footer-note { display: flex; flex-wrap: wrap; gap: 2px 10px }
.footer-links { white-space: nowrap }
.sponsor-mast, .sponsor-link { background: transparent; white-space: nowrap; color: var(--accent) }
.sponsor-mast { padding: 0; border: 0; font-size: 13px }
#theme-toggle { display: inline-flex; align-items: center; justify-content: center; flex: none; width: 28px; height: 36px; padding: 0; border: 0; background: transparent; color: var(--ink-secondary) }
#theme-toggle:hover { color: var(--accent) }
.rss-link:hover, .mast-tools .sponsor-mast:hover { color: var(--accent) }
.sponsor-link { padding: 0; border: 0 }
.sponsor-link:hover { text-decoration: underline; text-underline-offset: .2em }
.sponsor-note { margin-top: 22px; color: var(--ink-muted); font-size: 13px }
body:has(.sponsor-dialog[open]) { overflow: hidden }
.sponsor-dialog { position: fixed; width: min(480px, calc(100% - 24px)); max-height: calc(100% - 24px); overflow: auto;
  padding: clamp(16px, 4vw, 32px); border: 1px solid var(--border); border-radius: var(--radius-md);
  background: var(--bg-canvas); color: var(--ink-primary); box-shadow: var(--shadow-dialog) }
.sponsor-dialog::backdrop { background: var(--backdrop) }
.sponsor-dialog h2 { display: flex; align-items: center; gap: 8px; font-size: 20px }
.sponsor-dialog h2 svg { flex: none; color: var(--accent) }
#rss-dialog input { width: 100%; margin-top: 4px }
.rss-feeds { list-style: none; padding: 0; margin-top: 10px }
.rss-feeds li { padding: 10px 0; border-top: 1px solid var(--border) }
.rss-name { font-weight: 600; font-size: 14px }
.rss-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 4px 20px; margin-top: 8px; font-size: 14px }
#sponsor-desc, #rss-desc { margin-top: 8px; color: var(--ink-secondary); font-size: 14px }
.sponsor-close { position: absolute; inset: 12px 12px auto auto; width: 36px; height: 36px;
  border: 0; border-radius: var(--radius-sm); background: transparent; color: var(--ink-muted); font-size: 21px; line-height: 1 }
.sponsor-close:hover { background: var(--bg-subtle); color: var(--ink-primary) }
.sponsor-card { display: grid; grid-template-columns: minmax(0, 180px) minmax(0, 1fr); align-items: center; gap: clamp(14px, 4vw, 24px) }
@media (max-width: 460px) { .sponsor-card { grid-template-columns: minmax(0, 200px); justify-content: center; text-align: center } .sponsor-dialog h2 { justify-content: center } }
.sponsor-card figure { margin: 0; min-width: 0; padding: 8px 8px 10px; text-align: center; font-size: 14px;
  border: 1px solid var(--border); border-radius: var(--radius-md); background: #fff; color: #181817 }
.sponsor-card img { display: block; width: 100%; height: auto; aspect-ratio: 1; background: #fff }
.page-heading { margin-bottom: 18px }
.page-heading p { color: var(--ink-muted); font-size: 13px; margin-top: 3px }
.about { max-width: var(--reading-max); color: var(--ink-secondary); line-height: 1.8 }
.about section { margin-top: 26px; padding-top: 18px; border-top: 1px solid var(--border) }
.about h2 { color: var(--ink-primary); margin-bottom: 8px }
.about p + p, .about p + dl { margin-top: 8px }
.about p a { text-decoration: underline; text-underline-offset: 3px }
.about dl { margin-bottom: 0 }
.about dl > div { display: grid; grid-template-columns: 7em minmax(0, 1fr); gap: 12px; padding: 5px 0 }
.about dt { color: var(--ink-primary); font-weight: 600 }
.about dd { margin: 0 }
.filter-bar, .local-filter { display: flex; flex-wrap: wrap; align-items: center; gap: 0 18px; min-height: 46px;
  border-block: 1px solid var(--border); font-size: 13px; color: var(--ink-secondary) }
.filter-bar :is(input[type="search"], select, button), .local-filter input[type="search"] { background-color: transparent; border-color: transparent; border-radius: 0; padding-inline: 0 }
.filter-bar input[type="search"], .local-filter input[type="search"] { padding-left: 24px; background: var(--lens) left center / 14px 14px no-repeat, var(--stroke-down) 10px calc(50% + 5px) / 5px 5px no-repeat }
.filter-bar select { appearance: none; padding-right: 18px; cursor: pointer; text-overflow: ellipsis; background: var(--stroke-down) right 6px center / 5px 5px no-repeat, var(--stroke-up) right 2px center / 5px 5px no-repeat }
.filter-bar select option { background: var(--bg-surface) }
.filter-bar :is(select, button, label):hover { color: var(--accent) }
.filter-bar input[type="search"]:focus-visible, .local-filter input:focus-visible { outline: 0; box-shadow: inset 0 -2px var(--accent) }
.filter-main { display: flex; flex: 1 1 180px; gap: 8px; min-width: 0 }
.filter-drawer { display: contents }
.filter-fields { display: flex; flex: 2 1 340px; gap: 18px; min-width: 0 }
.filter-options, .filter-status { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 16px }
.filter-status { margin-left: auto }
.filter-bar input:not([type="checkbox"]), .filter-bar select, .filter-bar button { height: 34px }
.filter-bar input[type="search"] { flex: 1 1 150px }
.filter-bar select { flex: 1 1 116px }
.filter-bar label { display: flex; gap: 5px; align-items: center; white-space: nowrap; cursor: pointer; min-height: 34px }
.filter-bar output { color: var(--ink-muted); white-space: nowrap }
.filter-bar button { white-space: nowrap; color: var(--accent) }
.filter-toggle{display:none;align-items:center;gap:5px;flex:none}
.filter-badge{color:var(--seal-red);font-weight:650}
.active-filters{display:flex;flex-wrap:wrap;align-items:center;gap:4px 18px;padding-top:10px}
.filter-chip{display:inline-flex;align-items:center;gap:5px;padding:0;min-height:28px;border:0;background:none;color:var(--accent);font-size:13px}
.filter-chip:hover{color:var(--seal-red)}
.date-group,.event,.digest-group,.directory-group,.digest-item,.timeline .references>li{display:grid;grid-template-columns:var(--gutter) minmax(0,1fr);column-gap:var(--gap)}
.date-group{padding-top:20px}
.date-group+.date-group{border-top:1px solid var(--border-strong);margin-top:14px}
.date-heading{position:sticky;top:calc(var(--header-height) + 18px);align-self:start;font-weight:400}
.date-mark{align-self:start;display:grid;grid-template-columns:auto 1fr;grid-template-rows:auto auto;column-gap:9px;align-items:center;width:max-content;color:var(--ink-muted);font:12px/1.45 var(--font-ui)}
.date-mark b{grid-column:1;grid-row:1/3;color:var(--ink-primary);font:400 40px/1 var(--font-editorial);letter-spacing:-.03em}
.date-mark i{display:none}
.date-mark span:first-child{grid-column:2;grid-row:1;align-self:end}
.date-mark span:last-child{grid-column:2;grid-row:2;align-self:start}
.date-rel{display:block;margin-top:7px;color:var(--ink-muted);font:12px/1.4 var(--font-ui)}
.date-rel.is-today,.priority,.is-warn{color:var(--seal-red)}
.rows{padding:0;list-style:none}
.row{padding:0 0 13px}
.row+.row{border-top:1px solid var(--border);padding-top:12px}
.row-meta,.detail-meta,.detail-actions,.reference-meta{display:flex;align-items:baseline;flex-wrap:wrap;column-gap:14px;row-gap:3px}
.row-title{line-height:1.45}
.headline{font-size:18.5px;font-weight:400;color:var(--ink-primary)}
.headline:hover,.pick-list h3 a:hover,.digest h3 a:hover{color:var(--accent);text-decoration-thickness:1px}
.headline:visited,.pick-list h3 a:visited,.brief-ref-title:visited,.digest h3 a:visited{color:var(--visited)}
.priority{margin-right:3px;font:600 12.5px/1 var(--font-ui);white-space:nowrap}
.row-summary{margin-top:5px;max-width:52em;color:var(--ink-secondary);font-size:14px;line-height:1.7;display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:3;overflow:hidden}
.row-meta{margin-top:4px;color:var(--ink-muted);font-size:12.5px}
.row-flag{display:inline-flex;align-items:center;gap:3px;white-space:nowrap}
.ico-att{flex:none}
.doc-type,.doc-stage,.tag{white-space:nowrap}
.doc-stage.consultation{color:var(--seal-red);font-weight:600}
.doc-stage.interpretation{color:var(--accent)}
.tag{color:var(--ink-muted)}
.core-track{color:var(--accent)}
.official-link{margin-left:auto;white-space:nowrap;color:var(--ink-muted)}
.official-link:hover{color:var(--accent)}
.pager { display: flex; align-items: center; justify-content: center; gap: 16px; margin-top: 28px; padding-top: 16px; border-top: 1px solid var(--border); color: var(--ink-muted); font-size: 13px }
.pager a, .pager button { display: inline-flex; align-items: center; justify-content: center; min-height: 36px; padding: 0 12px; background: none; border: 0; color: var(--accent) }
.pager button:disabled { color: var(--ink-muted) }
.empty { color: var(--ink-muted); padding: 24px 0 }
.local-filter input { width: min(100%, 320px) }
.directory-group{padding:17px 0;border-bottom:1px solid var(--border)}
.directory-group>h2{white-space:nowrap;font:400 18.5px/1.6 var(--font-editorial)}
.directory-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:2px 28px}
.directory-card{min-width:0}
.directory-card h3{font-size:14.5px;font-weight:400}
.directory-card h3 a{display:block;padding:4px 0;color:var(--ink-primary)}
.directory-card h3 a:hover{color:var(--accent)}
.tag-grid{gap:22px 36px}
.tag-grid h3{display:flex;align-items:baseline;gap:10px}
.tag-grid h3 a{padding:0;font:400 18.5px/1.5 var(--font-editorial)}
.directory-card small,.latest-title{color:var(--ink-muted);font-size:12.5px;font-weight:400}
.latest-title,.event-summary{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden}
.latest-title{margin-top:3px;line-height:1.6}
.crumb, .detail-nav { color: var(--ink-muted); font-size: 13px }
.detail-nav { display: flex; flex-wrap: wrap; gap: 5px 16px; margin-bottom: 12px }
.detail{display:grid;grid-template-columns:var(--gutter) minmax(0,var(--reading-max)) minmax(0,1fr);column-gap:var(--gap)}
.detail>*{grid-column:2;min-width:0}
.detail>.detail-nav{grid-column:1/-1;margin-bottom:22px}
.detail>.detail-nav>a:first-child{width:var(--gutter)}
.detail-nav{gap:5px var(--gap)}
.detail h1{font-size:clamp(24px,2.7vw,30px);line-height:1.42}
.detail>.detail-meta{grid-column:1;grid-row:2/span 40;align-self:start;display:grid;justify-items:start;gap:5px;color:var(--ink-muted);font-size:13px;line-height:1.5}
.detail-meta .date-mark{margin:3px 0 9px}
.detail-meta>span:not(.row-flag,.doc-stage){color:var(--ink-secondary)}
.detail-meta .doc-type{display:block}
.detail-meta .sep{display:none}
.detail-actions{align-items:center;gap:8px 20px;margin-top:20px;font-size:14px}
.detail-actions a,.copy-btn{display:inline-flex;align-items:center;min-height:38px;border:0;background:none;padding:0;color:var(--accent)}
.detail-actions a.primary{padding:0 18px;border-radius:var(--radius-sm);background:var(--accent);color:var(--on-accent)}
.detail-actions a.primary:hover{background:var(--accent-hover);text-decoration:none}
.copy-btn:hover{color:var(--accent-hover);text-decoration:underline;text-underline-offset:.2em}
.copy-wrap{display:inline-flex;align-items:center;gap:10px}
.copy-status{font-size:13px;color:var(--ink-muted)}
.detail-toc{margin-top:18px}
.toc-box summary{font-size:13px;color:var(--ink-muted);list-style:none}
.toc-box summary::-webkit-details-marker{display:none}
.toc-list{list-style:none;padding:0;margin-top:6px}
.toc-list a{display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:2;overflow:hidden;margin:6px 0;font-size:13px;line-height:1.5;color:var(--ink-secondary)}
.toc-list a:hover{color:var(--accent)}
.toc-l3,.toc-l4{padding-left:12px}
.toc-list:not(:has(.toc-l2)) .toc-l3,.toc-list:not(:has(.toc-l2,.toc-l3)) .toc-l4{padding-left:0}
.source-pager{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:12px 40px;margin-top:44px;padding-top:18px;border-top:1px solid var(--border)}
.source-pager a{display:flex;flex-direction:column;gap:3px}
.source-pager a:hover{text-decoration:none}
.source-pager a:hover .pager-title{color:var(--accent)}
.pager-next{text-align:right;align-items:flex-end}
.pager-label,.source-pager time{font-size:12px;color:var(--ink-muted)}
.pager-title{font:400 15.5px/1.5 var(--font-editorial);color:var(--ink-primary)}
.back-to-top{position:fixed;right:20px;bottom:24px;z-index:3;display:grid;place-items:center;width:44px;height:44px;padding:0;border:1px solid var(--border-strong);border-radius:var(--radius-sm);background:var(--bg-surface);color:var(--ink-secondary)}
.back-to-top:hover{background:var(--bg-hover);color:var(--accent);border-color:var(--accent)}
.ai-note{margin-top:20px;padding-top:16px;border-top:1px solid var(--border-strong)}
.ai-note h2{font-size:13px;font-weight:400;color:var(--ink-muted)}
.ai-summary{margin-top:6px;font-size:16px;line-height:1.8}
.ai-note ul{list-style:none;padding:0;margin-top:12px}
.ai-note li{padding:9px 0;border-top:1px solid var(--border);color:var(--ink-secondary);font-size:14.5px;line-height:1.75}
.ai-note li b{color:var(--ink-primary);font-weight:600}
.group-links{margin-top:14px;color:var(--ink-secondary);font-size:13px}
.attachment-status { color: var(--ink-muted) }
.attachment-status a { white-space: nowrap; text-decoration: underline; text-underline-offset: .18em }
.row .group-links { margin-top: 5px; font-size: 12px; color: var(--ink-muted) }
.attachments, .article-body, .article-section { margin-top: 30px }
.attachments h2,.related-events h2{font-size:13px;font-weight:400;color:var(--ink-muted)}
.attachments ol{list-style:none;padding:0;margin-top:4px}
.attachments li{display:flex;align-items:baseline;gap:12px;border-bottom:1px solid var(--border);font-size:14.5px}
.attachments a{flex:1;padding:9px 0}
.file-type{flex:none;width:2.6em;color:var(--ink-muted);font-size:11.5px;letter-spacing:.04em}
.article-body { min-width: 0; padding-top: 22px; border-top: 1px solid var(--border-strong); font: 17px/1.95 var(--font-editorial); overflow-wrap: anywhere }
.article-body > h2 + * { margin-top: 0 !important }
.article-body h2 { margin-bottom: 0.9em }
.article-body > :is(p, h3, h4, h5, .doc-list, .doc-quote, .table-wrap) { margin-block: 0.9em 0 }
.article-body .doc-p { text-indent: 2em; text-align: justify; text-justify: inter-ideograph }
.article-body .doc-attachment-list { color: var(--ink-secondary); padding-inline-start: 0 }
.article-body :is(.doc-signature, .doc-date) { text-align: end; margin-top: 1.35em }
.article-body .doc-signature + :is(.doc-signature, .doc-date) { margin-top: 0.1em }
.article-body > :is(h3, h4, h5) { color: var(--ink-primary); line-height: 1.5 }
.article-body > h3 { font-size: 1.22em; font-weight: 400; margin-block: 1.5em 0.45em }
.article-body > h4 { font-size: 1.1em; font-weight: 400; margin-block: 1.25em 0.35em }
.article-body > h5 { font-size: 1em; font-weight: 400; margin-block: 1em 0.25em }
.article-body .doc-list { padding-inline-start: 2.1em }
.article-body .doc-list li + li { margin-block-start: 0.3em }
.doc-quote { border-inline-start: 1px solid var(--border-strong); padding: 0 1em }
.doc-quote p + p { margin-top: 0.45em }
.table-wrap { max-inline-size: 100%; overflow-x: auto; overscroll-behavior-inline: contain; scroll-behavior: smooth }
.doc-table { border-collapse: collapse; min-inline-size: 100%; inline-size: max-content; font: 14px/1.65 var(--font-ui); font-variant-numeric: tabular-nums }
.doc-table caption { text-align: start; font-weight: 650; padding: 0.35em 0 0.6em }
.doc-table :is(th, td) { border: 1px solid var(--border); min-inline-size: 4em; max-inline-size: 28em; padding: 0.45em 0.7em; vertical-align: top; white-space: pre-line; overflow-wrap: anywhere; text-align: start }
.doc-table th { font-weight: 600 }
.doc-table .doc-align-left { text-align: left }
.doc-table .doc-align-center { text-align: center }
.doc-table .doc-align-right { text-align: right }
.daily-overview p, .overview-points { font: 16px/1.8 var(--font-editorial); margin-top: 8px }
.source-coverage, .brief-actions { display: flex; flex-wrap: wrap; align-items: baseline; gap: 4px 10px; font-size: 13px }
.daily-reading > .page-heading { display: flex; flex-wrap: wrap; align-items: center; gap: 4px var(--gap); margin-bottom: 0; padding-bottom: 16px; border-bottom: 1px solid var(--border-strong) }
.daily-reading > .page-heading h1 { min-width: var(--gutter) }
.issue-nav { position: relative; color: var(--ink-secondary); font-size: 13.5px }
.issue-controls { display: flex; flex-wrap: wrap; align-items: center; gap: 4px 18px }
.issue-controls > a { display: inline-flex; align-items: center; min-height: 36px }
.calendar-toggle, .calendar-header button { min-height: 36px; background: transparent; border: 0; border-radius: var(--radius-sm) }
.calendar-toggle { display: inline-flex; align-items: center; gap: 7px; padding: 0 6px; font-size: 15px; color: var(--ink-primary) }
.calendar-toggle:hover, .calendar-toggle[aria-expanded="true"], .calendar-header button:hover { background: var(--bg-subtle) }
.daily-calendar { position: absolute; z-index: 3; top: 100%; left: 0; width: min(calc(100vw - 28px), 372px); margin-top: 6px; padding: 12px; border: 1px solid var(--border-strong); border-radius: var(--radius-md); background: var(--bg-surface); box-shadow: var(--shadow-dialog) }
.calendar-header { display: grid; grid-template-columns: 36px 1fr 36px; align-items: center; text-align: center; font-weight: 600 }
.calendar-header button { font-size: 20px; line-height: 1 }
.daily-calendar table { width: 100%; table-layout: fixed; border-spacing: 2px; margin-top: 4px; text-align: center }
.daily-calendar th { font-size: 12px; font-weight: 500; color: var(--ink-muted) }
.calendar-header select { grid-column: 2; grid-row: 1; width: 100%; max-width: 190px; justify-self: center; background: var(--bg-surface); border: 1px solid var(--border); border-radius: var(--radius-sm); color: var(--ink-primary); padding: 0 6px; height: 38px; font: 600 14px var(--font-ui) }
.calendar-header:has(select) #daily-calendar-month { position: absolute; clip-path: inset(50%); width: 1px; height: 1px }
.calendar-header button:last-of-type { grid-column: 3; grid-row: 1 }
.daily-calendar td { position: relative; padding: 0; vertical-align: bottom }
.calendar-day { position: relative; display: grid; place-items: center; height: 38px; border-radius: var(--radius-md); font: 500 14px var(--font-ui) }
a.calendar-day { color: var(--ink-primary); font-weight: 700 }
a.calendar-day:hover { background: var(--seal-red-bg); text-decoration: none }
.calendar-day[aria-current] { background: var(--accent); color: var(--on-accent) }
span.calendar-day { color: var(--ink-muted); cursor: default }
.calendar-day[data-today] { box-shadow: inset 0 0 0 1.5px var(--today-ring) }
.calendar-day[data-today][aria-current] { box-shadow: inset 0 0 0 2px var(--today-ring-on) }
a.calendar-day:not([aria-current])::after { content: ""; position: absolute; bottom: 3px; width: 5px; height: 5px; border-radius: 50%; background: var(--accent); display: inline-block }
.daily-calendar a, .daily-calendar button, .calendar-toggle { -webkit-tap-highlight-color: transparent }
.daily-calendar td a:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px }
.calendar-footer { display: flex; flex-wrap: wrap; align-items: center; gap: 0 10px; border-top: 1px solid var(--border); margin-top: 4px; padding-top: 4px; color: var(--ink-muted); font-size: 12px }
.calendar-footer a { margin-inline-start: auto; display: inline-flex; align-items: center; min-height: 34px }
.daily-overview { padding: 20px 0 }
.daily-overview h3 { font: 400 23px/1.45 var(--font-editorial) }
.daily-overview .overview-lead { color: var(--ink-secondary) }
.overview-points { padding-inline-start: 1.25em }
.overview-points li + li { margin-top: 3px }
.source-coverage { color: var(--ink-muted); border-top: 1px solid var(--border); padding-top: 7px; margin-top: 10px; font-size: 12px }
.source-coverage a { white-space: nowrap }
.pick-list, .brief-refs, .references, .event-refs { list-style: none; padding: 0 }
.article-section > h2 { font: 400 20px/1.5 var(--font-editorial) }
.pick-list { margin-top: 6px }
.pick-list > li { padding: 14px 0; border-top: 1px solid var(--border) }
.pick-list h3 { font: 400 18.5px/1.5 var(--font-editorial); margin-top: 2px }
.pick-list h3 a, .brief-ref-title { color: var(--ink-primary) }
.pick-summary { margin-top: 5px; max-width: 52em; color: var(--ink-secondary); font-size: 14.5px; line-height: 1.75 }
.brief-actions { margin-top: 5px }
.brief-group { margin-top: 14px; padding-top: 14px; border-top: 1px solid var(--border) }
.brief-group h3 small { margin-inline-start: 4px; color: var(--ink-muted); font-weight: 400 }
.group-summary { margin: 3px 0 6px; color: var(--ink-secondary); font: 14px/1.6 var(--font-ui) }
.brief-refs > li { display: grid; grid-template-columns: max-content minmax(0, 1fr) max-content max-content; align-items: baseline; gap: 0 14px; padding: 6px 0; color: var(--ink-muted); font-size: 12.5px }
.brief-ref-title { font-size: 14.5px }
.brief-ref-meta { min-width: 0 }
.more-refs > summary { width: fit-content; padding-block: 5px; color: var(--accent); font-size: 13px }
.more-refs[open] > summary { display: none }
.references > li { border-bottom: 1px solid var(--border); padding: 11px 0 }
.references p { margin-top: 4px; color: var(--ink-secondary); font-size: 14px; line-height: 1.7 }
.reference-meta { color: var(--ink-muted); font-size: 12.5px; margin-top: 5px }
.event{padding:24px 0;border-bottom:1px solid var(--border)}
.event h2{font:400 21px/1.5 var(--font-editorial)}
.event h2 a{color:var(--ink-primary)}
.event h2 a:hover{color:var(--accent)}
.event-summary,.cluster-detail>p{margin-top:5px;max-width:52em;color:var(--ink-secondary);font-size:14.5px;line-height:1.75}
.event-refs{margin-top:12px;font-size:14px}
.event-refs li{display:grid;grid-template-columns:6.5em minmax(0,1fr) max-content max-content;gap:0 14px;align-items:baseline;padding:5px 0}
.event-refs :is(span,time){color:var(--ink-muted);font-size:12.5px}
.event-refs a{color:var(--ink-secondary);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.event-refs a:hover{color:var(--accent)}
.event-link{display:inline-block;margin-top:9px;font-size:13px}
.cluster-detail>*{margin-left:calc(var(--gutter) + var(--gap));max-width:var(--reading-max)}
.cluster-detail>.crumb{margin-left:0;margin-bottom:22px}
.cluster-detail>.page-heading{margin-bottom:10px}
.cluster-detail>.page-heading h1{font-size:clamp(24px,2.7vw,30px);line-height:1.42}
.cluster-detail>.timeline{margin-left:0;max-width:calc(var(--gutter) + var(--gap) + var(--reading-max));margin-top:26px}
.cluster-detail>.progress{background:var(--bg-subtle);padding:12px 16px;margin-top:14px;color:var(--ink-primary)}
.progress strong{color:var(--seal-red);margin-right:.8em}
.originals{margin-top:14px;font-size:14px;line-height:1.8}
.originals summary{cursor:pointer;color:var(--accent)}
.originals ol{padding-left:1.5em}
.timeline h2{font-size:18px;margin:0 0 12px calc(var(--gutter) + var(--gap))}
.timeline .references>li{padding:18px 0;border-top:1px solid var(--border);border-bottom:0}
.issue-summary{padding:24px 0 26px calc(var(--gutter) + var(--gap));border-bottom:1px solid var(--border-strong)}
.issue-summary h3{font:400 clamp(22px,2.6vw,28px)/1.4 var(--font-editorial)}
.digest-tally{display:flex;flex-wrap:wrap;gap:3px 20px;margin-top:9px;color:var(--ink-muted);font-size:13.5px}
.digest-tally b{margin-left:2px;color:var(--ink-primary);font-weight:400}
.digest-topics{color:var(--accent)}
.digest-topics b{color:inherit}
.digest .issue-note{color:var(--ink-muted);font-size:13px;margin:0}
.digest .article-section{margin-top:0}
.digest .article-section>h2,.digest-group>h2{padding-top:24px;font:400 20px/1.5 var(--font-editorial)}
.digest .article-section>h2{color:var(--seal-red)}
.digest-group>*{grid-column:1/-1}
.digest-group>a{padding:8px 0}
.digest-group small{margin-left:10px;color:var(--ink-muted);font:400 13px var(--font-ui)}
.digest-group ul{list-style:none;padding:0;margin-top:2px}
.digest .digest-item{padding:14px 0;border-top:1px solid var(--border)}
.digest :is(.pick-list,ul)>.digest-item:first-child{border-top:0}
.digest-stamp{padding-top:4px;color:var(--ink-muted);font-size:13px;line-height:1.6}
.digest-stamp>span{display:block}
.digest-stamp .sep{display:none}
.digest-stamp .doc-type{display:block}
.digest-badge{color:var(--seal-red)}
.digest h3{margin:0;font:400 18.5px/1.5 var(--font-editorial)}
.digest h3 a{color:var(--ink-primary)}
.digest-item>div:last-child{display:grid;grid-template-columns:minmax(0,1fr) auto;column-gap:28px;align-items:baseline}
.digest-item .pick-summary{grid-column:1;grid-row:2}
.digest .brief-actions{display:flex;flex-wrap:wrap;justify-content:flex-end;gap:0 12px;max-width:14em;margin:0}
.digest .brief-actions a{color:var(--ink-muted);font-size:12.5px;white-space:nowrap}
.digest .brief-actions a:hover{color:var(--accent)}
.digest-item .brief-actions{grid-column:2;grid-row:1}
.cluster-stats{display:flex;flex-wrap:wrap;align-items:baseline;gap:2px 14px;margin-top:4px;color:var(--ink-muted);font-size:12.5px}
.cluster-tags{display:inline-flex;gap:10px}
.event-role{color:var(--seal-red);white-space:nowrap}
.filter-bar input[type="date"]{flex:1 1 130px;background:transparent;border-color:transparent;border-radius:0;padding-inline:0;height:34px}
.daily-reading .sponsor-note{border-top:1px solid var(--border-strong);padding-top:18px}
@media(min-width:1060px){
  .detail>.detail-toc{grid-column:3;grid-row:2/span 40;align-self:start;margin-top:4px;position:sticky;top:calc(var(--header-height) + 24px);max-height:calc(100vh - var(--header-height) - 48px);overflow:auto}
}
@media(max-width:930px){.mast{gap:12px}.main-nav{gap:4px}.main-nav a{padding-inline:3px}.mast-search{width:120px}}
@media(max-width:760px){
  :root{--header-height:93px}
  .wrap{width:calc(100% - 28px)}
  .mast{height:92px;display:grid;grid-template-columns:minmax(0,1fr) auto;grid-template-rows:48px 44px;gap:0}
  .brand{grid-row:1;justify-self:start}.brand img{width:22px;height:22px}
  .mast-tools{grid-column:2;grid-row:1;gap:6px}
  .rss-link,.sponsor-mast{display:inline-flex;align-items:center;min-height:36px;padding-inline:6px}
  .main-nav{grid-column:1/-1;grid-row:2;width:100%;overflow:auto hidden;gap:6px;scrollbar-width:none}
  .main-nav::-webkit-scrollbar{display:none}
  .main-nav a,.source-nav{flex:none}.main-nav a{padding-inline:6px}.main-nav :focus-visible{outline-offset:-2px}
  #source-toggle{min-width:36px}.source-panel{right:0}.source-panel ul{grid-template-columns:repeat(3,minmax(0,1fr))}
  #search-toggle{display:grid;place-items:center;width:44px;height:44px}
  .mast-search{display:none}.mast-search.open{display:flex;align-items:center;gap:6px;position:absolute;z-index:6;left:0;right:0;top:0;width:auto;height:48px;background:var(--bg-canvas)}
  .mast-search.open input{flex:1;height:40px;background:var(--bg-surface)}.mast-search.open kbd{display:none}
  .mast-search.open .mast-search-close{display:grid;place-items:center;flex:none;width:44px;height:44px;padding:0;border:0;background:transparent;color:var(--ink-secondary);font-size:22px;line-height:1}
  main{padding:20px 0 40px}
  .page-heading{margin-bottom:12px}
  .filter-bar{gap:0}.filter-main{flex-basis:100%;gap:14px}.filter-toggle{display:inline-flex}
  .filter-bar input[type="search"],.filter-toggle,.filter-bar select,.filter-bar button{height:44px}
  .filter-drawer{display:none;flex-basis:100%;flex-direction:column;gap:0;border-top:1px solid var(--border)}
  .filter-bar.drawer-open .filter-drawer{display:flex}
  .filter-fields{display:grid;flex:none;grid-template-columns:1fr 1fr;gap:0 20px}
  .filter-bar label{min-height:44px}.filter-status{width:100%;justify-content:space-between;margin-left:0}
  .filter-chip{min-height:44px}
  .date-group,.event,.digest-item,.directory-group,.timeline .references>li{grid-template-columns:minmax(0,1fr)}
  .date-group{padding-top:0}.date-group+.date-group{margin-top:6px}
  .date-heading{top:var(--header-height);z-index:2;display:flex;align-items:baseline;gap:10px;padding:10px 0 8px;margin-inline:-14px;padding-inline:14px;background:var(--bg-canvas)}
  .date-mark{display:inline-flex;align-items:baseline;gap:0;font-size:13px;color:var(--ink-secondary)}
  .date-mark span:first-child,.date-mark span:last-child{align-self:auto}
  .date-mark b{font:inherit;color:inherit;letter-spacing:0}.date-mark i{display:inline;font-style:normal}.date-mark span:last-child{margin-left:6px;color:var(--ink-muted)}
  .date-rel{display:inline;margin:0}
  .row{padding-bottom:13px}.row+.row{padding-top:12px}.headline,.digest h3{font-size:17px}
  .directory-grid,.tag-grid{grid-template-columns:repeat(2,minmax(0,1fr));gap:0 18px}.tag-grid{gap:16px 18px}
  .directory-card h3 a{padding:10px 0}.tag-grid h3 a{padding:0}
  .event{padding:18px 0}.event h2{font-size:19px}.event-refs li{grid-template-columns:minmax(0,1fr) max-content max-content}.event-refs span+a{grid-column:1/-1;grid-row:2;white-space:normal}
  .detail{grid-template-columns:minmax(0,1fr)}.detail>*,.detail>.detail-meta{grid-column:1;grid-row:auto}
  .detail>.detail-nav{margin-bottom:12px}.detail>.detail-nav>a:first-child{width:auto}
  .detail>.detail-meta{display:flex;flex-wrap:wrap;align-items:baseline;gap:3px 12px;margin-top:10px}
  .detail-meta .date-mark{margin:0}.detail-meta .doc-type,.digest-stamp>span,.digest-stamp .doc-type{display:inline}.detail-meta .sep,.digest-stamp .sep{display:inline}
  .digest-stamp{display:flex;gap:0 12px;padding:0}.digest-item>div:last-child{display:block}.digest .brief-actions{justify-content:flex-start;max-width:none;margin-top:3px}
  .issue-summary{padding:18px 0}.cluster-detail>*,.timeline h2{margin-left:0}
  .toc-box summary{min-height:44px;line-height:44px;color:var(--accent)}.toc-box summary::after{content:' ▾'}.toc-list a{padding:7px 0;margin:0}
  .detail h1,.cluster-detail>.page-heading h1{font-size:23px}
  .detail-actions a,.copy-btn,.attachments a,.pager a,.pager button,.issue-controls>a,.calendar-toggle,.calendar-header button{min-height:44px}
  .source-pager{grid-template-columns:1fr}.pager-next{text-align:left;align-items:flex-start}.pager-spacer{display:none}
  .back-to-top{right:14px;bottom:16px}
  .site-footer .wrap{flex-direction:column;align-items:flex-start;justify-content:center;gap:2px;padding-block:8px}
}
@media(max-width:450px){.main-nav{gap:2px;font-size:13px}.main-nav a{padding-inline:4px}}
@media(max-width:560px){
  .brief-refs>li{grid-template-columns:minmax(0,1fr) max-content max-content}.brief-ref-title{grid-column:1/-1;grid-row:2}.brief-refs time{grid-column:2;grid-row:1}.brief-refs li>a:last-child{grid-column:3;grid-row:1}
}
@media(prefers-reduced-motion:reduce){*,*::before,*::after{animation-duration:.01ms!important;transition-duration:.01ms!important;scroll-behavior:auto!important}}
@media print{
  :root{color-scheme:light;--bg-canvas:#fff;--bg-surface:#fff;--ink-primary:#000;--ink-secondary:#222;--ink-muted:#444;--accent:#000;--seal-red:#9b2c1e;--border:#ccc;--border-strong:#999}
  .site-header,.site-footer,.detail-nav,.detail-toc,.detail-actions>:not(.primary),.related-events,.source-pager,.sponsor-note,.sponsor-dialog,.back-to-top,.filter-bar,.active-filters,.pager,.skip,.detail-meta .tag,.daily-calendar,.issue-controls>a{display:none!important}
  body,main,.wrap,.detail,.detail.has-toc{display:block!important;width:100%!important;max-width:none!important;margin:0!important;padding:0!important;background:#fff!important;color:#000!important}
  .detail-actions{margin:8px 0 12px}.detail-actions a.primary{display:inline;padding:0;border:0;background:none;color:#000}.detail-actions a.primary::after{content:" (" attr(href) ")";word-break:break-all;font-size:12px}
  .article-body{font-size:11pt;line-height:1.75}
}
`
