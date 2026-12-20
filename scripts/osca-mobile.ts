import {AGY_ACTIVITY_DIR} from "../src/osca/agy-activity.js";
import {localOperations} from "../src/osca/operations.js";
import {createMobileServer} from "../src/osca/mobile.js";
import {History} from "../src/osca/history.js";
import {fetchJson} from "../src/osca/io.js";
import {CockpitHub} from "../src/osca/cockpit.js";
import {FlightRecorder} from "../src/osca/recorder.js";
import {homedir,networkInterfaces} from "node:os";
import path from "node:path";
import {existsSync} from "node:fs";
const port=Number(process.env.OSCA_MOBILE_PORT||9464);const upstream=process.env.OSCA_NEO_URL||"http://127.0.0.1:9463";
const history=new History(process.env.OSCA_NEO_HISTORY_DB||"/Volumes/OSCA-DATA/Projects/OSCA/Neo/data/history.sqlite",Number(process.env.OSCA_HISTORY_DAYS||30));
let collecting=false;
async function collect(){if(collecting)return;collecting=true;try{history.record(await fetchJson(`${upstream}/api/status`,3000,4*1024*1024));}catch(e){console.warn("Historie: Messung nicht verfügbar",e instanceof Error?e.message:"unknown");}finally{collecting=false;}}
void collect();const historyTimer=setInterval(()=>void collect(),60000);
const sensorsBin=process.env.OSCA_SENSORS_BIN||new URL("../bin/osca-sensors",import.meta.url).pathname;
const orcaBin=process.env.OSCA_ORCA_BIN||["/opt/homebrew/bin/orca","/usr/local/bin/orca"].find(p=>existsSync(p))||null;
const recorder=new FlightRecorder(process.env.OSCA_RECORDER_DB||"/Volumes/OSCA-DATA/Projects/OSCA/Neo/data/cockpit-recorder.sqlite",Number(process.env.OSCA_RECORDER_DAYS||30));
const ledgerUrl=process.env.OSCA_LEDGER_URL||"http://127.0.0.1:9466";
const strataMetricsUrl="http://127.0.0.1:18080/metrics";
const additionalStrataMetricsUrls=(process.env.OSCA_STRATA_MODEL_PORTS||"18081").split(",")
 .map(port=>port.trim()).filter(port=>/^\d{1,5}$/.test(port)&&Number(port)>0&&Number(port)<=65535)
 .map(port=>"http://127.0.0.1:"+Number(port)+"/metrics");
const modelCatalog={
 kitRoot:process.env.OSCA_MODEL_CATALOG_KIT||path.join(homedir(),".local/share/mike-kit/releases/0.6.0-rc.69"),
 coreRoot:process.env.OSCA_MODEL_CORE_ROOT||"/Volumes/OSCA-CORE",
 python:process.env.OSCA_MODEL_CATALOG_PYTHON||(existsSync("/opt/anaconda3/bin/python3.14")?"/opt/anaconda3/bin/python3.14":"/usr/bin/python3"),
};
// Flight-Deck-Anbindung: read-only data dir of the Token Ledger (its journals) for the local evidence side.
const flightdeckDataDir=process.env.OSCA_LEDGER_DATA||"/Volumes/OSCA-DATA/Projects/OSCA/Token-Ledger/data";
const mingHealthUrl=process.env.OSCA_MING_HEALTH_URL||"http://127.0.0.1:18090/health";
const cockpit=new CockpitHub({mingHealthUrl,sensorsBin,agyActivityDir:AGY_ACTIVITY_DIR,upstream,orcaBin,recorder,ledgerUrl,strataMetricsUrl,additionalStrataMetricsUrls,modelCatalog,flightdeckDataDir}).start();
const strataPorts=[...new Set([strataMetricsUrl,...additionalStrataMetricsUrls].map(url=>Number(new URL(url).port)))];
const operations=localOperations(()=>cockpit.operationsStrata(),strataPorts);
const server=createMobileServer({port,upstream,history,cockpit,operations});
server.listen(port,"127.0.0.1",()=>console.log(`OSCA Neo mobile: http://127.0.0.1:${port} (read-only, upstream ${upstream})`));
const lanInterface=process.env.OSCA_COCKPIT_LAN_INTERFACE;
const lanHost=lanInterface&&networkInterfaces()[lanInterface]?.find(({family,address})=>family==="IPv4"&&/^(10\.|172\.(1[6-9]|2[0-9]|3[01])\.|192\.168\.)/.test(address))?.address;
const lanServer=lanHost?createMobileServer({port,upstream,cockpit,cockpitLanHost:lanHost,operations}):undefined;
if(lanInterface&&!lanServer)console.warn(`Cockpit-WLAN: keine private IPv4-Adresse auf ${lanInterface}`);
if(lanServer){
 lanServer.on("error",error=>console.error("Cockpit-WLAN:",error.message));
 lanServer.listen(port,lanHost,()=>console.log(`Cockpit-WLAN: http://${lanHost}:${port}/cockpit`));
}
for(const sig of ["SIGTERM","SIGINT"] as const)process.on(sig,()=>{clearInterval(historyTimer);cockpit.stop();lanServer?.close();lanServer?.closeAllConnections();server.closeAllConnections?.();server.close(()=>{history.close();recorder.close();process.exit(0);});});
