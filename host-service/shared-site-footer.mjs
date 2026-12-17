// P803 (Q1=A, Q2=A, Q3=Approved): Slim Shadow DOM bottom footer for shared websites
// (access === "public" || access === "password"). Never injected into owner_only,
// non-HTML assets, or non-2xx/suspension responses.

// Lightweight 36x36 PNG thumbnail of official static/oysterun_logo_v5.PNG (embedded to avoid broken external links).
export const SHARED_SITE_FOOTER_LOGO_DATA_URI =
  "data:image/png;base64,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";

export const SHARED_SITE_FOOTER_MARKER = "data-oysterun-shared-site-footer=\"v1\"";
export const SHARED_SITE_FOOTER_FEEDBACK_EMAIL = "feedback@oysterun.com";
export const SHARED_SITE_FOOTER_REPORT_BASE_URL = "https://oysterun.com/report-abuse/";
export const SHARED_SITE_FOOTER_HOME_URL = "https://oysterun.com";

export function buildSharedSiteFooterSnippet() {
  const logoSrc = SHARED_SITE_FOOTER_LOGO_DATA_URI;
  return (
    `\n<div id="oysterun-shared-site-footer" ${SHARED_SITE_FOOTER_MARKER}></div>` +
    `<script>(function(){` +
    `var host=document.getElementById("oysterun-shared-site-footer");` +
    `if(!host||host.shadowRoot)return;` +
    `var root=host.attachShadow({mode:"open"});` +
    `var dark=false;` +
    `try{` +
    `var bg=getComputedStyle(document.body||document.documentElement).backgroundColor;` +
    `var m=bg&&bg.match(/rgba?\\((\\d+),\\s*(\\d+),\\s*(\\d+)(?:,\\s*([\\d.]+))?\\)/);` +
    `if(m&&(m[4]===undefined||parseFloat(m[4])>0.05)){` +
    `var lum=(0.299*Number(m[1])+0.587*Number(m[2])+0.114*Number(m[3]))/255;` +
    `dark=lum<0.5;` +
    `}else if(window.matchMedia&&window.matchMedia("(prefers-color-scheme: dark)").matches){` +
    `dark=true;` +
    `}` +
    `}catch(_e){}` +
    `var reportUrl="${SHARED_SITE_FOOTER_REPORT_BASE_URL}?url="+encodeURIComponent(window.location.href||"");` +
    `root.innerHTML=` +
    `"<style>"+` +
    `":host{all:initial;display:block;width:100%;box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','PingFang TC','Noto Sans TC',sans-serif;}"+` +
    `".bar{box-sizing:border-box;width:100%;padding:10px 16px;border-top:1px solid rgba(36,33,29,0.10);background:rgba(244,239,230,0.72);color:#5c5449;font-size:12.5px;line-height:1.4;text-align:center;}"+` +
    `".bar.dark{border-top-color:rgba(255,255,255,0.12);background:rgba(255,255,255,0.04);color:#9aa4b2;}"+` +
    `".inner{max-width:960px;margin:0 auto;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;}"+` +
    `".links{display:inline-flex;flex-wrap:nowrap;align-items:center;justify-content:center;gap:10px;}"+` +
    `"a{color:inherit;text-decoration:none;display:inline-flex;align-items:center;gap:6px;min-height:30px;white-space:nowrap;}"+` +
    `"a:hover{text-decoration:underline;color:#24211d;}"+` +
    `".bar.dark a:hover{color:#ffffff;}"+` +
    `"a.brand{font-weight:600;}"+` +
    `"a.abuse:hover{color:#b43c24;}"+` +
    `".bar.dark a.abuse:hover{color:#ff8a75;}"+` +
    `".logo{width:18px;height:18px;border-radius:4px;object-fit:contain;display:block;flex:0 0 18px;}"+` +
    `".sep{opacity:0.4;user-select:none;}"+` +
    `"</style>"+` +
    `"<footer class=\\"bar"+(dark?" dark":"")+"\\" role=\\"contentinfo\\" aria-label=\\"Oysterun footer\\">"+` +
    `"<div class=\\"inner\\">"+` +
    `"<a class=\\"brand\\" href=\\"${SHARED_SITE_FOOTER_HOME_URL}\\" target=\\"_blank\\" rel=\\"noopener noreferrer\\">"+` +
    `"<img class=\\"logo\\" src=\\"${logoSrc}\\" alt=\\"\\" width=\\"18\\" height=\\"18\\" />"+` +
    `"<span>Powered by Oysterun</span></a>"+` +
    `"<div class=\\"links\\">"+` +
    `"<a class=\\"link\\" href=\\"mailto:${SHARED_SITE_FOOTER_FEEDBACK_EMAIL}\\">Feedback</a>"+` +
    `"<span class=\\"sep\\" aria-hidden=\\"true\\">&middot;</span>"+` +
    `"<a class=\\"link abuse\\" href=\\""+reportUrl.replace(/"/g,"&quot;")+"\\" target=\\"_blank\\" rel=\\"noopener noreferrer\\">Report abuse</a>"+` +
    `"</div></div></footer>";` +
    `})();</script>`
  );
}

/**
 * Inject the P803 Shadow DOM bottom footer right before the last </body> tag
 * (or </html>, or end of document) and return the final UTF-8 Buffer.
 */
export function injectSharedSiteFooterHtml(rawHtml) {
  const html = Buffer.isBuffer(rawHtml) ? rawHtml.toString("utf8") : String(rawHtml ?? "");
  if (html.includes(SHARED_SITE_FOOTER_MARKER)) {
    return Buffer.from(html, "utf8");
  }
  const snippet = buildSharedSiteFooterSnippet();
  const bodyMatches = [...html.matchAll(/<\/body\s*>/gi)];
  if (bodyMatches.length > 0) {
    const last = bodyMatches[bodyMatches.length - 1];
    const idx = last.index;
    return Buffer.from(html.slice(0, idx) + snippet + html.slice(idx), "utf8");
  }
  const htmlMatches = [...html.matchAll(/<\/html\s*>/gi)];
  if (htmlMatches.length > 0) {
    const last = htmlMatches[htmlMatches.length - 1];
    const idx = last.index;
    return Buffer.from(html.slice(0, idx) + snippet + html.slice(idx), "utf8");
  }
  return Buffer.from(html + snippet, "utf8");
}
