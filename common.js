// Utilidades compartidas por el PC (index.html) y el móvil (scan.html)
const $=i=>document.getElementById(i);
const esc=s=>String(s==null?'':s).replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const eur=n=>(+n||0).toFixed(2).replace('.',',')+' €';
const WEEK=7*864e5;
function ageMs(at){const t=at?Date.parse(at):NaN;return isNaN(t)?null:Date.now()-t}
function dayTxt(at){const a=ageMs(at);if(a==null)return 'fecha desconocida';const d=Math.floor(a/864e5);return d<=0?'hoy':d===1?'ayer':'hace '+d+' días'}
// ¿precio caducado? (más de 7 días, o sin fecha)
function isOld(eurv,at){if(eurv==null)return false;const a=ageMs(at);return a==null||a>WEEK}
// Texto de precio con su origen y antigüedad. v = {eur,src,at,maxAgeH}
function priceHtml(v){
  if(!v||v.eur==null)return '<span class="mut">sin precio</span>';
  const approx=v.src==='TCGplayer'?'≈ ':'';
  const old=isOld(v.eur,v.at);
  const when=v.maxAgeH?'≤ '+v.maxAgeH+' h':dayTxt(v.at);
  if(v.src==='Manual')return `${eur(v.eur)}<small class="mut">precio propio · ${dayTxt(v.at)}</small>`;
  const low=v.low!=null?`<small class="mut">desde ${eur(v.low)} (todos los idiomas)</small>`:'';
  return `${approx}${eur(v.eur)}<small class="${old?'old':'mut'}">${esc(v.src||'')} · ${when}${old?' ▲ antiguo':''}</small>${low}`;
}
function prices(card){return (card.variants||[]).map(v=>`${esc(v.label)}: ${priceHtml(v)}`)}
function toggleTheme(){var h=document.documentElement,t=h.dataset.theme==='light'?'dark':'light';h.dataset.theme=t;try{localStorage.setItem('jh.theme',t)}catch(e){}var b=document.getElementById('th');if(b)b.textContent=t==='light'?'☾':'☀︎'}
window.addEventListener('DOMContentLoaded',function(){var b=document.getElementById('th');if(b){b.textContent=document.documentElement.dataset.theme==='light'?'☾':'☀︎';b.onclick=toggleTheme}});
// Cardmarket: id de idioma para filtrar el enlace (1 inglés, 4 español, 7 japonés)
const LANGS=[['ES','Español'],['EN','Inglés'],['JA','Japonés']],LANGID={EN:1,ES:4,JA:7};
function cmLink(url,lang,name){if(!url)return '#';if(url.includes('idProduct=')){if(!name)return 'https://www.cardmarket.com/es';url=url.replace(/\/Products\?idProduct=\d+/,'/Products/Search?searchString='+encodeURIComponent(name))}const id=LANGID[lang];return id?url+(url.includes('?')?'&':'?')+'language='+id:url}

// Sesión caducada (401): volver a la pantalla de entrada
(function(){const f=window.fetch;window.fetch=async function(){const r=await f.apply(this,arguments);if(r.status===401&&!/login/.test(location.pathname))location.href='/login.html';return r}})();
