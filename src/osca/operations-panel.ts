import { operationLabels } from "./operations.js";

export const operationsMarkup=`<section class="panel ops" aria-labelledby="ops-title">
 <div class="ops-head"><h2 id="ops-title">Betriebsübersicht</h2><span id="ops-link" role="status">Messungen werden geladen</span></div>
 <div id="ops-grid">${Object.entries(operationLabels).map(([id,label])=>`
  <details class="ops-card" data-state="unknown">
   <summary><span class="ops-name">${label}</span><span class="ops-state" id="ops-state-${id}">Unbekannt</span><span class="ops-text" id="ops-text-${id}">Keine bestätigte Messung</span></summary>
   <div class="ops-body"><dl id="ops-detail-${id}"></dl><p id="ops-time-${id}"></p></div>
  </details>`).join("")}</div></section>`;

export const operationsStyles=`
.ops{margin-bottom:8px}.ops-head{display:flex;justify-content:space-between;align-items:baseline;gap:8px;flex-wrap:wrap;margin-bottom:10px}
.ops h2{color:var(--white);font-size:15px;letter-spacing:.04em;margin:0}.ops-head span{color:var(--dim);font-size:11px}
#ops-grid{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:7px;align-items:start}
.ops-card{--ops-tone:var(--dim);min-width:0;background:var(--surface);border:1px solid var(--line);border-left:3px solid var(--ops-tone);border-radius:5px}
.ops-card[data-state=healthy]{--ops-tone:var(--ok)}.ops-card[data-state=warning]{--ops-tone:var(--warn)}
.ops-card[data-state=critical]{--ops-tone:var(--error)}.ops-card[data-state=stale]{--ops-tone:var(--warn);border-left-style:dashed}
.ops-card summary{padding:9px 10px;display:grid;grid-template-columns:minmax(0,1fr) auto;gap:3px 8px;cursor:pointer;list-style:none}
.ops-card summary::-webkit-details-marker{display:none}.ops-name{color:var(--white);font-size:13px;font-weight:700}
.ops-state{color:var(--ops-tone);font-size:11px;font-weight:700;text-align:right}.ops-state:after{content:" +";color:var(--dim)}
.ops-card[open] .ops-state:after{content:" −"}.ops-text{grid-column:1/-1;color:var(--white);font-size:11px;opacity:.82}
.ops-body{margin:0 10px;padding:8px 0;border-top:1px solid var(--line);font-size:11px;color:var(--white);overflow-wrap:anywhere;word-break:break-word}
.ops-body dl{margin:0}.ops-body dt{color:var(--dim);font-weight:700}.ops-body dd{margin:1px 0 7px}.ops-body p{margin:3px 0 0;color:var(--dim)}
.ops-card summary:focus-visible{outline:2px solid var(--accent);outline-offset:-2px}
@media(max-width:600px){#ops-grid{grid-template-columns:1fr}}
`;

export const operationsClient=`
var opsKeys=${JSON.stringify(Object.keys(operationLabels))};
var opsNames={healthy:"Gesund",warning:"Warnung",critical:"Kritisch",unknown:"Unbekannt",stale:"Veraltet"};
var opsTimer=null,opsRetry=null,opsRun=0,opsPending=false,opsSignature="";
function paintOperations(frame,caption){
 var signature=JSON.stringify(frame&&frame.rows||null);
 $("ops-link").textContent=caption;
 if(signature===opsSignature)return;
 opsSignature=signature;
 opsKeys.forEach(function(id){
  var value=frame&&frame.rows&&frame.rows[id],state=value&&Object.prototype.hasOwnProperty.call(opsNames,value.status)?value.status:"unknown";
  var stateEl=$("ops-state-"+id),detail=$("ops-detail-"+id);
  stateEl.parentNode.parentNode.setAttribute("data-state",state);
  stateEl.textContent=opsNames[state];$("ops-text-"+id).textContent=value&&typeof value.text==="string"?value.text:"Keine bestätigte Messung";
  detail.textContent="";
  (value&&Array.isArray(value.details)?value.details:[]).forEach(function(pair){
   if(!Array.isArray(pair)||pair.length!==2)return;
   var term=document.createElement("dt"),description=document.createElement("dd");
   term.textContent=pair[0];description.textContent=pair[1];detail.appendChild(term);detail.appendChild(description);
  });
  $("ops-time-"+id).textContent=value&&typeof value.at==="number"?"Stand: "+new Date(value.at).toLocaleString("de-DE"):"Stand: unbekannt";
 });
}
function refreshOperations(){
 if(document.hidden||opsPending||opsTimer===null)return;
 opsPending=true;
 var sequence=opsRun,xhr=new XMLHttpRequest();
 xhr.open("GET","/api/cockpit/operations");
 xhr.timeout=5000;
 xhr.onload=function(){
  if(sequence!==opsRun)return;
  try{
   if(xhr.status!==200)throw Error();
   var frame=JSON.parse(xhr.responseText);
   if(!frame||!frame.rows||typeof frame.at!=="number")throw Error();
   paintOperations(frame,(frame.simulation?"Simulation · ":"Lesend · ")+new Date(frame.at).toLocaleTimeString("de-DE"));
   if(frame.refreshing&&opsRetry===null)opsRetry=setTimeout(function(){opsRetry=null;refreshOperations();},2000);
  }catch(e){paintOperations(null,"Betriebsdaten nicht erreichbar");}
 };
 xhr.ontimeout=xhr.onerror=function(){if(sequence===opsRun)paintOperations(null,"Betriebsdaten nicht erreichbar");};
 xhr.onloadend=function(){if(sequence===opsRun)opsPending=false;};
 xhr.send();
}
function watchOperations(){
 if(opsTimer!==null){refreshOperations();return;}
 opsTimer=setInterval(refreshOperations,15000);refreshOperations();
}
function pauseOperations(){
 clearInterval(opsTimer);clearTimeout(opsRetry);opsTimer=null;opsRetry=null;opsPending=false;opsRun++;
}

`;
