// The film Claude writes runs inside a manifest-sandboxed page (extension pages
// forbid inline scripts). The player tab posts the film's HTML in; we write it into
// the sandbox document together with a tiny controller that drives window.film.seek(t)
// and reports back over postMessage.

export const FILM_MSG_SOURCE = "page-film"

const ERROR_RELAY = `<script>addEventListener('error',function(e){parent.postMessage({source:'${FILM_MSG_SOURCE}',type:'error',error:String(e.message||e)},'*')});</script>`

const CONTROLLER = `<script>(function(){
var f=window.film,playing=false,t0=0,s0=0,cur=0;
function post(m){m.source='${FILM_MSG_SOURCE}';parent.postMessage(m,'*')}
if(!f||typeof f.seek!=='function'||!(f.duration>0)){post({type:'error',error:'The film did not start.'});return}
function tick(now){if(!playing)return;cur=s0+(now-t0)/1000;if(cur>=f.duration){cur=f.duration;playing=false;f.seek(cur);post({type:'ended',t:cur});return}f.seek(cur);post({type:'time',t:cur});requestAnimationFrame(tick)}
addEventListener('message',function(e){var d=e.data||{};
 if(d.type==='play'){if(cur>=f.duration)cur=0;playing=true;s0=cur;t0=performance.now();requestAnimationFrame(tick)}
 else if(d.type==='pause'){playing=false}
 else if(d.type==='seek'){cur=Math.max(0,Math.min(f.duration,d.t));f.seek(cur);if(playing){s0=cur;t0=performance.now()}post({type:'time',t:cur})}});
f.seek(0);post({type:'ready',duration:f.duration});
})();</script>`

export function wrapFilmHtml(html: string): string {
  let out = /<head[^>]*>/i.test(html) ? html.replace(/<head[^>]*>/i, (m) => m + ERROR_RELAY) : ERROR_RELAY + html
  out = /<\/body>/i.test(out) ? out.replace(/<\/body>(?![\s\S]*<\/body>)/i, CONTROLLER + "</body>") : out + CONTROLLER
  return out
}
