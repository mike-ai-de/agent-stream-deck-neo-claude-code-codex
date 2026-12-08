import path from "node:path";
import {command, jsonFile} from "../io.js";
import type {LlmState, LoadedEngine} from "../cockpit.js";

export interface ModelInstance {
 id:string;
 engine:LoadedEngine["kind"];
 model:string;
 state: LlmState["phase"] | "unloaded";
 active:number|null;
 inputRate:number|null;
 outputRate:number|null;
 context:number|null;
 contextBasis:"slot"|"server"|null;
}

export interface ModelProfile {
 alias:string;
 label:string|null;
 recommendedContext:number|null;
 outputReserve:number|null;
 clientContext:number|null;
 tested:boolean|null;
}

export interface ModelStock {
 name:string;
 engine:string;
 architecture:string|null;
 quantization:string|null;
 documentedContext:number|null;
 complete:boolean;
 profiles:ModelProfile[];
}

export interface ModelCatalog {state:"loading"|"ready"|"unavailable";models:ModelStock[]}
export interface CatalogOptions {kitRoot:string;coreRoot:string;python:string}

const number=(value:unknown):number|null=>typeof value==="number"&&Number.isFinite(value)&&value>=0?value:null;

export function modelRates(flow:LlmState|null):Pick<ModelInstance,"inputRate"|"outputRate">{
 return {inputRate:flow?.phase==="reading"?flow.prefillTps:null,outputRate:flow?.phase==="writing"?flow.tps:null};
}

export function strataInstance(id:string, body:any, flow:LlmState|null):ModelInstance|null{
 const model=body?.engine?.model;
 if(typeof model!=="string"||!model||!flow)return null;
 const state=body.live.state==="unloaded"?"unloaded":flow.phase;
 return {id,engine:"strata",model,state,active:state==="idle"||state==="unloaded"?0:number(body.live.running)??1,
  ...modelRates(flow),context:number(body.engine.max_context),contextBasis:"server"};
}

export function catalogFromInventory(inventory:any, releases:any, profiles:any):ModelCatalog{
 if(inventory?.schema_version!==1||!Array.isArray(inventory.models))throw new Error("Ungültiger CORE-Index");
 const configured=Array.isArray(releases?.releases)?releases.releases:[];
 const settings=Array.isArray(profiles?.profiles)?profiles.profiles:[];
 const models:ModelStock[]=inventory.models.map((entry:any)=>{
  const candidates=configured.filter((release:any)=>release.storage_id===entry.id);
  const discovered=Array.isArray(entry.profiles)?entry.profiles:[];
  const aliases=new Set<string>([...discovered.map((p:any)=>p.alias),...candidates.map((p:any)=>p.alias)]);
  const name=entry.name??discovered[0]?.alias??entry.engine;
  const source=entry.documented_max_context?.source;
  return {name,engine:entry.engine,complete:entry.storage_complete??discovered.some((p:any)=>p.storage_complete),
   architecture:typeof source==="string"?(/^GGUF-Dateikopf: Feld ([^.]+)\.context_length/.exec(source)?.[1]??null):null,
   quantization:typeof name==="string"?(/(?:^|[-_])((?:UD-)?(?:IQ|Q)[1-8](?:_[A-Z0-9]+)*)(?=$|[-.:])/i.exec(name)?.[1]??null):null,
   documentedContext:number(entry.documented_max_context?.value??discovered[0]?.documented_max_context?.value),
   profiles:[...aliases].flatMap(alias=>{
    const matches=candidates.filter((r:any)=>r.alias===alias);
    return (matches.length?matches:[null]).map((r:any)=>{
     const p=settings.find((c:any)=>c.id===r?.context_profile);
     return {alias,label:r?.context_profile??null,recommendedContext:number(p?.recommended_context_per_request),
      outputReserve:number(p?.output_reserve),clientContext:number(p?.client_settings?.contextWindow??p?.client_settings?.opencode_limit_context),
      tested:p?p.status==="erprobt":null};
    });
   })};
 });
 return {state:"ready",models};
}

export async function readModelCatalog(o:CatalogOptions):Promise<ModelCatalog>{
 const runtime=path.join(o.kitRoot,"runtime");
 const config=path.join(o.kitRoot,"config");
 const script="import json,sys; sys.path.insert(0,sys.argv[1]); from core_index import inventory; print(json.dumps(inventory(sys.argv[2])))";
 const [raw,releases,profiles]=await Promise.all([
  command(o.python,["-B","-c",script,runtime,o.coreRoot],5000),
  jsonFile(path.join(config,"model-releases.json")),
  jsonFile(path.join(config,"context-profiles.json")),
 ]);
 return catalogFromInventory(JSON.parse(raw), releases, profiles);
}
