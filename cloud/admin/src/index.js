/* ============================================================
   EverFlo admin UI.

   Shows the latest frame the device uploaded, the recent history, and
   the gaps. It never talks to the device. It reads R2 (/image/) and, since
   the delete mode below, deletes from it.

   It writes to D1 in two ways: it INSERTs/upserts into `analyses`, and it
   DELETEs a frame (its `analyses` rows, its `readings` row and its R2
   object) when the operator ticks it in the delete mode and confirms
   (POST /delete). It never alters a column of `readings`. The only way a
   recorded frame leaves is that explicit, confirmed, batch-capped act.

   A frame has one reading PER ENGINE, not one reading. Recomputing later with
   a recalibrated engine adds a row beside the old one rather than replacing
   it, so "what did engine A say about this frame" stays answerable forever.

   What the page CANNOT tell you is what the patient's phone showed when the
   frame arrived. Nothing records which engine was live then: `readings.fw` is
   the firmware version, and the engine is bundled into a firmware build but
   never reported separately. So the older column is labelled "Tidigare motor",
   not "då" — it means an earlier engine looked at this frame, which is only
   the same thing as history if someone analysed it back then.

   Guarded by Cloudflare Access (enabled on the Worker 2026-08-15, policy:
   members of this Cloudflare account). Access authenticates before the
   request reaches this code, so there is no password here to get wrong.

   The header check below is not authentication — Access already did that.
   It is a fail-closed guard: if Access is ever removed from this Worker,
   the page refuses to serve rather than silently becoming public. Someone
   who can reach the Worker with Access disabled could forge the header,
   so it protects against accident, not against an attacker.

   The reading is computed IN THE BROWSER (added 2026-08-16), by the same
   engine the phone runs, served at /motor.js. That is the one place the
   calibration is valid: it was fitted on browser-decoded pixels. Since
   2026-10-22 the reader Worker (cloud/reader) also reads new frames on the
   server, hourly, with a second decoder measured against this page's
   readings (within 0.0032 L/min on 150 frames, same verdict on all) — its
   rows land in the same column under the same engine hash, marked
   "src":"server" in `quality`. Clicking a row, or "Analysera om alla",
   replaces such a row with this page's own reading (the upsert below);
   "Analysera N rader" counts it as done. The image stays the record.

   Every stored reading carries the content hash of the engine that made
   it, so recomputing an old frame with a newer engine is visible rather
   than silent — the page marks rows whose reading came from a different
   engine than the one now loaded.

   MIND THE ORIENTATION. Uploaded frames are the raw sensor image, 640x480
   landscape. The calibration is bound to the canvas the two pages build:
   mirrored, then rotated 270, giving 480x640. Feeding the raw frame to
   the engine scores about 0.07 on registration and reads nothing at all —
   which is exactly the wrong turn taken on 2026-08-16 while debugging a
   real outage, and it looked like the camera had moved.
   ============================================================ */

import { ENGINE, ENGINE_VERSION } from './engine.js';
import { presetOf } from '../../../tools/preset_of.mjs';
import { verdict, quality, storableFlow, cleanQuality } from '../../../tools/verdict.mjs';

/* The units the banner reports on (DEVICE_ID in the sketch). A list, not a
   query: DISTINCT over every reading on each page load is what D1 bills for.
   A new unit goes in here. */
const UNITS = ['syrgas', 'syrgas-kamera'];

const PAGE_SIZE = 200;
const MAX_DELETE = 200;   // frames per POST /delete
const STATES = new Set(['ok', 'max', 'below', 'uncertain', 'no-reading']);

function requireAccess(request) {
  if (request.headers.get('cf-access-jwt-assertion')) return null;
  return new Response(
    'Den här sidan ska skyddas av Cloudflare Access, men anropet kom fram utan ' +
    'Access-identitet. Sidan visas inte förrän det är utrett.',
    { status: 403, headers: { 'content-type': 'text/plain; charset=utf-8' } }
  );
}

const escapeHtml = (s) =>
  String(s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

/** Swedish, like everything the operator reads. */
function humanGap(ms) {
  const min = Math.round(ms / 60000);
  if (min < 60) return `${min} min sedan`;
  const h = Math.floor(min / 60);
  if (h < 24) return `${h} tim ${min % 60} min sedan`;
  return `${Math.floor(h / 24)} dygn ${h % 24} tim sedan`;
}

/** What the table shows for a stored reading. Same shape as the client's. */
function label(flow, state) {
  if (!state) return '·';
  if (state === 'ok') return flow == null ? '?' : flow.toFixed(2);
  if (state === 'max') return 'Max';
  if (state === 'below') return 'Under 0,3';
  if (state === 'uncertain') return 'osäker';
  return 'nej';
}
const good = (state) => state === 'ok' || state === 'max' || state === 'below';

/* `latest` is the newest reading in the database, not rows[0]: on page 2 the
   first row is hours old and the banner would call a healthy device dead. */
/* Newest first, so "older" is the next page. The row count in the label is
   the whole table's, so the reader knows how deep the archive goes. */
function navHtml(nav) {
  const { page, limit, total, pages } = nav;
  const link = (p, text) => p < 1 || p > pages || p === page
    ? `<span class="liten dim">${text}</span>`
    : `<a class="liten" href="?page=${p}&limit=${limit}">${text}</a>`;
  const first = total ? (page - 1) * limit + 1 : 0;
  const last = Math.min(total, page * limit);
  return `<div class="bar nav">
  ${link(page - 1, '← Nyare')}
  <span class="liten">${total ? `rad ${first}–${last} av ${total}` : 'inga rader'} ·
    sida ${page} av ${pages} ·
    per sida ${[100, 200, 500].map((n) => n === limit ? `<b>${n}</b>`
      : `<a href="?page=1&limit=${n}">${n}</a>`).join(' / ')}</span>
  ${link(page + 1, 'Äldre →')}
</div>`;
}
/* The reader Worker (cloud/reader) reads new frames on the server once an hour,
   over the free plan's CPU limit — so it may be stopped by Cloudflare at any
   time, and the one way to notice is here. It reads PER_RUN (12) frames an
   hour, so a burst of presses leaves a queue for some hours: that is shown,
   not warned about — a run that completes always moves the queue on. Red is
   for what a working reader cannot look like: no COMPLETED run for three
   hours (the reader writes last_run_at only when a run ends, so runs that
   Cloudflare cuts off count as missing), or a reader on another engine than
   this page's (one of the two was not redeployed after the engine changed).
   rd: null when the table does not exist (never deployed); {failed} when the
   query itself failed, which is said as such, not as "not running". */
function readerHtml(rd, now) {
  if (!rd) return '<p class="liten">Serveravläsningen är inte igång — bilderna läses bara här i webbläsaren.</p>';
  if (rd.failed) return '<p class="warn">Serveravläsningens status kunde inte läsas från databasen.</p>';
  const ago = (t) => t ? humanGap(now - Date.parse(t)) : 'aldrig';
  const late = !rd.last_run_at || now - Date.parse(rd.last_run_at) > 3 * 3600 * 1000;
  const parts = [`Servern läser av nya bilder varje timme. Senaste avslutade körning ${ago(rd.last_run_at)},
    senaste avläsning ${ago(rd.last_read_at)}.`];
  if (rd.queued) parts.push(`${rd.queued >= 1000 ? 'Minst 1000' : rd.queued} bilder väntar på nästa körning.`);
  if (rd.given_up) parts.push(`${rd.given_up} bilder har den gett upp om.`);
  // The reader's own log text, in English like /log: labelled as such.
  if (rd.last_error) parts.push(`Senaste fel (tekniskt, från serverns logg): ${rd.last_error}`);
  if (rd.engine && rd.engine !== ENGINE_VERSION) {
    return `<p class="warn">Serveravläsningen kör motor ${escapeHtml(rd.engine)} och sidan
      ${escapeHtml(ENGINE_VERSION)} — den av dem som inte driftsattes efter motorbytet behöver
      driftsättas igen. ${escapeHtml(parts.join(' '))}</p>`;
  }
  if (late) {
    return `<p class="warn">Serveravläsningen har inte gjort klart någon körning på tre timmar.
      Cloudflare kan ha stoppat den för att den drar mer processortid än gratisplanen
      tillåter. Bilderna går fortfarande att läsa av här med Analysera.
      ${escapeHtml(parts.join(' '))}</p>`;
  }
  return `<p class="liten">${escapeHtml(parts.join(' '))}</p>`;
}

function renderPage(rows, now, latestBy, nav, reader) {
  // One line per unit. Uploads are every 15 min; nothing for 40 means
  // something is wrong. The unit is named only when there is more than one.
  const named = latestBy.length > 1;
  const banner = latestBy.map(({ unit, latest }) => {
    const who = named ? `${escapeHtml(unit)}: ` : '';
    const age = latest ? now - Date.parse(latest.received_at) : null;
    const stale = age === null || age > 40 * 60 * 1000;
    return !latest
      ? `<p class="warn">${who}Ingen bild har kommit in än.</p>`
      : stale
        ? `<p class="warn">${who}Senaste bilden är ${escapeHtml(humanGap(age))}.
           Enheten eller nätet kan vara nere.</p>`
        : `<p class="ok">${who}Senaste bilden ${escapeHtml(humanGap(age))}.</p>`;
  }).join('');

  const list = rows.map((r, i) => {
    // Signed, so the direction of the turn reads at a glance.
    const turn = r.press_degrees == null ? '—'
      : `<span class="${r.press_degrees > 0 ? 'up' : 'down'}">` +
        `${r.press_degrees > 0 ? '+' : ''}${r.press_degrees}°</span>`;
    const daText = label(r.flow_da, r.state_da);
    const nuText = label(r.flow_nu, r.state_nu);
    // Only interesting when a recalibration actually changed the answer.
    // engine_da is a different engine by construction, so a difference here is
    // always a recalibration changing the answer for an unchanged picture.
    const changed = r.state_da && r.state_nu && daText !== nuText;
    return `<tr tabindex="-1" data-i="${i}" data-id="${r.id}"
      data-key="${escapeHtml(r.image_key || '')}"
      data-nu="${r.state_nu ? '1' : ''}"
      data-tid="${escapeHtml(r.received_at)}" data-orsak="${escapeHtml(r.reason)}"
      data-vrid="${r.press_degrees == null ? '' : r.press_degrees}"
      data-lage="${r.position ?? ''}" data-rssi="${r.rssi ?? ''}"
      data-fw="${escapeHtml(r.fw ?? '')}"
      data-preset="${escapeHtml(presetOf(r))}"
      data-device="${escapeHtml(r.device ?? 'syrgas')}">
      <td class="num id">${r.id}</td>
      <td class="t">${escapeHtml(r.received_at.replace('T', ' ').slice(0, 19))}</td>
      <td>${escapeHtml(r.reason)}${r.device && r.device !== 'syrgas'
        ? ` <span class="dev" title="Enhet ${escapeHtml(r.device)}">${escapeHtml(r.device.replace(/^syrgas-/, ''))}</span>` : ''}</td>
      <td class="num">${turn}</td>
      <td class="num">${r.rssi ?? '—'}</td>
      <td class="avl da ${r.state_da ? (good(r.state_da) ? 'good' : 'bad') : ''}"${r.state_da === 'below' ? ' data-below="1"' : ''}
          title="${r.engine_da ? 'Motor ' + escapeHtml(r.engine_da) : ''}"
          >${escapeHtml(daText)}</td>
      <td class="avl nu ${r.state_nu ? (good(r.state_nu) ? 'good' : 'bad') : ''} ${changed ? 'andrad' : ''}"${r.state_nu === 'below' ? ' data-below="1"' : ''}
          title="${changed ? 'Ändrat: motor ' + escapeHtml(r.engine_da) + ' gav ' + escapeHtml(daText) : ''}"
          >${escapeHtml(nuText)}</td>
      <td class="chk"><input type="checkbox" class="rm" aria-label="Markera bild ${r.id}"></td>
    </tr>`;
  }).join('');

  const pending = rows.filter((r) => r.image_key && !r.state_nu).length;

  return `<!DOCTYPE html><html lang="sv"><head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>EverFlo — logg</title>
<style>
 :root{--ok:#1c6b3c;--warn:#a33;--line:#ddd;--muted:#666}
 *{box-sizing:border-box}
 body{font-family:-apple-system,Helvetica,Arial,sans-serif;margin:0 auto;padding:16px;
      max-width:1080px;background:#f4f4f2;color:#222}
 h1{font-size:1.2rem;margin:0 0 8px}
 .ok{color:var(--ok)} .warn{color:var(--warn);font-weight:700}
 .liten{font-size:.85rem;color:var(--muted)}
 /* Preview on the left, everything the engine says on the right. */
 .top{display:flex;gap:18px;align-items:flex-start;margin:10px 0 6px}
 .shot{flex:0 0 290px}
 canvas{width:100%;height:auto;border-radius:12px;background:#000;display:block}
 .info{flex:1 1 auto;min-width:0}
 #flow{font-size:2.6rem;font-weight:800;color:var(--ok);line-height:1.05}
 #flow.none{color:var(--warn);font-size:1.5rem}
 #flow.warn{color:#b8860b}
 #flow small{font-size:1rem;color:var(--muted);font-weight:400}
 #reason{margin:4px 0 10px;color:var(--warn);min-height:1.2em;font-size:.9rem}
 #meta{color:var(--muted);font-size:.85rem;margin-bottom:10px}
 .chips{display:flex;flex-wrap:wrap;gap:6px}
 .chip{font-size:.78rem;background:#fff;border:1px solid var(--line);border-radius:20px;
       padding:4px 10px;font-variant-numeric:tabular-nums}
 .chip b{font-weight:700;color:var(--warn)}
 .bar{display:flex;gap:8px;align-items:center;margin:10px 0 4px;flex-wrap:wrap}
 .nav{justify-content:space-between;align-items:center}
 .dim{color:#bbb}
 button{font:inherit;padding:6px 12px;border:1px solid var(--line);background:#fff;
        border-radius:8px;cursor:pointer}
 button:disabled{opacity:.5;cursor:default}
 table{border-collapse:collapse;width:100%;margin-top:6px;font-size:.9rem}
 th,td{text-align:left;padding:6px 8px;border-bottom:1px solid var(--line)}
 th{color:var(--muted);font-weight:600;position:sticky;top:0;background:#f4f4f2}
 tbody tr{cursor:pointer}
 tbody tr:hover{background:#ececea}
 tbody tr.sel{background:#dfe9e2;box-shadow:inset 3px 0 0 var(--ok)}
 td.num,td.avl{text-align:right;font-variant-numeric:tabular-nums}
 td.t{white-space:nowrap}
 .dev{font-size:.75em;padding:1px 5px;border-radius:4px;background:#2b4a6b;color:#dbe9f7;white-space:nowrap}
 /* The id is a handle for talking about a row, not data — keep it quiet. */
 td.id{color:var(--muted);width:1%;white-space:nowrap}
 td.avl{color:var(--muted)}
 td.avl.bad{color:var(--warn)} td.avl.good{color:var(--ok);font-weight:600}
 /* The historical reading is context, not the answer, so it sits back. */
 td.avl.da{opacity:.6;font-style:italic}
 /* A frame that reads differently now than it did then. */
 td.avl.andrad{box-shadow:inset 0 -2px 0 #b8860b}
 /* Delete mode: the checkbox column exists only while body.radera is set. It is
    the LAST column so the phone layout's nth-child rules below stay valid. */
 .chk{display:none;text-align:center;width:1%}
 body.radera .chk{display:table-cell}
 body.radera tbody tr.rm-on{background:#f6dcdc}
 button.fara{border-color:#a33;color:#a33}
 .wrap{max-height:58vh;overflow:auto;border:1px solid var(--line);border-radius:8px;background:#fff}
 .chips{margin:6px 0 2px}
 /* On a phone the table is the page, and the picture must not leave the
    screen while stepping through rows: the picture, the reading and the
    step buttons stick to the top, the table scrolls underneath, and a
    selected row scrolls to just below the sticky block (scroll-margin-top
    is set from its measured height). The picture is capped at 30vh and put
    beside the number rather than above it, so the block stays short. */
 .kand{font-size:.85rem;display:block;margin:4px 0}
 #cap{font-size:.9rem;font-weight:600;color:#333;margin-bottom:2px}
 @media (max-width:720px){
 #sticky{position:sticky;top:0;z-index:5;background:#f4f4f2;padding:6px 0 6px;
           margin:0 -16px;padding-left:16px;padding-right:16px;
           border-bottom:1px solid var(--line)}
   .top{gap:12px;margin:0 0 6px}
   .shot{flex:0 0 auto;width:auto}
   canvas{width:auto;height:30vh;max-width:40vw}
   #flow{font-size:2rem}
   #reason{font-size:.82rem;margin:2px 0 6px}
   #meta{font-size:.78rem;margin-bottom:0}
   .step{margin:0}
   .step button{flex:1 1 0;min-height:44px;font-size:1rem}
   .wrap{max-height:none;overflow:visible;border:0;border-radius:0;background:transparent}
   th{top:var(--sticky,0px)}
   tbody tr{scroll-margin-top:calc(var(--sticky,0px) + 6px)}
   /* Vridning and RSSI are in the meta line for the selected row, so the
      table can drop them and fit the width; the seconds are in the caption
      above the picture. */
   th:nth-child(4),td:nth-child(4),th:nth-child(5),td:nth-child(5){display:none}
   .sek{display:none}
   table{font-size:.82rem} th,td{padding:6px 5px}
   body{overflow-x:hidden}
 }
</style></head><body>
<h1>EverFlo — logg</h1>
${banner}
${readerHtml(reader, now)}

<div id="sticky">
<div class="top">
  <div class="shot"><canvas id="cv" width="480" height="640"></canvas></div>
  <div class="info">
    <div id="cap"></div>
    <div id="flow">–<small> L/min</small></div>
    <div id="reason"></div>
    <div id="meta"></div>
  </div>
</div>
<div class="bar step">
  <button id="prev">↑ Föregående</button>
  <button id="next">↓ Nästa</button>
</div>
<label class="kand"><input type="checkbox" id="kand" checked> Visa kandidater i bilden</label>
</div>
<div class="chips" id="chips"></div>

<div class="bar">
  <button id="all">${pending ? `Analysera ${pending} rader` : 'Alla är analyserade'}</button>
  <button id="allt">Analysera om alla</button>
  <span class="liten" id="progress"></span>
</div>
<div class="bar">
  <button id="radera">Radera bilder…</button>
  <span id="raderabar" hidden>
    <button id="markalla">Markera alla synliga</button>
    <button id="avmarkera">Avmarkera</button>
    <button id="raderaga" class="fara" disabled>Radera 0 markerade</button>
  </span>
  <span class="liten" id="raderamsg" role="status"></span>
</div>

<details id="epok">
  <summary>Analysera bara från en viss tidpunkt</summary>
  <p class="liten" style="text-align:left">En motor är kalibrerad mot ett kameraläge
  och ett ljus. Kör den på bilder från före den kalibreringen och du får rader som
  antingen underkänns eller ljuger — de gamla avläsningarna tar ingen skada
  (<code>analyses</code> har en rad per motorversion och skriver aldrig över), men
  tabellen blir svårläst och en framtida jämförelse missvisande.
  <b>Gränsen är en tidpunkt.</b> Firmwarelistan nedan är ett sätt att fylla i den,
  inte ett eget filter — versionsnummer går inte att jämföra som text
  (<code>1.10.0</code> sorterar före <code>1.9.7</code>), och viktigare: en
  hårdvaruändring följer inte versionsgränsen. LED:en kopplades in mitt i
  <code>v1.10.0</code>, och kameran justerades färdigt en kvart senare än så.
  Uppmätt mot motor <code>79d22250</code>: bildruta 1161 ger passning 0,745 och
  underkänns, 1162 ger 0,982 och läses — fjorton minuter senare. Den gränsen
  syns bara i tiden.
  <b>Tiderna på sidan är din lokala tid</b>, inte UTC, och fältet nedan jämförs
  mot samma. Skriv alltså av det du ser i tabellen.</p>
  <div class="bar">
    <label class="liten">Från och med
      <input id="frantid" type="text" size="21" placeholder="2026-08-22T20:00:00"></label>
    <label class="liten">eller från firmware
      <select id="franfw"><option value="">— välj —</option></select></label>
    <button id="franrensa" class="liten">Rensa</button>
  </div>
  <table class="liten" id="epoktab">
  <thead><tr><th>Firmware</th><th>Första bilden</th><th>Sista bilden</th><th>Bilder</th></tr></thead>
  <tbody><tr><td colspan="4" class="liten">Öppna panelen för att hämta listan.</td></tr></tbody>
  </table>
</details>
<p class="liten">Klicka på en rad eller stega med piltangenterna. Avläsningen räknas ut
här i webbläsaren av motorn <code>${ENGINE_VERSION}</code> och sparas per motorversion.
<em>Tidigare motor</em> är tom tills en annan motorversion analyserat samma bild — den
visar inte vad enheten läste när bilden kom in, för det vet sidan inte. Gul understrykning
betyder att en omkalibrering ändrat svaret för en bild som inte ändrats.</p>

${navHtml(nav)}
<div class="wrap">
<table>
<thead><tr><th title="Radens id i databasen — samma nummer som i felsökning">#</th>
<th id="tidrubrik">Tid</th><th>Orsak</th><th>Vridning</th><th>RSSI</th>
<th title="Äldsta värdet från en ANNAN motorversion. Tomt om bara en motor sett bilden.">Tidigare motor</th>
<th title="Värdet från motorn som körs nu">Avläst</th>
<th class="chk">Radera</th></tr></thead>
<tbody id="rows">
${list}
</tbody>
</table>
</div>
${navHtml(nav)}

<p class="liten">Bilden är facit. Siffran är en bekvämlighet ovanpå den, och motorn
säger hellre ifrån än gissar.</p>

<script src="/motor.js?v=${ENGINE_VERSION}"></script>
<script>
const MOTOR=${JSON.stringify(ENGINE_VERSION)};
const cv=document.getElementById('cv'), ctx=cv.getContext('2d',{willReadFrequently:true});
const rows=[...document.querySelectorAll('#rows tr')];
let sel=-1;

/* The uploaded frames are the RAW sensor image, 640x480 landscape. The
   calibration is bound to the canvas both pages build — mirrored, rotated 270
   — so the same transform has to happen here or every frame scores 0.07 on
   registration and nothing reads. It is also what makes the preview upright. */
function orient(img){
  const t=document.createElement('canvas');
  t.width=img.naturalHeight; t.height=img.naturalWidth;
  const tx=t.getContext('2d',{willReadFrequently:true});
  tx.translate(t.width/2,t.height/2);
  tx.scale(-1,1);
  tx.rotate(270*Math.PI/180);
  tx.drawImage(img,-img.naturalWidth/2,-img.naturalHeight/2);
  return t;
}
const load=(key)=>new Promise((res,rej)=>{
  const im=new Image(); im.onload=()=>res(im); im.onerror=()=>rej(new LoadFailed('bild saknas'));
  im.src='/image/'+key.split('/').map(encodeURIComponent).join('/');
});
function show(text,unit,cls){
  const el=document.getElementById('flow');
  el.className=cls||''; el.innerHTML=text+(unit?'<small> '+unit+'</small>':'');
}
function chips(r){
  const f=(name,val,ok)=>'<span class="chip">'+name+' '+(ok?val:'<b>'+val+'</b>')+'</span>';
  document.getElementById('chips').innerHTML=
    f('kontrast',r.peak.toFixed(3),r.peak>=T.contrast)+
    f('entydighet',r.margin.toFixed(1)+'×',r.margin>=T.margin)+
    f('passning',r.reg.toFixed(2),r.reg>=T.reg)+
    f('skift',r.dx.toFixed(1)+'/'+r.dy.toFixed(1)+' px',Math.abs(r.dx)<=SHIFT_X&&Math.abs(r.dy)<=SHIFT_Y)+
    f('lutning',(r.tilt*57.3).toFixed(1)+'°',true)+
    f('utbredning',r.spread,r.spread<=T.spread)+
    /* Not a gate — which lighting answered, and whether it had to be asked
       second. A reading from a reference that did not register best is the
       first thing to look at when one sits a few hundredths off its
       neighbours, so it belongs beside the numbers rather than nowhere. */
    (r.ref?f('referens',r.ref+(r.fallback?' (reserv)':''),!r.fallback):'');
}
/* What the engine weighed, drawn over the frame: the ball band it reads (shifted
   by dx, sheared by the tilt it used), the difference profile along it as bars
   to its right, the window it searches, the strongest candidate (green) and the
   strongest one outside the 60 rows around it (red) — the rival that
   "två lika starka kandidater" is about. Same arithmetic as analyzeWith():
   profile row y is frame row y+dy. Display only; nothing here feeds a reading. */
function candidates(r){
  if(!document.getElementById('kand').checked || r.uncalibrated || !r.profile) return;
  const d=r.profile, xo=Math.round(r.dx), t=BASE_TILT+(r.tilt||0);
  let yp=0; for(let y=0;y<H;y++) if(d[y]>d[yp]) yp=y;
  let y2=-1, p2=0; for(let y=0;y<H;y++) if(Math.abs(y-yp)>60 && d[y]>p2){ p2=d[y]; y2=y; }
  const fy=(y)=>y+r.dy;
  const xl=(y)=>XL+xo+Math.round(t*(fy(y)-H/2));
  const xr=(y)=>XR+xo+Math.round(t*(fy(y)-H/2));
  ctx.save(); ctx.setTransform(1,0,0,1,0,0);
  // the excluded zone around the ball
  ctx.fillStyle='rgba(40,160,80,0.10)';
  ctx.fillRect(xl(yp-60)-2, fy(yp-60), (XR-XL)+4, 120);
  // the band, over the search window
  ctx.strokeStyle='rgba(0,200,255,0.9)'; ctx.lineWidth=1;
  ctx.beginPath(); ctx.moveTo(xl(YTOP),fy(YTOP)); ctx.lineTo(xl(YBOT),fy(YBOT));
  ctx.moveTo(xr(YTOP),fy(YTOP)); ctx.lineTo(xr(YBOT),fy(YBOT)); ctx.stroke();
  ctx.setLineDash([4,4]);
  ctx.beginPath(); ctx.moveTo(xl(YTOP)-8,fy(YTOP)); ctx.lineTo(xr(YTOP)+70,fy(YTOP));
  ctx.moveTo(xl(YBOT)-8,fy(YBOT)); ctx.lineTo(xr(YBOT)+70,fy(YBOT)); ctx.stroke();
  ctx.setLineDash([]);
  // the profile, one bar per row, scaled so the peak is 60 px
  const k=60/Math.max(d[yp],1e-6);
  for(let y=YTOP;y<YBOT;y++){
    if(d[y]<=0) continue;
    ctx.fillStyle = Math.abs(y-yp)<=60 ? 'rgba(40,200,90,0.85)'
                  : (y2>=0 && Math.abs(y-y2)<=12) ? 'rgba(230,50,40,0.9)' : 'rgba(255,255,255,0.7)';
    ctx.fillRect(xr(y)+6, fy(y), Math.max(1,d[y]*k), 1);
  }
  /* Labels LEFT of the tube, on two lines, so they cover neither the profile
     bars nor the tube itself: the band sits near the right edge of the frame
     on the Platinum. Sized for how large the canvas is SHOWN (a phone draws it
     at ~0.4x). The marker line crosses the band only, with a thin lead to the
     label. */
  const px=Math.round(Math.min(28, 13/Math.max(0.45, cv.clientWidth/480 || 1)));
  const mark=(y,col,name,value)=>{
    ctx.strokeStyle=col; ctx.lineWidth=2;
    ctx.beginPath(); ctx.moveTo(xl(y)-6,fy(y)); ctx.lineTo(xr(y)+6,fy(y)); ctx.stroke();
    ctx.font='bold '+px+'px -apple-system,Helvetica,Arial,sans-serif';
    const w=Math.max(ctx.measureText(name).width, ctx.measureText(value).width);
    const right=Math.max(w+10, xl(y)-70), left=right-w-8, h=px*2.5;
    const top=Math.min(640-h-2, Math.max(2, fy(y)-h/2));
    ctx.lineWidth=1;
    ctx.beginPath(); ctx.moveTo(right,fy(y)); ctx.lineTo(xl(y)-6,fy(y)); ctx.stroke();
    ctx.fillStyle='rgba(0,0,0,0.7)'; ctx.fillRect(left, top, w+8, h);
    ctx.fillStyle=col;
    ctx.fillText(name, left+4, top+px*1.05);
    ctx.fillText(value, left+4, top+px*2.2);
  };
  mark(r.y, '#2bd36b', 'boll', d[yp].toFixed(2));
  if(y2>=0 && p2>0) mark(y2, '#ff5a4a', 'rival', p2.toFixed(2) + ' (' + (d[yp]/p2).toFixed(1) + '×)');
  ctx.restore();
}
document.getElementById('kand').addEventListener('change',()=>{ if(sel>=0) select(sel); });
class UnknownPreset extends Error {}
class Superseded extends Error {}
class LoadFailed extends Error {}
const blank=()=>{ ctx.setTransform(1,0,0,1,0,0); ctx.clearRect(0,0,480,640); };
/* One shape for both the table cell and the row written to the database, and
   the same code the reader Worker stores its readings with: tools/verdict.mjs,
   inlined here — as values of a const, so the page does not depend on the name
   the bundler gives the function. */
const verdict=${verdict};
const quality=${quality};
/* Each frame is read with the preset of the machine it was taken of, as the
   device reported it. NULL in the table means a frame from before presets, and
   every one of those is an EverFlo frame — the row markup already maps it. An
   id this engine has no preset for (a newer machine, or "?" for a malformed
   report) is refused outright: reading it with some other machine's curve
   would put a number in this table that nothing backs. */
async function analyse(tr,{draw,shown}={}){
  // The picture first: whatever happens to the reading, the row's own frame is
  // what the operator must be looking at.
  const im=await load(tr.dataset.key);
  /* A row passed by on the way to another (arrow key held down) is dropped
     here, before any real work: its frame must not paint over the row now
     highlighted, and analysing every row passed would queue up a flatfield
     each and freeze the page. The sweep is what stores readings wholesale. */
  if(draw && rows[sel]!==tr) throw new Superseded();
  const t=orient(im);
  if(draw){ ctx.setTransform(1,0,0,1,0,0); ctx.drawImage(t,0,0,480,640); if(shown) shown.drawn=true; }
  const id=tr.dataset.preset;
  if(!Object.prototype.hasOwnProperty.call(PRESETS,id))
    throw new UnknownPreset('Okänd maskin "'+id+'" — den här motorn har inget preset för den.');
  usePreset(id);
  await loadRef();
  /* Again, and with nothing awaited between here and judge(): the preset is
     one global in the engine, and a sweep and a row click run concurrently.
     Whichever of them awaited last may have switched it to another machine. */
  usePreset(id);
  /* The row's OWN canvas, never the visible one: that is shared, and another
     select() may have drawn its frame there while this one awaited loadRef(). */
  const src=t.getContext('2d',{willReadFrequently:true}).getImageData(0,0,480,640);
  const r=analyze(src);
  return {r, b:judge(r)};
}
function paint(tr,v){
  const td=tr.querySelector('.avl.nu');
  td.textContent=v.txt; td.className='avl nu '+v.cls;
  /* Never write into the earlier column. It holds what a DIFFERENT engine
     said, and this engine analysing a frame for the first time is not that —
     filling it in would manufacture a comparison that never happened. */
  const da=tr.querySelector('.avl.da');
  const before=da.textContent.trim();
  if(before!=='·' && before!==v.txt){
    td.classList.add('andrad');
    td.title='Ändrat: en tidigare motor gav '+before;   // the marker is a colour otherwise
  }
  tr.dataset.nu='1';
}
/* Saved in batches: 200 rows would otherwise be 200 round trips. */
let queue=[];
async function flush(){
  if(!queue.length) return;
  const batch=queue; queue=[];
  try{
    await fetch('/analys',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify(batch)});
  }catch(e){ /* the reading is still on screen; the next run retries */ }
}
function remember(tr,r,v){
  if(!tr.isConnected) return;   // a frame deleted while it was being read has no row to attach to
  queue.push({id:Number(tr.dataset.id), flow:v.flow, state:v.state, engine:MOTOR,
    quality:quality(r)});
  if(queue.length>=25) flush();
}
/* Brings a row into view WITHOUT scrollIntoView, which scrolls every
   scrollable ancestor — the page included — to satisfy itself. On a laptop
   the table has its own scroll box, so the page must not move at all: the
   picture sits above the table and every arrow key was nudging it off the
   screen. On a phone the table is the page, and the row is centred in what
   is left below the sticky block. Keyboard and buttons both come through
   here. */
function reveal(tr){
  const wrap=document.querySelector('.wrap');
  if(getComputedStyle(wrap).overflowY==='auto'){
    const wr=wrap.getBoundingClientRect(), tr_=tr.getBoundingClientRect();
    wrap.scrollTop += (tr_.top - wr.top) - (wrap.clientHeight/2 - tr_.height/2);
  } else {
    const st=document.getElementById('sticky').getBoundingClientRect().bottom;
    const tr_=tr.getBoundingClientRect();
    scrollBy({top: tr_.top - (st + (innerHeight - st)/2 - tr_.height/2)});
  }
}
async function select(i,{scroll}={}){
  if(i<0||i>=rows.length) return;
  rows.forEach(t=>t.classList.remove('sel'));
  const tr=rows[i]; tr.classList.add('sel'); sel=i;
  if(scroll) reveal(tr);
  // Which frame this is, said where the eye is: on top of the reading.
  document.getElementById('cap').textContent='Bild '+tr.dataset.id+' · '+(tr.dataset.lokal||'').replace('T',' ');
  document.getElementById('meta').textContent=
    (tr.dataset.device && tr.dataset.device!=='syrgas' ? tr.dataset.device+' · ' : '')+
    tr.dataset.orsak+
    (tr.dataset.vrid?' · vridning '+(tr.dataset.vrid>0?'+':'')+tr.dataset.vrid+'°':'')+
    (tr.dataset.rssi?' · '+tr.dataset.rssi+' dBm':'')+
    (tr.dataset.fw?' · v'+tr.dataset.fw:'')+
    ' · '+(Object.prototype.hasOwnProperty.call(PRESETS,tr.dataset.preset)
           ? PRESETS[tr.dataset.preset].name : 'maskin '+tr.dataset.preset);
  document.getElementById('reason').textContent='';
  if(!tr.dataset.key){ blank(); show('–','','none');
    document.getElementById('reason').textContent='Raden har ingen bild.';
    document.getElementById('chips').innerHTML=''; return; }
  show('…','','');
  const shown={drawn:false};
  try{
    const {r,b}=await analyse(tr,{draw:true, shown});
    const v=verdict(r,b);
    // The reading belongs to its own row whatever happens on screen, so it is
    // stored either way; only what is SHOWN waits for the row to still be chosen.
    paint(tr,v); if(v.state) { remember(tr,r,v); flush(); }
    if(rows[sel]!==tr) return;
    chips(r);
    document.getElementById('reason').textContent=b.reason||'';
    if(!b.ok) show(b.title,'','none');
    else if(b.maxState) show(b.label,b.unit,'warn');
    else if(b.bottomState) show(b.label,'L/min','warn');
    else show(r.flow.toFixed(2),'L/min'+(b.extrapolated?' (osäkert)':''));
    // Last, and on its own: a display aid must never replace a verdict.
    try{ candidates(r); }catch(e){ console.warn('candidates', e); }
  }catch(e){
    if(e instanceof Superseded || rows[sel]!==tr) return;
    // Unless this row's own frame made it onto the canvas, what is there now
    // belongs to another row — whatever the error was.
    if(!shown.drawn) blank();
    show('Ingen avläsning','','none');
    document.getElementById('reason').textContent=e instanceof UnknownPreset ? e.message
      : e instanceof LoadFailed ? 'Bilden kunde inte hämtas.'
      : 'Bilden kunde inte läsas eller analyseras.';
    document.getElementById('chips').innerHTML='';
  }
}
rows.forEach(tr=>tr.addEventListener('click',()=>select(rows.indexOf(tr))));
/* The server writes the bottom state as EverFlo's "Under 0,3"; the words belong
   to the machine's preset, which only the engine here knows. */
document.querySelectorAll('td[data-below]').forEach(td=>{
  const p=PRESETS[td.parentElement.dataset.preset];
  if(p && p.LOW_LABEL) td.textContent=p.LOW_LABEL;
});
/* The sticky block's height feeds scroll-margin-top on the rows and the
   sticky offset of the header row, so a selected row lands just under the
   picture instead of behind it. Measured, because the picture is sized in vh
   and the reason line wraps. */
function measureSticky(){
  const h=document.getElementById('sticky').offsetHeight;
  document.documentElement.style.setProperty('--sticky', h+'px');
}
measureSticky(); addEventListener('resize', measureSticky);
new ResizeObserver(measureSticky).observe(document.getElementById('sticky'));
document.getElementById('prev').onclick=()=>select(sel-1,{scroll:true});
document.getElementById('next').onclick=()=>select(sel+1,{scroll:true});
addEventListener('keydown',e=>{
  if(e.key==='ArrowDown'||e.key==='j'){ e.preventDefault(); select(sel+1,{scroll:true}); }
  if(e.key==='ArrowUp'||e.key==='k'){ e.preventDefault(); select(sel-1,{scroll:true}); }
});
/* Everything a human reads or types on this page is LOCAL time. The server
   speaks UTC, which is right for storage and wrong for a person deciding
   where an epoch begins.

   Doing it by halves is the trap. The epoch filter compares strings, so if
   the table showed local while the comparison used UTC, a cutoff typed off
   the screen would be wrong by the offset — silently, and by two hours here
   for most of the year. So the conversion happens once, here, and nothing
   downstream knows about UTC: rows get data-lokal, the firmware options get
   local values, and the filter compares local against local.

   Built from Date parts rather than toLocaleString, because the comparison
   depends on the exact shape. toLocaleString('sv-SE') happens to produce
   "2026-08-22 23:06:18" today, but a locale that is missing or falls back
   gives "8/22/2026, 11:06:18 PM", which sorts as nonsense and would break the
   filter without breaking the page. */
const pad=n=>String(n).padStart(2,'0');
function lokal(iso){
  const d=new Date(iso);
  if(isNaN(d)) return '';
  return d.getFullYear()+'-'+pad(d.getMonth()+1)+'-'+pad(d.getDate())+'T'+
         pad(d.getHours())+':'+pad(d.getMinutes())+':'+pad(d.getSeconds());
}
for(const tr of rows){
  const iso=tr.dataset.tid; if(!iso) continue;
  tr.dataset.lokal=lokal(iso);
  const td=tr.querySelector('td.t');
  if(td){ const l=tr.dataset.lokal;
    td.innerHTML=l.slice(0,10)+' '+l.slice(11,16)+'<span class="sek">'+l.slice(16,19)+'</span>'; }
}
/* The firmware list is a full GROUP BY over every reading — measured as a
   table scan plus two temp b-trees — and it feeds a panel that is collapsed
   on every load. Fetched when the panel is first opened instead, which is the
   only time anyone looks at it. The values are stored as LOCAL time, matching
   the rest of the page and the field the operator types into. */
let epokLaddad=false;
async function laddaEpoker(){
  if(epokLaddad) return; epokLaddad=true;
  const tb=document.querySelector('#epoktab tbody');
  const sel=document.getElementById('franfw');
  tb.innerHTML='<tr><td colspan="4" class="liten">Hämtar …</td></tr>';
  let list;
  try{ const r=await fetch('/epoker'); if(!r.ok) throw 0; list=await r.json(); }
  catch(e){ epokLaddad=false;
    tb.innerHTML='<tr><td colspan="4" class="liten">Listan kunde inte hämtas. Fäll ihop och öppna igen.</td></tr>';
    return; }
  tb.innerHTML=list.map(e=>{
    const f=lokal(e.first_seen).replace('T',' '), l=lokal(e.last_seen).replace('T',' ');
    return '<tr><td>v'+esc(e.fw)+'</td><td class="t">'+esc(f)+'</td><td class="t">'+esc(l)
         + '</td><td class="num">'+e.n+'</td></tr>';
  }).join('') || '<tr><td colspan="4" class="liten">Inga firmwareversioner i loggen.</td></tr>';
  for(const e of list){
    const l=lokal(e.first_seen);
    const o=document.createElement('option');
    o.value=l; o.textContent='v'+e.fw+' ('+l.replace('T',' ').slice(0,16)+')';
    sel.appendChild(o);
  }
}
function esc(x){ return String(x).replace(/[&<>"]/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;'}[c])); }
document.getElementById('epok').addEventListener('toggle',e=>{
  if(e.target.open) laddaEpoker();
});
{ // name the zone in the header, so nobody has to assume which local this is
  const z=Intl.DateTimeFormat().resolvedOptions().timeZone||'lokal tid';
  const h=document.getElementById('tidrubrik'); if(h) h.textContent='Tid ('+z+')';
  const ph=document.getElementById('frantid');
  if(ph) ph.placeholder=lokal(new Date().toISOString()).slice(0,10)+'T20:00:00';
}

/* The cutoff is one ISO8601 string, and rows carry theirs in data-lokal, so the
   comparison is a plain string compare — ISO8601 sorts chronologically by
   construction, which is the whole reason to hold the boundary as a time
   rather than as a firmware version. Remembered per browser: picking the
   epoch again after every reload is how you end up not bothering.

   The shape is checked, and that is not fussiness. A lexical compare against a
   sloppy date is silently wrong in a way a human cannot see: "2026-9" is
   GREATER than "2026-08-22T19:19:00", because '9' beats '0', so every row
   falls outside the epoch and the sweep quietly does nothing. A prefix like
   "2026-08-22" is fine and useful, so the pattern allows any prefix of an
   ISO8601 stamp — but only a well-formed one, and it must also accept the
   full form the firmware picker writes, milliseconds and Z included. Rejecting
   what the page's own dropdown fills in would have disabled the sweep the
   moment anyone used it.

   The space form gets normalised to T for the same reason the pattern exists.
   "2026-08-22 20:06" reads correctly to a human and compares wrong: rows carry
   a T, 'T' (0x54) beats ' ' (0x20), so the time part would be ignored and only
   the date would bite. */
const EPOK_RE=/^\\d{4}-\\d{2}(-\\d{2}([T ]\\d{2}(:\\d{2}(:\\d{2}(\\.\\d{1,3})?)?)?Z?)?)?$/;
const cutoffRaw=()=>document.getElementById('frantid').value.trim();
const cutoffOk=()=>{ const c=cutoffRaw(); return !c || EPOK_RE.test(c); };
const cutoff=()=>{ const c=cutoffRaw(); return EPOK_RE.test(c) ? c.replace(' ','T') : ''; };
function inEpoch(tr){ const c=cutoff(); return !c || (tr.dataset.lokal||'') >= c; }
function updateCount(){
  const raw=cutoffRaw(), c=cutoff(), ok=cutoffOk();
  const a=document.getElementById('all'), b=document.getElementById('allt');
  const f=document.getElementById('frantid');
  f.style.background = ok ? '' : '#fdd';
  a.disabled=b.disabled=!ok;
  if(!ok){ a.textContent='Datumet går inte att tolka'; return; }
  /* Same verb on both buttons, deliberately: "analysera" and "räkna om" read
     as two different operations, and they are not — one skips rows this
     engine has already done, the other redoes them. Both carry their count,
     so the epoch's effect is visible before anything runs. */
  const n=rows.filter(tr=>tr.dataset.key && !tr.dataset.nu && inEpoch(tr)).length;
  const total=rows.filter(tr=>tr.dataset.key && inEpoch(tr)).length;
  a.textContent = n ? 'Analysera '+n+' rader'+(c?' från '+c.slice(0,16):'')
                    : (c ? 'Inget kvar i den epoken' : 'Alla är analyserade');
  b.textContent = 'Analysera om alla '+total+' rader';
  b.disabled = !ok || !total;
  try{ raw ? localStorage.setItem('ev_epok',raw) : localStorage.removeItem('ev_epok'); }catch(e){}
}
try{ const c=localStorage.getItem('ev_epok'); if(c) document.getElementById('frantid').value=c; }catch(e){}
document.getElementById('frantid').oninput=updateCount;
document.getElementById('franfw').onchange=e=>{
  if(e.target.value){ document.getElementById('frantid').value=e.target.value; updateCount(); } };
document.getElementById('franrensa').onclick=()=>{
  document.getElementById('frantid').value='';
  document.getElementById('franfw').value=''; updateCount(); };
updateCount();

/* Sequential on purpose: the flatfield is real work and firing 200 of them at
   once would lock the tab. Skips rows this engine has already done, unless
   asked to redo everything. */
async function sweep(force){
  const a=document.getElementById('all'), b=document.getElementById('allt');
  const prog=document.getElementById('progress');
  a.disabled=b.disabled=true;
  const todo=rows.filter(tr=>tr.dataset.key && inEpoch(tr) && (force || !tr.dataset.nu));
  let n=0, failed=0;
  for(const tr of todo){
    prog.textContent=(++n)+' / '+todo.length;
    try{
      const {r,b:jb}=await analyse(tr);
      const v=verdict(r,jb);
      paint(tr,v); if(v.state) remember(tr,r,v);
      if(!jb.ok) failed++;
    }catch(e){
      const td=tr.querySelector('.avl.nu'); td.textContent='fel'; td.className='avl nu bad';
      failed++;
    }
    await new Promise(r=>setTimeout(r,0));   // let the page repaint
  }
  await flush();
  // Only what the epoch held back, not everything outside it: rows this engine
  // had already done were never candidates, and counting them reads as work
  // that was declined.
  const skipped=rows.filter(tr=>tr.dataset.key && !inEpoch(tr)
                                && (force || !tr.dataset.nu)).length;
  prog.textContent=todo.length+' analyserade, '+failed+' utan avläsning'+
    (skipped? ', '+skipped+' utanför epoken' : '');
  a.disabled=b.disabled=false; updateCount();
}
document.getElementById('all').onclick=()=>sweep(false);
document.getElementById('allt').onclick=()=>sweep(true);
addEventListener('beforeunload',()=>{ if(queue.length) navigator.sendBeacon('/analys',
  new Blob([JSON.stringify(queue)],{type:'application/json'})); });
/* Delete mode (POST /delete). Off by default; everything else on the page is
   unchanged outside it. The checkbox cells swallow their own clicks so ticking
   never selects the row. Rows are removed from the live rows array in place,
   since the sweep, the arrow keys and updateCount() all read it. */
const delBtn=document.getElementById('raderaga'), delMsg=document.getElementById('raderamsg');
const ticked=()=>rows.filter(tr=>tr.querySelector('.rm').checked);
function delRefresh(){
  const n=ticked().length;
  delBtn.textContent='Radera '+n+' markerade'; delBtn.disabled=!n;
  rows.forEach(tr=>tr.classList.toggle('rm-on',tr.querySelector('.rm').checked));
}
rows.forEach(tr=>{
  const td=tr.querySelector('td.chk');
  td.addEventListener('click',e=>e.stopPropagation());
  td.querySelector('.rm').addEventListener('change',delRefresh);
});
document.getElementById('radera').onclick=()=>{
  const on=document.body.classList.toggle('radera');
  document.getElementById('raderabar').hidden=!on;
  document.getElementById('radera').textContent=on ? 'Avsluta radering' : 'Radera bilder…';
  if(!on) rows.forEach(tr=>{ tr.querySelector('.rm').checked=false; });
  delMsg.textContent=''; delRefresh(); measureSticky();
};
// At most the batch cap, from the top: one click must not tick more than one
// delete may take.
document.getElementById('markalla').onclick=()=>{
  rows.forEach((tr,i)=>{ tr.querySelector('.rm').checked=i<${MAX_DELETE}; }); delRefresh();
  if(rows.length>${MAX_DELETE}) delMsg.textContent='Markerade de ${MAX_DELETE} översta (högst så många åt gången).'; };
document.getElementById('avmarkera').onclick=()=>{
  rows.forEach(tr=>{ tr.querySelector('.rm').checked=false; }); delRefresh(); };
delBtn.onclick=async()=>{
  const sure=ticked();
  if(!sure.length) return;
  if(sure.length>${MAX_DELETE}){ delMsg.textContent='Högst ${MAX_DELETE} bilder åt gången.'; return; }
  // Say WHICH frames: ids, times and units, not only how many.
  const idsN=sure.map(tr=>Number(tr.dataset.id)), tids=sure.map(tr=>tr.dataset.lokal||tr.dataset.tid||'').filter(Boolean).sort();
  const units=[...new Set(sure.map(tr=>tr.dataset.device))].join(', ');
  const NL=String.fromCharCode(10);   // not a backslash escape: this script sits in a server template literal
  const span=tids.length ? NL+tids[0].replace('T',' ').slice(0,16)+' – '+tids[tids.length-1].replace('T',' ').slice(0,16) : '';
  if(!confirm('Radera '+sure.length+' bilder permanent?'+NL+NL+'Bild '+Math.min(...idsN)+' – '+Math.max(...idsN)+span+
              NL+'Enhet: '+units+NL+NL+'Det går inte att ångra.')) return;
  const ids=sure.map(tr=>Number(tr.dataset.id));
  delBtn.disabled=true; delMsg.textContent='Raderar …';
  let res;
  try{
    const r=await fetch('/delete',{method:'POST',headers:{'content-type':'application/json'},
      body:JSON.stringify({ids})});
    if(!r.ok) throw new Error('HTTP '+r.status);
    res=await r.json();
  }catch(e){ delMsg.textContent='Raderingen misslyckades ('+e.message+'). Inget har bekräftats; ladda om sidan.';
    delRefresh(); return; }
  const gone=new Set([...res.deleted,...res.missing]);   // already absent counts as gone
  queue=queue.filter(q=>!gone.has(q.id));
  const wasSel=rows[sel];
  for(let i=rows.length-1;i>=0;i--){
    if(gone.has(Number(rows[i].dataset.id))){ rows[i].remove(); rows.splice(i,1); }
  }
  rows.forEach((tr,i)=>{ tr.dataset.i=i; });
  delMsg.textContent='Raderade '+res.deleted.length+' bilder.'+
    (res.missing.length ? ' '+res.missing.length+' fanns redan inte.' : '')+
    (res.r2_failed ? ' Bildfilerna kunde inte tas bort ur lagringen (raderna är borta); se loggen.' : '')+
    ' Ladda om sidan för nya sidnummer och antal.';
  if(wasSel && !wasSel.isConnected){
    const at=Math.min(Math.max(sel,0),rows.length-1);
    sel=-1;
    if(rows.length) select(at,{scroll:true});
    else { blank(); show('–','',''); document.getElementById('cap').textContent='';
           document.getElementById('meta').textContent=''; document.getElementById('chips').innerHTML=''; }
  } else sel=rows.indexOf(wasSel);
  delRefresh(); updateCount();
};

/* ?id=N landed us on the right page; select that row and then drop the
   parameter, so it acts once and never again — a reload or a paging click
   from here is an ordinary view of this page. */
const goTo=${JSON.stringify(nav.goTo ?? null)};
const wantIx=goTo==null ? -1 : rows.findIndex(tr=>Number(tr.dataset.id)===goTo);
if(goTo!=null){
  try{ const u=new URL(location.href); u.searchParams.delete('id');
       history.replaceState(null,'',u.pathname+u.search+u.hash); }catch(e){}
}
if(rows.length){
  select(wantIx>=0 ? wantIx : 0, wantIx>=0 ? {scroll:true} : undefined);
  /* select() reveals before it fills #meta and #reason, so on the narrow
     layout the sticky block grows under the row it just scrolled to. Harmless
     when you arrowed there — you know where you are — but on a cold jump it
     lands the frame you asked for behind the picture. One more reveal after
     the block has its real height. */
  if(wantIx>=0) requestAnimationFrame(()=>requestAnimationFrame(()=>reveal(rows[wantIx])));
}
</script>
</body></html>`;
}


/** Validates one client-supplied reading. Anything odd is dropped, not stored. */
function clean(x) {
  if (!x || !Number.isInteger(x.id) || x.id <= 0) return null;
  if (!STATES.has(x.state)) return null;
  const flow = storableFlow({ state: 'other', flow: x.flow }) ? (x.flow ?? null) : null;
  if (!storableFlow({ state: x.state, flow })) return null;
  // The build hash, nothing else: `engine` is the dimension the whole
  // then-versus-now comparison is indexed by, and a junk value there is a
  // phantom engine that never existed.
  const engine = typeof x.engine === 'string' && /^[0-9a-f]{1,16}$/.test(x.engine)
    ? x.engine : null;
  if (!engine) return null;
  return { id: x.id, flow, state: x.state, engine, quality: cleanQuality(x.quality) };
}

/* D1 bills rows READ, and on 2026-09-11 this Worker hit the free tier's daily
   limit and threw 1101 on every request — with no way to say which query had
   spent it, because nothing recorded the one number D1 hands back. Every
   statement now goes through here: `meta.rows_read` is summed for the request
   and logged once. Observability is enabled on this Worker, so the line shows
   up in `wrangler tail` and in the dashboard.

   `.first()` is not used any more anywhere: it returns the row without the
   meta, so a query run that way is invisible to this. The helper's first()
   runs .all() and takes results[0], which is the same answer plus the cost. */
function meter(env) {
  const m = { read: 0, written: 0, n: 0 };
  m.all = async (stmt) => {
    const r = await stmt.all();
    m.n++;
    m.read += r.meta?.rows_read ?? 0;
    m.written += r.meta?.rows_written ?? 0;
    return r;
  };
  m.first = async (stmt) => (await m.all(stmt)).results?.[0] ?? null;
  // D1 batch(): one transaction, a result per statement.
  m.batch = async (stmts) => {
    const rs = await env.DB.batch(stmts);
    for (const r of rs) {
      m.n++;
      m.read += r.meta?.rows_read ?? 0;
      m.written += r.meta?.rows_written ?? 0;
    }
    return rs;
  };
  m.log = (what) => console.log(
    `d1 ${what}: ${m.read} rows read, ${m.written} written, ${m.n} queries`);
  return m;
}

export default {
  async fetch(request, env) {
    const denied = requireAccess(request);
    if (denied) return denied;

    const url = new URL(request.url);

    /* The detection engine, straight from the bundle. Versioned in the URL so a
       rebuild reaches the browser, immutable so it is fetched once — the same
       trick the device uses for its own copy. */
    if (url.pathname === '/motor.js') {
      return new Response(ENGINE, {
        headers: {
          'content-type': 'application/javascript; charset=utf-8',
          'cache-control': 'private, max-age=31536000, immutable',
        },
      });
    }

    /* Readings computed in the browser, written back. Only these five columns,
       only by row id — see the note at the top of the file. */
    if (url.pathname === '/analys') {
      if (request.method !== 'POST') {
        return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } });
      }
      /* Access says WHO the caller is, not which page made the call. Without
         this, a site the logged-in operator happens to visit could post
         readings with their session. sendBeacon sends Origin too, so the
         flush on unload still works; non-browser callers must set it. */
      if (request.headers.get('origin') !== url.origin) {
        return new Response('bad origin', { status: 403 });
      }
      let body;
      try { body = await request.json(); } catch { return new Response('bad json', { status: 400 }); }
      if (!Array.isArray(body) || body.length > 300) {
        return new Response('bad body', { status: 400 });
      }
      const items = body.map(clean).filter(Boolean);
      if (!items.length) return new Response(null, { status: 204 });
      const now = new Date().toISOString();
      /* Upsert on (reading_id, engine): re-running the same engine refreshes
         its row, a different engine gets its own. Never touches `readings`. */
      const stmt = env.DB.prepare(
        /* SELECT … WHERE EXISTS rather than VALUES: a frame deleted while
           this batch was on its way (POST /delete) would fail the foreign key
           and roll back the other readings of the batch with it. */
        `INSERT INTO analyses (reading_id, engine, flow, state, quality, analysed_at)
              SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE EXISTS (SELECT 1 FROM readings WHERE id = ?1)
         ON CONFLICT(reading_id, engine) DO UPDATE SET
              flow = excluded.flow, state = excluded.state,
              quality = excluded.quality, analysed_at = excluded.analysed_at`
      );
      const res = await env.DB.batch(items.map((i) =>
        stmt.bind(i.id, i.engine, i.flow, i.state, i.quality, now)));
      /* An upsert READS the row it may replace, so a full re-analysis of the
         archive costs reads as well as writes — which is the half that is easy
         to forget when a sweep suddenly stops working. */
      const read = res.reduce((a, r) => a + (r.meta?.rows_read ?? 0), 0);
      const written = res.reduce((a, r) => a + (r.meta?.rows_written ?? 0), 0);
      console.log(`d1 analys: ${read} rows read, ${written} written, ${items.length} upserts`);
      // changes, not items: a frame deleted meanwhile is skipped (WHERE EXISTS).
      const stored = res.reduce((a, r) => a + (r.meta?.changes ?? 0), 0);
      return new Response(JSON.stringify({ stored }), {
        headers: { 'content-type': 'application/json' },
      });
    }

    /* Deleting frames: POST {ids:[...]}, the operator's explicit act from the
       page's delete mode. Same protection as /analys (Access already ran; the
       Origin must be this page's own), plus a JSON content type, which a
       cross-site <form> cannot send without a preflight this Worker never
       answers. Capped, and ids are validated as positive integers.

       ORDER: D1 first, R2 second. A D1 row pointing at a missing image would
       show as a broken row in the table, and the reader Worker would try to
       fetch it; an R2 object whose row is gone is invisible and harmless
       (only storage). So if the run is cut off or R2 fails after D1 is done
       we are left with orphan objects, never with broken rows — and the
       response and the log name the keys so they can be removed by hand.
       analyses first, readings second, inside one D1 batch (one
       transaction): analyses.reading_id REFERENCES readings(id). */
    if (url.pathname === '/delete') {
      if (request.method !== 'POST') {
        return new Response('method not allowed', { status: 405, headers: { allow: 'POST' } });
      }
      if (request.headers.get('origin') !== url.origin) {
        return new Response('bad origin', { status: 403 });
      }
      if (!/^application\/json\b/i.test(request.headers.get('content-type') ?? '')) {
        return new Response('bad content type', { status: 415 });
      }
      let body;
      try { body = await request.json(); } catch { return new Response('bad json', { status: 400 }); }
      const ids = body && Array.isArray(body.ids) ? body.ids : null;
      if (!ids || !ids.length || ids.length > MAX_DELETE ||
          !ids.every((x) => Number.isInteger(x) && x > 0)) {
        return new Response('bad body', { status: 400 });
      }
      const wanted = [...new Set(ids)];
      const db = meter(env);
      // json_each: one bound parameter however many ids (D1 allows 100 per query).
      const { results: found } = await db.all(env.DB.prepare(
        `SELECT id, image_key FROM readings
          WHERE id IN (SELECT value FROM json_each(?1))`).bind(JSON.stringify(wanted)));
      const foundIds = found.map((r) => r.id);
      const keys = found.map((r) => r.image_key).filter(Boolean);
      let r2Failed = false;
      if (foundIds.length) {
        const j = JSON.stringify(foundIds);
        await db.batch([
          env.DB.prepare(`DELETE FROM analyses
                           WHERE reading_id IN (SELECT value FROM json_each(?1))`).bind(j),
          env.DB.prepare(`DELETE FROM readings
                           WHERE id IN (SELECT value FROM json_each(?1))`).bind(j),
        ]);
        if (keys.length) {
          try { await env.IMAGES.delete(keys); }
          catch (e) {
            r2Failed = true;
            console.log(`delete: R2 failed (${e?.message ?? e}); orphan keys: ${keys.join(' ')}`);
          }
        }
      }
      db.log(`delete ${foundIds.length} of ${wanted.length} frames, ${keys.length} images`);
      const have = new Set(foundIds);
      return new Response(JSON.stringify({
        deleted: foundIds.slice().sort((a, b) => a - b),
        missing: wanted.filter((x) => !have.has(x)),
        r2_failed: r2Failed,
      }), { headers: { 'content-type': 'application/json' } });
    }

    /* When each firmware version was first and last seen — the table that lets
       a human pick a boundary they can reason about. Its own endpoint since
       2026-09-11: it is a GROUP BY over every reading, and running it on every
       page load for a panel that is collapsed by default was the largest
       avoidable read on the page. */
    if (url.pathname === '/epoker') {
      const db = meter(env);
      const { results } = await db.all(env.DB.prepare(
        `SELECT fw, MIN(received_at) AS first_seen, MAX(received_at) AS last_seen,
                COUNT(*) AS n
           FROM readings
          WHERE fw IS NOT NULL AND fw <> ''
          GROUP BY fw
          ORDER BY first_seen DESC`));
      db.log('epoker');
      return new Response(JSON.stringify(results), {
        headers: { 'content-type': 'application/json; charset=utf-8' },
      });
    }

    if (url.pathname.startsWith('/image/')) {
      const key = decodeURI(url.pathname.slice('/image/'.length));
      const object = await env.IMAGES.get(key);
      if (!object) return new Response('not found', { status: 404 });
      return new Response(object.body, {
        headers: {
          'content-type': 'image/jpeg',
          // Keys are unique per upload, so a stored frame never changes.
          'cache-control': 'private, max-age=31536000, immutable',
        },
      });
    }

    if (url.pathname !== '/') return new Response('not found', { status: 404 });

    /* Two readings per row: what this engine says, and the earliest reading
       from some OTHER engine. The `engine <> ?1` matters — without it a frame
       analysed once fills both columns with the same number, which reads as
       "it said this then and says this now" when nothing was ever compared. */
    /* ?page=N&limit=M, newest first. Clamped: a limit is a page weight, not a
       way to pull the whole archive into one tab. */
    const limit = Math.min(500, Math.max(25, parseInt(url.searchParams.get('limit'), 10) || PAGE_SIZE));
    const db = meter(env);
    const { total } = await db.first(env.DB.prepare('SELECT COUNT(*) AS total FROM readings'));
    /* Clamped to what exists: a hand-typed or stale ?page= past the end would
       otherwise render an empty table with both links dead — a dead end with
       no way back — and a row range like "19601-1780 av 1780". */
    const pages = Math.max(1, Math.ceil(total / limit));
    let page = Math.min(pages, Math.max(1, parseInt(url.searchParams.get('page'), 10) || 1));

    /* ?id=N opens the table on that frame, wherever it is. The list is paged,
       so the id alone is not enough — the row has to be FOUND first, and a
       frame from a week ago is several pages back. Its rank is counted with
       the same ordering the table uses, including the id tie-break, or the
       arithmetic lands a page off whenever two frames share a timestamp.

       It is a one-shot: the client strips the parameter with replaceState as
       soon as it has jumped, so reloading, paging or bookmarking does not drag
       the old frame back. An id that does not exist is ignored rather than
       reported — it is a convenience for pasting an id from a report, not an
       API, and a dead-end error page would be worse than page 1. */
    /* Digits only. parseInt is too forgiving here: '1e3' becomes 1, '4070.9'
       becomes 4070 and '12abc' becomes 12, each a real row that passes every
       guard below and opens the WRONG frame in silence. This page is used to
       adjudicate readings, so a wrong frame is worse than no frame. */
    const raw = url.searchParams.get('id');
    const wanted = /^[0-9]{1,15}$/.test(raw ?? '') ? Number(raw) : NaN;
    let goTo = null;
    if (Number.isInteger(wanted) && wanted > 0) {
      /* Both halves in one statement, and the EXISTS half is load-bearing:
         before_n = 0 means "absent" AND "newest row", which are opposite
         answers. */
      /* Two terms rather than one OR, for legibility rather than for speed:
         SQLite plans the OR form as MULTI-INDEX OR and uses the covering
         index either way, so a review claim that it full-scans the table was
         wrong and this is not the saving it looked like. Verified with
         EXPLAIN QUERY PLAN on the checked-in schema.

         The second term is almost always zero — no two readings share a
         timestamp in the archive today — but it is what makes the count agree
         with the table's `ORDER BY received_at DESC, id DESC` when one
         appears. Checked against a five-row fixture with a deliberate tie:
         ranks come out 0,1,2,3,4 in exactly the order the table renders. */
      const at = await db.first(env.DB.prepare(
        `WITH w AS (SELECT received_at AS t FROM readings WHERE id = ?1)
         SELECT (SELECT COUNT(*) FROM readings WHERE received_at > (SELECT t FROM w))
              + (SELECT COUNT(*) FROM readings WHERE received_at = (SELECT t FROM w) AND id > ?1)
                AS before_n,
                EXISTS(SELECT 1 FROM w) AS ok`).bind(wanted));
      if (at.ok) {
        goTo = wanted;
        const onPage = Math.floor(at.before_n / limit) + 1;
        if (onPage !== page) {
          const to = new URL(url);
          to.searchParams.set('page', String(onPage));
          to.searchParams.set('id', String(wanted));
          return Response.redirect(to.toString(), 302);
        }
      }
    }
    /* The newest frame PER UNIT (two since 1.20.0): one unit's uploads must not
       hide the other going silent. One index step each (readings_device).
       A unit that has never reported is left out of the banner, except
       syrgas, whose silence is always news. */
    const latestBy = [];
    for (const unit of UNITS) {
      const row = await db.first(env.DB.prepare(
        `SELECT received_at FROM readings WHERE COALESCE(device, 'syrgas') = ?
          ORDER BY received_at DESC LIMIT 1`).bind(unit));
      if (row || unit === 'syrgas') latestBy.push({ unit, latest: row ?? null });
    }

    const { results } = await db.all(env.DB.prepare(
      `SELECT r.id, r.received_at, r.reason, r.image_key,
              r.position, r.press_degrees, r.rssi, r.fw, r.preset, r.device,
              n.flow AS flow_nu, n.state AS state_nu,
              f.flow AS flow_da, f.state AS state_da, f.engine AS engine_da
         FROM readings r
         LEFT JOIN analyses n ON n.reading_id = r.id AND n.engine = ?1
         LEFT JOIN analyses f ON f.reading_id = r.id AND f.engine <> ?1
              AND f.analysed_at = (SELECT MIN(analysed_at) FROM analyses
                                    WHERE reading_id = r.id AND engine <> ?1)
        ORDER BY r.received_at DESC, r.id DESC LIMIT ?2 OFFSET ?3`
    ).bind(ENGINE_VERSION, limit, (page - 1) * limit));

    /* The reader Worker's state, for readerHtml(). The queue is a range over
       the primary key from last_id, less what this engine has already read
       (in the browser): the reader skips those. Capped — at most 2000 ids
       scanned, 1000 counted — so a reader stopped for weeks does not make
       every page load count the archive; a stopped reader is red anyway. */
    let reader = null;
    try {
      reader = await db.first(env.DB.prepare(
        `SELECT s.last_run_at, s.last_read_at, s.given_up, s.last_error, s.engine,
                (SELECT COUNT(*) FROM (SELECT 1 FROM readings r WHERE r.id > s.last_id
                    AND r.id <= s.last_id + 2000 AND r.image_key IS NOT NULL
                    AND NOT EXISTS (SELECT 1 FROM analyses a
                                     WHERE a.reading_id = r.id AND a.engine = ?1)
                    LIMIT 1000)) AS queued
           FROM reader_state s WHERE s.id = 1`)
        .bind(ENGINE_VERSION));
    } catch (e) {
      // Only a missing table means "never deployed"; anything else is a failure.
      if (!/no such table/i.test(String(e?.message ?? e))) {
        console.log(`reader_state query failed: ${e?.message ?? e}`);
        reader = { failed: true };
      }
    }

    db.log(`page ${page} limit ${limit}${goTo ? ' id ' + goTo : ''}`);
    return new Response(renderPage(results, Date.now(), latestBy, { page, limit, total, pages, goTo }, reader), {
      headers: { 'content-type': 'text/html; charset=utf-8' },
    });
  },
};
