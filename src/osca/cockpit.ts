import {sampleActivity,summarize,type Activity} from "./agent-activity.js";
import { agyState, readAgyMarkers, type AgyMarker, type AgyState } from "./agy-activity.js";
import type { StrataReading } from "./operations.js";
import {spawn,type ChildProcess} from "node:child_process";
import fs from "node:fs/promises";
import fsSync from "node:fs";
import os from "node:os";
import path from "node:path";
import {command,fetchJson,tail} from "./io.js";
import {flightdeckFrame,type FlightdeckFrame} from "./flightdeck/index.js";
import {modelRates,readModelCatalog,strataInstance,type CatalogOptions,type ModelCatalog,type ModelInstance} from "./flightdeck/models.js";
import type {FlightRecorder} from "./recorder.js";

// Live data for the OSCA cockpit page. Read-only: a native sampler (osca-sensors), the Ollama server log,
// `orca terminal list` and the Neo status API. The frame contains no session IDs, paths, PIDs or terminal text.

export type Lamp="active"|"idle"|"off"|"unknown";
export type Level="ok"|"caution"|"warning";
export type LlmPhase="idle"|"reading"|"writing"|"unknown";
export interface SensorFrame{t:number;cpu?:number;cores?:number[];agyLaunch?:number;gpu?:number;temp?:{max:number;avg:number;hottest:number;sensors:number};thermal?:string;swap?:number;pressure?:number}
export interface LlmState{phase:LlmPhase;tps:number|null;lastTps:number|null;prefillTps:number|null;progress:number|null}
export interface LoadedEngine{kind:"ollama"|"strata"|"inkling";model:string}
export interface OrcaState{running:boolean;terminals:number;active:number;pi:number;piActive:number}
export interface Alert{level:Exclude<Level,"ok">;text:string}
export interface ImageGenerationStatus{model:string;state:"ready"|"busy"|"offline";completed:number|null;lastMs:number|null}
export interface CockpitFrame{
 ok:true;t:number;
 live:{cpu:number|null;cores:number[];gpu:number|null;at:number|null};
 temp:{max:number|null;avg:number|null;hottest:number|null;thermal:string;level:Level};
 memory:{swapBytes:number|null;pressure:"NORMAL"|"WARN"|"CRITICAL"|null;level:Level};
 llm:LlmState&{model:string|null;loaded:boolean;lamp:Lamp;engines:LoadedEngine[]};
 strata:LlmState|null;
 inkling:LlmState|null;
 agents:{pi?:{lamp:Lamp;open:number;working:number};claudeBackground?:boolean;hermesOrigin?:Activity["origin"];owners?:Record<string,string>;claude:{lamp:Lamp;open:number;working:number};codex:{lamp:Lamp;working:number;partial:boolean};agy:{lamp:Lamp;state:AgyState};hermes:{lamp:Lamp;whatsapp:string|null};orca:{lamp:Lamp;terminals:number;active:number;pi:number;piActive:number}};
 quota:{claude:{h5:QuotaWindow;d7:QuotaWindow};codex:{h5:QuotaWindow;d7:QuotaWindow};agyGemini:{h5:QuotaWindow;d7:QuotaWindow};agyClaudeGpt:{h5:QuotaWindow;d7:QuotaWindow}};
 tokens:TokenTotals|null;
 tokenStatus:TokenStatus;
 flightdeck:FlightdeckFrame|null;
 modelInstances:ModelInstance[];
 imageGeneration?:ImageGenerationStatus;
 modelCatalog:ModelCatalog;
 alerts:Alert[];
 sources:{sensors:boolean;neo:boolean;orca:boolean;llm:boolean;ledger:boolean};
}
export interface QuotaWindow{remaining:number|null;reset:number|null}
export interface TokenRange{requests:number;inNew:number;inTotal:number;out:number}
export interface TokenStatus{state:"fresh"|"stale"|"offline";ageMs:number|null}
export interface TokenTotals{init:string;at:number;ranges:{h1:TokenRange;h24:TokenRange;month:TokenRange;year:TokenRange;total:TokenRange};perDay:{inNew:number;out:number}}

// Totals from the independent OSCA Token Ledger service (127.0.0.1:9466). Only numbers are passed on.
export function parseLedger(body:any,now=Date.now()):TokenTotals{
 const keys=["h1","h24","month","year","total"] as const;
 if(body?.ok!==true||typeof body.init!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(body.init)||!body.ranges)throw new Error("Invalid ledger response");
 const num=(v:unknown)=>{
  if(typeof v!=="number"||!Number.isInteger(v)||v<0)throw new Error("Invalid ledger number");
  return v;
 };
 const at=num(body.at);
 if(at<=0||at>now+5000)throw new Error("Invalid ledger timestamp");
 const ranges=Object.fromEntries(keys.map(k=>{
  const r=body.ranges[k];
  if(!r)throw new Error("Missing range");
  return [k,{requests:num(r.requests),inNew:num(r.inNew),inTotal:num(r.inTotal),out:num(r.out)}];
 })) as TokenTotals["ranges"];
 return {init:body.init,at,ranges,perDay:{inNew:num(body.perDay?.inNew),out:num(body.perDay?.out)}};
}

const TOKEN_STALE_MS=60000,TOKEN_OFFLINE_MS=120000;
function tokenStatus(tokens:TokenTotals|null,now:number,failedSince:number|null):TokenStatus{
 const ageMs=tokens?Math.max(0,now-tokens.at):null;
 if(ageMs===null&&failedSince===null)return {state:"offline",ageMs};
 if((ageMs??0)>=TOKEN_OFFLINE_MS||(failedSince!==null&&now-failedSince>=TOKEN_OFFLINE_MS))return {state:"offline",ageMs};
 if(failedSince!==null||(ageMs??0)>=TOKEN_STALE_MS)return {state:"stale",ageMs};
 return {state:"fresh",ageMs};
}

export const LIMITS={load:{caution:70,warning:90},temp:{caution:85,warning:95},swap:{caution:1024**3,warning:8*1024**3},quota:{caution:20,warning:10}} as const;
const ACTIVE_WINDOW_MS=15000,LLM_STALE_MS=12000;

export function parseSensorLine(line:string):SensorFrame|null{
 let d:any;try{d=JSON.parse(line);}catch{return null;}
 if(!d||typeof d!=="object"||!Number.isFinite(d.t))return null;
 const pct=(v:unknown)=>typeof v==="number"&&Number.isFinite(v)&&v>=0&&v<=100?v:undefined;
 const f:SensorFrame={t:d.t};
 if(Number.isSafeInteger(d.agyLaunch)&&d.agyLaunch>=0&&d.agyLaunch<=d.t)f.agyLaunch=d.agyLaunch;
 f.cpu=pct(d.cpu);f.gpu=pct(d.gpu);
 if(Array.isArray(d.cores))f.cores=d.cores.map((x:unknown)=>pct(x)??0).slice(0,64);
 if(d.temp&&[d.temp.max,d.temp.avg,d.temp.hottest].every(v=>typeof v==="number"&&v>0&&v<150))f.temp={max:d.temp.max,avg:d.temp.avg,hottest:d.temp.hottest,sensors:Number(d.temp.sensors)||0};
 if(typeof d.thermal==="string")f.thermal=d.thermal;
 if(typeof d.swap==="number"&&d.swap>=0)f.swap=d.swap;
 if(Number.isInteger(d.pressure))f.pressure=d.pressure;
 return f;
}

// llama-server lines in the Ollama log: "prompt processing ... progress = 0.81, t = 5.21 s / 850.47 tokens per second",
// "n_gen = 5853, tg = 16.79 t/s, tg_3s = 16.64 t/s", "stop processing", "all slots are idle". The lines carry no timestamp,
// so the file's modification time decides whether a reading/writing phase is still current.
// The input rate is the momentary rate between two consecutive progress lines of the same task (Δtokens / Δtime).
// The rate printed by llama-server is an average since the start of the prompt and includes reused cache, so it is
// only used as a fallback when neither a previous line of that task nor its cache size is available.
export function parseLlamaLog(raw:string,modifiedAt:number,now=Date.now()):LlmState{
 let phase:LlmPhase="unknown",tps:number|null=null,lastTps:number|null=null,prefillTps:number|null=null,progress:number|null=null;
 let prev:{task:string;n:number;t:number}|null=null,cached:{task:string;n:number}|null=null;
 for(const line of raw.split("\n")){
  let m:RegExpExecArray|null;
  // A new prompt means llama-server starts reading; the first progress line can take seconds.
  if(/\| new prompt,/.test(line)){phase="reading";progress=0;prefillTps=null;tps=null;continue;}
  if((m=/task (\d+) \| cached n_tokens = (\d+)/.exec(line))){cached={task:m[1],n:Number(m[2])};continue;}
  if((m=/task (\d+) \| prompt processing, n_tokens =\s*(\d+), progress = ([\d.]+), t =\s*([\d.]+) s \/\s*([\d.]+) tokens per second/.exec(line))){
   const task=m[1],n=Number(m[2]),t=Number(m[4]);phase="reading";progress=Number(m[3]);tps=null;
   // First line of a task: subtract the reused cache reported just before ("cached n_tokens").
   const base=prev&&prev.task===task?prev:cached&&cached.task===task?{n:cached.n,t:0}:null;
   // The final line (progress 1.00) jumps to the end position and gives no real rate; keep the previous value then.
   const inst=base&&t>base.t&&n>base.n&&progress<1?(n-base.n)/(t-base.t):null;
   prefillTps=inst!==null&&inst<5000?Math.round(inst*10)/10:prev&&prev.task===task?prefillTps:Number(m[5]);prev={task,n,t};continue;}
  if((m=/prompt processing,.*progress = ([\d.]+).*?\/\s*([\d.]+) tokens per second/.exec(line))){phase="reading";progress=Number(m[1]);prefillTps=Number(m[2]);tps=null;continue;}
  if((m=/n_gen =\s*\d+, tg =\s*([\d.]+) t\/s(?:, tg_\d+s =\s*([\d.]+) t\/s)?/.exec(line))){phase="writing";const now3=Number(m[2]??m[1]);tps=Number.isFinite(now3)?now3:null;lastTps=Number(m[1]);progress=null;continue;}
  if(/stop processing|all slots are idle/.test(line)){phase="idle";tps=null;progress=null;}
 }
 if((phase==="reading"||phase==="writing")&&now-modifiedAt>LLM_STALE_MS){phase="idle";tps=null;progress=null;}
 return {phase,tps,lastTps,prefillTps,progress};
}

export function parseOrcaTerminals(body:any,now=Date.now()):OrcaState{
 const r=body?.result??body;const list:any[]=Array.isArray(r)?r:Array.isArray(r?.terminals)?r.terminals:[];
 if(body?.ok===false)throw new Error("Orca runtime unavailable");
 const recent=(t:any)=>typeof t?.lastOutputAt==="number"&&now-t.lastOutputAt<ACTIVE_WINDOW_MS;
 const isPi=(t:any)=>typeof t?.title==="string"&&/^(?:pi|π)(?![a-z0-9])/i.test(t.title.trim());
 const live=list.filter(t=>t&&t.connected!==false);
 return {running:true,terminals:live.length,active:live.filter(recent).length,pi:live.filter(isPi).length,piActive:live.filter(t=>isPi(t)&&recent(t)).length};
}

const level=(v:number|null,c:number,w:number):Level=>v===null?"ok":v>=w?"warning":v>=c?"caution":"ok";
const pressureName=(p:number|undefined)=>p===1?"NORMAL":p===2?"WARN":p===4?"CRITICAL":null;

/** Model name while Strata holds its model in memory (idle, reading or generating); null while unloaded or unknown. */
export function strataLoadedModel(body:any):string|null{
 const state=body?.live?.state;
 if(state!=="idle"&&state!=="reading"&&state!=="generating")return null;
 const name=body?.engine?.model;
 return typeof name==="string"&&name?name:"strata";
}

export function parseStrataMetrics(body:any):LlmState|null{
 const live=body?.live;
 const rate=(value:unknown)=>typeof value==="number"&&Number.isFinite(value)&&value>=0?value:null;
 let phase:LlmPhase;
 switch(live?.state){
  case "reading":phase="reading";break;
  case "generating":phase="writing";break;
  case "unloaded":
  case "idle":phase="idle";break;
  default:return null;
 }
 const read=rate(live.prompt_read),total=rate(live.prompt_total);
 return {phase,tps:phase==="writing"?rate(live.tok_s):null,lastTps:null,
  prefillTps:phase==="reading"?rate(live.prefill_tok_s_mean):null,
  progress:phase==="reading"&&read!==null&&total!==null&&total>0?Math.min(1,read/total):null};
}

export interface SlotSample{task:number;read:number;written:number;at:number}
export const INKLING_PREFILL_WINDOW_MS=15000,INKLING_PREFILL_MIN_MS=5000;
/**
 * Rates from llama-server slot counters. Decode (n_decoded) moves per token, so the last poll is enough. The prompt counter
 * (n_prompt_tokens_processed) moves in blocks of 2048 tokens, one block every 5-15 s under load, so a per-second delta is
 * almost always 0: prefill is averaged over a 15 s window and stays unknown (null) until 5 s of the same task are seen.
 */
export function inklingFlow(previous:SlotSample[],cur:SlotSample):{samples:SlotSample[];tps:number|null;prefillTps:number|null}{
 const samples=[...previous.filter(s=>s.task===cur.task&&cur.at-s.at<=INKLING_PREFILL_WINDOW_MS&&s.at<cur.at),cur];
 const last=samples.length>1?samples[samples.length-2]:null;
 const tps=cur.written>0&&last&&cur.written>=last.written&&cur.at>last.at?(cur.written-last.written)/((cur.at-last.at)/1000):null;
 const base=samples[0];const span=cur.at-base.at;
 const prefillTps=cur.written===0&&span>=INKLING_PREFILL_MIN_MS&&cur.read>=base.read?(cur.read-base.read)/(span/1000):null;
 return {samples,tps,prefillTps};
}

export interface CockpitInputs{activity?:Activity|null;sensors:SensorFrame|null;llm:LlmState|null;strata?:LlmState|null;inkling?:LlmState|null;strataModel?:string|null;inklingModel?:string|null;orca:OrcaState|null;agyMarkers?:AgyMarker[]|null;status:any|null;tokens?:TokenTotals|null;tokenFailureSince?:number|null;flightdeck?:FlightdeckFrame|null;modelInstances?:ModelInstance[];modelCatalog?:ModelCatalog;now?:number}
export function cockpitFrame(i:CockpitInputs):CockpitFrame{
 const now=i.now??Date.now();const s=i.status?.snapshot;const sensors=i.sensors&&now-i.sensors.t<5000?i.sensors:null;
 const sessions=(x:any)=>Array.isArray(x?.value?.sessions)?x.value.sessions:[];
 const claudeS=sessions(s?.claude),codexS=sessions(s?.codex);
 const working=(l:any[])=>l.filter(x=>x?.state==="working").length;
 const claudeWorking=working(claudeS),codexWorking=working(codexS);
 const lampFor=(ok:boolean,active:boolean):Lamp=>!ok?"unknown":active?"active":"idle";
 const agy=agyState(sensors?.t!==undefined&&sensors.t<=now?sensors.agyLaunch:undefined,i.agyMarkers===undefined?[]:i.agyMarkers,now);
 const hermesState=s?.hermes?.value?.state;
 const models:any[]=Array.isArray(s?.ollama?.value?.models)?s.ollama.value.models:[];
 const llm=i.llm??{phase:"unknown" as LlmPhase,tps:null,lastTps:null,prefillTps:null,progress:null};
 // "Loaded" means any local engine holds a model: Ollama (api/ps), Strata (metrics state not unloaded), Inkling (slots answer).
 const instances=i.modelInstances??[
  ...models.map((m:any,index):ModelInstance=>({id:"ollama-"+index,engine:"ollama",model:String(m?.name??"Ollama"),
   state:models.length===1?llm.phase:"unknown",active:null,...modelRates(models.length===1?llm:null),
   context:null,contextBasis:null})),
  ...(i.strataModel?[{id:"strata",engine:"strata" as const,model:i.strataModel,state:i.strata?.phase??"unknown",
   active:null,...modelRates(i.strata??null),context:null,contextBasis:null}]:[]),
  ...(i.inkling&&i.inklingModel?[{id:"inkling",engine:"inkling" as const,model:i.inklingModel,state:i.inkling.phase,
   active:null,...modelRates(i.inkling),context:null,contextBasis:null}]:[]),
 ];
 const engines:LoadedEngine[]=i.modelInstances?instances.filter(x=>x.state!=="unloaded").map(({engine,model})=>({kind:engine,model})):[

  ...(models.length?[{kind:"ollama" as const,model:String(models[0]?.name??"ollama")}]:[]),
  ...(i.strataModel?[{kind:"strata" as const,model:i.strataModel}]:[]),
  ...(i.inkling?[{kind:"inkling" as const,model:i.inklingModel||"inkling"}]:[])];
 const engineActive=llm.phase==="reading"||llm.phase==="writing"||instances.some(x=>x.state==="reading"||x.state==="writing")||[i.strata,i.inkling].some(x=>x?.phase==="reading"||x?.phase==="writing");
 const q=(qq:any,label:string):QuotaWindow=>{const w=Array.isArray(qq?.windows)?qq.windows.find((x:any)=>x?.label===label):null;return {remaining:typeof w?.remaining==="number"?w.remaining:null,reset:typeof w?.reset==="number"?w.reset:null};};
 const thermal=sensors?.thermal??"unknown";const tMax=sensors?.temp?.max??null;
 const thermalLevel:Level=thermal==="critical"?"warning":thermal==="serious"?"caution":"ok";const sensorLevel=level(tMax,LIMITS.temp.caution,LIMITS.temp.warning);
 const tempLevel:Level=thermalLevel==="warning"||sensorLevel==="warning"?"warning":thermalLevel==="caution"||sensorLevel==="caution"?"caution":"ok";
 const pressure=pressureName(sensors?.pressure);const swap=sensors?.swap??null;
 const swapLevel=level(swap,LIMITS.swap.caution,LIMITS.swap.warning);
 const memLevel:Level=pressure==="CRITICAL"?"warning":pressure==="WARN"&&swapLevel==="ok"?"caution":swapLevel;
 const tokens=i.tokens??null,tokenHealth=tokenStatus(tokens,now,i.tokenFailureSince??null);
 const sample=i.activity?summarize(i.activity,instances):null;
 const piWorking=Math.max(sample?.working??0,i.orca?.piActive??0);
 const piOpen=Math.max(sample?.open??0,i.orca?.pi??0);
 const background=sample?.background??false;
 const frame:CockpitFrame={ok:true,t:now,
  live:{cpu:sensors?.cpu??null,cores:sensors?.cores??[],gpu:sensors?.gpu??null,at:sensors?.t??null},
  temp:{max:tMax,avg:sensors?.temp?.avg??null,hottest:sensors?.temp?.hottest??null,thermal,level:tempLevel},
  memory:{swapBytes:swap,pressure,level:memLevel},
  llm:{...llm,model:engines[0]?.model??null,loaded:engines.length>0,engines,lamp:!s&&!engines.length?"unknown":engineActive?"active":engines.length?"idle":"off"},
  strata:i.strata??null,
  inkling:i.inkling??null,
  agents:{
   pi:{lamp:piWorking?"active":piOpen?"idle":sample?"off":"unknown",open:piOpen,working:piWorking},
   claudeBackground:background,owners:sample?.labels??{},
   hermesOrigin:hermesState==="working"?i.activity?.origin:null,
   claude:{lamp:background?"active":lampFor(!!s?.claude,claudeWorking>0),open:claudeS.filter((x:any)=>x?.open).length,working:claudeWorking},
   codex:{lamp:lampFor(!!s?.codex,codexWorking>0),working:codexWorking,partial:s?.codex?.quality!=="ok"},
   agy:{state:agy,lamp:agy==="WORKING"?"active":agy==="UNKNOWN"?"unknown":agy==="CLOSED"?"off":"idle"},
   hermes:{lamp:!s?.hermes||hermesState==="unknown"?"unknown":hermesState==="stopped"?"off":lampFor(true,hermesState==="working"),whatsapp:s?.hermes?.value?.whatsapp??null},
   orca:i.orca?{lamp:i.orca.active>0?"active":"idle",terminals:i.orca.terminals,active:i.orca.active,pi:i.orca.pi,piActive:i.orca.piActive}:{lamp:"off",terminals:0,active:0,pi:0,piActive:0},
  },
  quota:{claude:{h5:q(s?.claudeQuota,"5h"),d7:q(s?.claudeQuota,"7d")},codex:{h5:q(s?.codexQuota,"5h"),d7:q(s?.codexQuota,"7d")},agyGemini:{h5:q(s?.agyGeminiQuota,"5h"),d7:q(s?.agyGeminiQuota,"7d")},agyClaudeGpt:{h5:q(s?.agyClaudeGptQuota,"5h"),d7:q(s?.agyClaudeGptQuota,"7d")}},
  tokens,
  tokenStatus:tokenHealth,
  flightdeck:i.flightdeck??null,
  modelInstances:instances,
  modelCatalog:i.modelCatalog??{state:"loading",models:[]},
  alerts:[],
  sources:{sensors:!!sensors,neo:!!s,orca:!!i.orca,llm:!!i.llm,ledger:tokenHealth.state==="fresh"},
 };
 frame.alerts=alerts(frame);
 return frame;
}

export function alerts(f:CockpitFrame):Alert[]{
 const a:Alert[]=[];const gib=(b:number)=>(b/1024**3).toFixed(1)+" GB";
 if(f.temp.level!=="ok")a.push({level:f.temp.level,text:`TEMP ${f.temp.max??"—"}°C · THERMAL ${f.temp.thermal.toUpperCase()}`});
 if(f.memory.level!=="ok")a.push({level:f.memory.level,text:`SWAP ${f.memory.swapBytes===null?"—":gib(f.memory.swapBytes)} · MEM ${f.memory.pressure??"—"}`});
 if(f.live.cpu!==null&&f.live.cpu>=LIMITS.load.warning)a.push({level:"caution",text:`CPU LOAD ${Math.round(f.live.cpu)}%`});
 const quota=(name:string,w:QuotaWindow)=>{if(w.remaining===null)return;const l=w.remaining<=LIMITS.quota.warning?"warning":w.remaining<=LIMITS.quota.caution?"caution":"ok";if(l!=="ok")a.push({level:l,text:`${name} QUOTA ${Math.round(w.remaining)}% LEFT`});};
 quota("CLAUDE 5H",f.quota.claude.h5);quota("CLAUDE 7D",f.quota.claude.d7);quota("CODEX 5H",f.quota.codex.h5);quota("CODEX 7D",f.quota.codex.d7);
 quota("AGY GEMINI 5H",f.quota.agyGemini.h5);quota("AGY GEMINI 7D",f.quota.agyGemini.d7);quota("AGY CLAUDE/GPT 5H",f.quota.agyClaudeGpt.h5);quota("AGY CLAUDE/GPT 7D",f.quota.agyClaudeGpt.d7);
 if(!f.sources.sensors)a.push({level:"caution",text:"SENSOR LINK LOST"});
 if(f.flightdeck?.import.status==="fehler")a.push({level:"warning",text:"LEDGER IMPORT ERROR"});
 if(f.flightdeck&&f.flightdeck.offiziell===null)a.push({level:"caution",text:"LEDGER OFFIZIELL NICHT VERFUEGBAR"});
 if(!f.sources.neo)a.push({level:"caution",text:"NEO STATUS UNAVAILABLE"});
 return a.sort((x,y)=>(x.level==="warning"?0:1)-(y.level==="warning"?0:1));
}

export interface HubOptions{mingHealthUrl?:string;sensorsBin:string;agyActivityDir?:string;upstream:string;orcaBin?:string|null;ollamaLog?:string;intervalMs?:number;recorder?:FlightRecorder|null;ledgerUrl?:string|null;strataMetricsUrl?:string;additionalStrataMetricsUrls?:string[];modelCatalog?:CatalogOptions;flightdeckDataDir?:string|null}
export class CockpitHub{
 private agyActivity:{launch:number;at:number;markers:AgyMarker[]|null}|null=null;
 private activity:Activity|null=null;
 private sensors:SensorFrame|null=null;private llm:LlmState|null=null;private orca:OrcaState|null=null;private status:any=null;private tokens:TokenTotals|null=null;private ledgerBody:any=null;private ledgerError:string|null=null;private ledgerReceivedAt:number|null=null;private ledgerFailureSince:number|null=null;private flightdeck:FlightdeckFrame|null=null;
 private strata:LlmState|null=null;
 private imageGeneration:ImageGenerationStatus={model:"ming-image-0.2-design",state:"offline",completed:null,lastMs:null};
 private strataInstances=new Map<string,ModelInstance>();
 private strataReadings=new Map<number,StrataReading>();
 operationsStrata():StrataReading[]{return [...this.strataReadings.values()];}
 private ollamaInstances:ModelInstance[]=[];
 private inklingInstance:ModelInstance|null=null;
 private modelCatalog:ModelCatalog={state:"loading",models:[]};
 private inkling:LlmState|null=null;
 private inklingSamples:SlotSample[]=[];
 private inklingModel:string|null=null;private inklingModelAt=0;private strataModel:string|null=null;
 private child:ChildProcess|null=null;private timers:NodeJS.Timeout[]=[];private stopped=false;private restartDelay=1000;
 private listeners=new Set<(f:CockpitFrame)=>void>();
 constructor(private o:HubOptions){if(o.ledgerUrl)this.ledgerFailureSince=Date.now();}
 start():this{
  this.spawnSensors();
  const every=(ms:number,fn:()=>Promise<void>)=>{let busy=false;const run=()=>{if(busy)return;busy=true;fn().catch(()=>{}).finally(()=>{busy=false;});};run();this.timers.push(setInterval(run,ms));};
  every(2000,async()=>{this.activity=await sampleActivity().catch(()=>null);});
  if(this.o.agyActivityDir)every(1000,()=>this.pollAgy());
  every(1000,()=>this.pollLlm());
  every(1000,()=>this.pollInkling());
  const strataMetricsUrl=this.o.strataMetricsUrl;
  if(strataMetricsUrl)every(1000,()=>this.pollStrata(strataMetricsUrl,true));
  for(const url of new Set(this.o.additionalStrataMetricsUrls??[])){
   if(url!==strataMetricsUrl)every(1000,()=>this.pollStrata(url,false));
  }
  every(2000,()=>this.pollOllamaModels());
  const mingHealthUrl=this.o.mingHealthUrl;
  if(mingHealthUrl)every(1000,()=>this.pollMing(mingHealthUrl));
  if(this.o.modelCatalog){
   const options=this.o.modelCatalog;
   every(60000,async()=>{try{this.modelCatalog=await readModelCatalog(options);}
    catch{this.modelCatalog={state:"unavailable",models:[]};}});
  }
  if(this.o.recorder){const rec=this.o.recorder;this.timers.push(setInterval(()=>{try{rec.record(this.frame());}catch{}},1000));}every(3000,()=>this.pollOrca());every(2000,()=>this.pollStatus());if(this.o.ledgerUrl)every(15000,()=>this.pollLedger());
  this.timers.push(setInterval(()=>{if(!this.listeners.size)return;const f=this.frame();for(const l of this.listeners){try{l(f);}catch{}}},this.o.intervalMs??250));
  return this;
 }
 stop():void{this.stopped=true;for(const t of this.timers)clearInterval(t);this.timers=[];this.child?.kill("SIGTERM");this.child=null;this.listeners.clear();}
 frame():CockpitFrame{
  const now=Date.now();
  const observed=this.agyActivity;
  const agyMarkers=!this.o.agyActivityDir?[]:observed?.launch===this.sensors?.agyLaunch&&observed&&now-observed.at<3000?observed.markers:null;
  const frame=cockpitFrame({activity:this.activity,now,agyMarkers,sensors:this.sensors,llm:this.llm,strata:this.strata,inkling:this.inkling,strataModel:this.strataModel,inklingModel:this.inklingModel,orca:this.orca,status:this.status,tokens:this.tokens,tokenFailureSince:this.ledgerFailureSince,flightdeck:this.flightdeck,
  modelCatalog:this.modelCatalog,modelInstances:[
   ...[...this.strataInstances.values()].sort((a,b)=>a.id.localeCompare(b.id)),
   ...this.ollamaInstances.map(row=>this.ollamaInstances.length===1?{...row,state:this.llm?.phase??"unknown",...modelRates(this.llm)}:row),
   ...(this.inklingInstance?[this.inklingInstance]:[]),
  ]});
  if(this.o.mingHealthUrl)frame.imageGeneration=this.imageGeneration;
  return frame;
 }
 subscribe(fn:(f:CockpitFrame)=>void):()=>void{this.listeners.add(fn);return ()=>{this.listeners.delete(fn);};}
 get subscribers():number{return this.listeners.size;}
 get recorder():FlightRecorder|null{return this.o.recorder??null;}
 private spawnSensors():void{
  if(this.stopped)return;let child:ChildProcess;
  try{child=spawn(this.o.sensorsBin,[String(this.o.intervalMs??250)],{stdio:["ignore","pipe","ignore"]});}catch{this.retrySensors();return;}
  this.child=child;let buf="";
  child.stdout?.on("data",(b:Buffer)=>{buf+=b.toString("utf8");if(buf.length>256*1024)buf="";let n;while((n=buf.indexOf("\n"))>=0){const f=parseSensorLine(buf.slice(0,n));buf=buf.slice(n+1);if(f){this.sensors=f;this.restartDelay=1000;}}});
  child.on("error",()=>{});child.on("exit",()=>{if(this.child===child)this.child=null;this.retrySensors();});
 }
 private retrySensors():void{if(this.stopped)return;const t=setTimeout(()=>this.spawnSensors(),this.restartDelay);t.unref();this.restartDelay=Math.min(this.restartDelay*2,30000);}
 private async pollAgy():Promise<void>{
  const launch=this.sensors?.agyLaunch;
  if(!launch||!this.o.agyActivityDir){this.agyActivity=null;return;}
  const at=Date.now();
  const markers=await readAgyMarkers(this.o.agyActivityDir,launch);
  this.agyActivity={launch,at,markers};
 }
 private async pollLlm():Promise<void>{
  const file=this.o.ollamaLog??path.join(os.homedir(),".ollama/logs/server.log");
  try{const st=await fs.stat(file);this.llm=parseLlamaLog(await tail(file,64*1024),st.mtimeMs);}catch{this.llm=null;}
 }
 private async pollOrca():Promise<void>{
  if(!this.o.orcaBin){this.orca=null;return;}
  try{this.orca=parseOrcaTerminals(JSON.parse(await command(this.o.orcaBin,["terminal","list","--json"],2500,2*1024*1024)));}catch{this.orca=null;}
 }
 private async pollInkling():Promise<void>{
  try{
   const slots=await fetchJson("http://127.0.0.1:11435/slots",900);
   if(!Array.isArray(slots)||!slots.length)throw new Error("Invalid Inkling slots");
   if(!this.inklingModel||Date.now()-this.inklingModelAt>30000){
    try{const m:any=await fetchJson("http://127.0.0.1:11435/v1/models",900);const name=m?.models?.[0]?.name??m?.data?.[0]?.id;this.inklingModel=typeof name==="string"&&name?name:this.inklingModel;this.inklingModelAt=Date.now();}catch{}
   }
   const busy=slots.filter((item:any)=>item?.is_processing===true);
   const slot=busy[0];
   const limits=slots.map((item:any)=>item?.n_ctx).filter((value:any)=>Number.isInteger(value)&&value>0);
   const context=limits.length===slots.length&&limits.every((value:number)=>value===limits[0])?limits[0]:null;
   const updateInstance=()=>{
    this.inklingInstance=this.inklingModel?{id:"inkling",engine:"inkling",model:this.inklingModel,
     state:this.inkling?.phase??"unknown",active:busy.length,...modelRates(busy.length===1?this.inkling:null),
     context,contextBasis:context===null?null:"slot"}:null;
   };
   if(!slot){this.inkling={phase:"idle",tps:null,lastTps:null,prefillTps:null,progress:null};this.inklingSamples=[];updateInstance();return;}
   const written=Number(slot.next_token?.[0]?.n_decoded),read=Number(slot.n_prompt_tokens_processed),task=Number(slot.id_task),now=Date.now();
   if(![written,read,task].every(Number.isFinite))throw new Error("Invalid Inkling counters");
   const flow=inklingFlow(this.inklingSamples,{task,read,written,at:now});this.inklingSamples=flow.samples;
   this.inkling={phase:written>0?"writing":"reading",tps:flow.tps,lastTps:null,prefillTps:flow.prefillTps,progress:null};
   updateInstance();
  }catch{this.inkling=null;this.inklingInstance=null;this.inklingSamples=[];this.inklingModel=null;}
 }
 private async pollStrata(url:string,primary:boolean):Promise<void>{
  try{
   const body=await fetchJson(url,900,512*1024,{Accept:"application/json"});
   const flow=parseStrataMetrics(body);
   const port=Number(new URL(url).port);
   const instance=strataInstance("strata-"+port,body,flow);
   const loaded=strataLoadedModel(body);
   const safeModel=loaded&&/^[a-zA-Z0-9][a-zA-Z0-9_.:+-]{0,95}$/.test(loaded)?loaded:null;
   this.strataReadings.set(port,{port,at:Date.now(),result:!instance?"invalid":loaded?"available":instance.state==="unloaded"?"unloaded":"invalid",model:safeModel});
   if(instance)this.strataInstances.set(url,instance);
   else this.strataInstances.delete(url);
   if(primary){this.strata=flow;this.strataModel=strataLoadedModel(body);}
  }catch(error){
   const port=Number(new URL(url).port);
   this.strataReadings.set(port,{port,at:Date.now(),result:error instanceof SyntaxError?"invalid":"unreachable",model:null});
   this.strataInstances.delete(url);
   if(primary){this.strata=null;this.strataModel=null;}
  }
 }
 private async pollMing(url:string):Promise<void>{
  try{
   const body=await fetchJson(url,800);
   if(body?.status!=="ok"||typeof body.model!=="string"||!body.model)throw new Error("Invalid Ming health response");
   const stats=body.image_stats;
   const completed=stats?.completed;
   const lastMs=stats?.last_ms;
   this.imageGeneration={model:body.model,state:stats?.busy===true?"busy":"ready",
    completed:Number.isSafeInteger(completed)&&completed>=0?completed:null,
    lastMs:typeof lastMs==="number"&&Number.isFinite(lastMs)&&lastMs>=0?lastMs:null};
  }catch{this.imageGeneration={model:this.imageGeneration.model,state:"offline",completed:null,lastMs:null};}
 }
 private async pollOllamaModels():Promise<void>{
  try{
   const body=await fetchJson("http://127.0.0.1:11434/api/ps",900);
   if(!Array.isArray(body?.models))throw new Error("Invalid Ollama model list");
   this.ollamaInstances=body.models.flatMap((m:any):ModelInstance[]=>{
    if(typeof m?.name!=="string"||!m.name)return [];
    return [{id:"ollama-"+m.name,engine:"ollama",model:m.name,state:"unknown",active:null,
     inputRate:null,outputRate:null,context:typeof m.context_length==="number"?m.context_length:null,contextBasis:"server"}];
   });
  }catch{this.ollamaInstances=[];}
 }
 private async pollLedger():Promise<void>{
  // Read-only GET /api/tokens (never the Ledger CLI: cli.js runs ledger.run() and would write).
  try{
   const body=await fetchJson(`${this.o.ledgerUrl}/api/tokens`,3000);
   const tokens=parseLedger(body);
   this.tokens=tokens;
   this.ledgerBody=body;
   this.ledgerReceivedAt=Date.now();
   this.ledgerError=typeof body.lastError==="string"&&body.lastError?body.lastError:null;
   this.ledgerFailureSince=this.ledgerError?this.ledgerFailureSince??this.ledgerReceivedAt:null;
  }catch(e){
   this.ledgerError=e instanceof Error?e.message:"unknown";
   this.ledgerFailureSince??=Date.now();
  }
  this.flightdeck=this.buildFlightdeck();
 }
 private buildFlightdeck():FlightdeckFrame|null{
  if(!this.o.ledgerUrl||!this.o.flightdeckDataDir)return null;
  const dir=this.o.flightdeckDataDir;
  try{return flightdeckFrame({ledgerBody:this.ledgerBody,ledgerError:this.ledgerError,ledgerUrl:this.o.ledgerUrl,ledgerReceivedAt:this.ledgerReceivedAt,
   readText:name=>{try{return fsSync.readFileSync(path.join(dir,name),"utf8");}catch{return null;}}});}
  catch{return null;}
 }
 private async pollStatus():Promise<void>{try{this.status=await fetchJson(`${this.o.upstream}/api/status`,2500,4*1024*1024);}catch{this.status=null;}}
}
