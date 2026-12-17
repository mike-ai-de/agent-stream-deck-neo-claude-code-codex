/** Loopback-only preview. Synthetic telemetry; never starts the real cockpit collectors. */
import { CockpitHub } from "../src/osca/cockpit.js";
import { OscaDashboard } from "../src/osca/dashboard.js";
import { defaults } from "../src/osca/config.js";
import { createMobileServer } from "../src/osca/mobile.js";
import { type OperationsFrame, type OperatingStatus } from "../src/osca/operations.js";
const port=Number(process.argv[2]||19464);
const mixed=process.argv[3]!=="normal";
const cockpit=new CockpitHub({sensorsBin:"",upstream:""});
const operations={frame():OperationsFrame{
  const at=Date.now();
  function sample(status:OperatingStatus,text:string,details:[string,string][]=[],time:number|null=at){
    return {status,text,details,at:time};
  }
  return {at,simulation:true,rows:{
    data:sample(mixed?"critical":"healthy",mixed?"OSCA-DATA ist am Sollpfad nicht eingehängt":"2.864 GiB verfügbar",
      [["Mount","/Volumes/OSCA-DATA"],["UUID",mixed?"Unbestätigt":"00000000-0000-4000-8000-000000000001"],["Schreibbar",mixed?"Unbestätigt":"Ja"]]),
    docker:sample(mixed?"unknown":"healthy",mixed?"Desktop-Daemon nicht verifizierbar":"11 von 12 Containern laufen · 10 Soll-Healthchecks grün",
      [["Diskpfad","/Volumes/OSCA-DATA/Backend/Docker/DockerDesktop/Docker.raw"],["db",mixed?"Unbestätigt":"Healthcheck OK"],["edge_runtime","Soll: beendet"]]),
    hermes:sample(mixed?"stale":"healthy",mixed?"Gateway-Zustandsdatei ist veraltet":"Gateway meldet laufenden Betrieb",
      [["Profile","default, atlas, claude, gemini, nexus, prism"]],mixed?at-3*60000:at),
    strata:sample(mixed?"warning":"healthy",mixed?"1 von 2 Endpunkten mit verfügbarem Modell":"2 von 2 Endpunkten mit verfügbarem Modell",
      [["127.0.0.1:18080",mixed?"Nicht erreichbar":"Modell verfügbar · qwen3.8"],["127.0.0.1:18081","Modell verfügbar · qwen4"]]),
    backup:sample(mixed?"warning":"healthy",mixed?"18.2 h seit der Exportgeneration":"6.0 h seit der Exportgeneration",
      [["Prüfsummen","SHA-256 bestätigt"],["Quelle","Synthetische Beispielgeneration"]],at-3600000),
    restore:sample("warning","Datenbank-Teilrestore dokumentiert",[["Umfang","Vollständiger Anwendungsrestore offen"]],at-5*86400000),
    start:sample(mixed?"critical":"unknown",mixed?"Startvoraussetzung blockiert":"Keine produktive Startfreigabe belegt",
      [["Abhängigkeiten","OSCA-DATA → Docker / Hermes; Docker → Supabase. Strata benötigt zusätzlich CORE."]]),
  }};
}};
const snapshot=new OscaDashboard(defaults).snapshot();
const server=createMobileServer({port,upstream:"",cockpit,operations},async()=>{
  if(mixed)throw Error("Simulierter Neo-Ausfall");
  return {software:{version:"Simulation"},snapshot,hardware:{connected:false}};
});
server.listen(port,"127.0.0.1",()=>console.log("http://127.0.0.1:"+port+"/cockpit#betrieb"));
