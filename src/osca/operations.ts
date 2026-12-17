import { constants } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { command } from "./io.js";

export type OperatingStatus = "healthy" | "warning" | "critical" | "unknown" | "stale";
export interface Reading {
  status: OperatingStatus;
  text: string;
  details: [string, string][];
  at: number | null;
}
export interface StrataReading {
  port: number;
  at: number;
  result: "available" | "unloaded" | "invalid" | "unreachable";
  model: string | null;
}
const minute = 60_000;
const day = 1440 * minute;
const mount = "/Volumes/OSCA-DATA";
const uuid = "4BF7DAF7-0B3C-4CA6-AB67-F908BE2DED7B";
const disk = mount + "/Backend/Docker/DockerDesktop/Docker.raw";
const gatewayHome = mount + "/Projects/OSCA-Hermes-Neustart-2026-10-26/runtime/hermes-home";
const profiles = ["default", "atlas", "claude", "gemini", "nexus", "prism"];
const services = ["db", "storage", "auth", "rest", "realtime", "kong", "studio",
  "pg_meta", "inbucket", "vector", "analytics", "edge_runtime"];
const initialBackup = {
  checkedAt: "2026-12-17T01:42:13+01:00",
  generationAt: "2026-12-16T12:13:00+01:00",
  minutePrecision: true,
  checksum: "verified",
};
const initialRestore = {
  checkedAt: "2026-12-16",
  scope: "database",
  result: "passed",
};
type Row = Omit<Reading, "at">;
type DataReading = Row & { identity: boolean | null };
type DockerReading = Row & { persistence: boolean | null };
type ObjectValue = Record<string, unknown>;
function obj(value:unknown):ObjectValue {
  if(!value || typeof value!=="object" || Array.isArray(value))throw new Error("unavailable");
  return value as ObjectValue;
}
function row(status:OperatingStatus,text:string,details:Row["details"]=[]):Row {
  return {status,text,details};
}
function stamp(value:unknown,now:number) {
  if(typeof value!=="string"||!/^\d{4}-\d\d-\d\dT/.test(value))throw new Error("invalid date");
  const parsed=Date.parse(value);
  if(!Number.isFinite(parsed)||parsed>now)throw new Error("invalid date");
  return parsed;
}
function iso(at:number) { return new Date(at).toISOString(); }
function capacity(bytes:number) { return (bytes/1024**3).toFixed(1)+" GiB"; }

export async function boundedJson(file:string):Promise<unknown> {
  const size=64*1024;
  const h=await fs.open(file,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
    const stat=await h.stat();
    if(!stat.isFile()||stat.size<2||stat.size>size)throw new Error("invalid file");
    const buffer=Buffer.alloc(size+1);
    let offset=0;
    while(offset<buffer.length){
      const {bytesRead}=await h.read(buffer,offset,buffer.length-offset,offset);
      if(!bytesRead)break;
      offset+=bytesRead;
    }
    if(offset>size)throw new Error("invalid file");
    return JSON.parse(buffer.subarray(0,offset).toString("utf8"));
  }finally{await h.close();}
}

interface Host {
  command: typeof command;
  json: typeof boundedJson;
  home: string;
}
const host:Host={command,json:boundedJson,home:os.homedir()};

export async function dataVolume(h=host):Promise<DataReading> {
  const mounts=await h.command("/sbin/mount",[],1600,128*1024);
  const target=mounts.split("\n").filter(line=>line.includes(" on "+mount+" ("));
  if(!target.length)return {...row("critical","OSCA-DATA ist am Sollpfad nicht eingehängt",[["Soll-Mount",mount]]),identity:false};
  const source=target.length===1?/^(\/dev\/disk\d+s\d+) on /.exec(target[0])?.[1]:null;
  if(!source)return {...row("critical","Mountquelle weicht ab"),identity:false};
  const raw=await h.command("/usr/sbin/diskutil",["info","-plist",mount],1800,64*1024);
  const d=obj(JSON.parse(await h.command("/usr/bin/plutil",["-convert","json","-o","-","-"],1000,64*1024,raw)));
  if(typeof d.VolumeUUID!=="string"||typeof d.DeviceIdentifier!=="string"||typeof d.MountPoint!=="string")
    throw new Error("invalid volume response");
  const observed=d.VolumeUUID.toUpperCase();
  const details:Row["details"]=[["Mount",mount]];
  if(observed!==uuid||source!=="/dev/"+d.DeviceIdentifier||d.MountPoint!==mount||d.FilesystemType!=="apfs")
    return {...row("critical","UUID, Gerät oder Mount weichen ab",details),identity:false};
  details.push(["Volume-Identität","Bestätigt"]);
  if(typeof d.WritableVolume!=="boolean"||typeof d.Locked!=="boolean"||typeof d.FileVault!=="boolean")
    return {...row("unknown","Schreibbarkeit oder Verschlüsselung nicht bestätigt",details),identity:null};
  details.push(["Schreibbar",d.WritableVolume?"Ja":"Nein"],["Verschlüsselung",d.Locked?"Gesperrt":d.FileVault?"Entsperrt":"Nicht aktiv"]);
  if(!d.WritableVolume||d.Locked||!d.FileVault||target[0].includes("read-only"))
    return {...row("critical","Volume erfüllt Startbedingungen nicht",details),identity:false};
  let summary="Eingehängt und schreibbar · Kapazität unbekannt";
  let status:OperatingStatus="unknown";
  try{
    // Match df to the diskutil device; no capacity can be attributed to an unmounted path.
    const df=await h.command("/bin/df",["-kP",mount],1100,4096);
    const line=df.split("\n").find(s=>s.trim().split(/\s+/)[0]===source);
    const fields=line?.trim().split(/\s+/)??[];
    const total=Number(fields[1])*1024,free=Number(fields[3])*1024;
    if(fields[5]===mount&&Number.isSafeInteger(total)&&Number.isSafeInteger(free)&&total>0&&free>=0&&free<=total){
      details.push(["Verfügbar",capacity(free)+" von "+capacity(total)]);
      summary=capacity(free)+" verfügbar";
      status=free/total<0.05?"critical":free/total<0.15?"warning":"healthy";
    }
  }catch{/* Identity remains valid without a capacity reading. */}
  return {...row(status,summary,details),identity:true};
}

export async function desktop(h=host):Promise<DockerReading> {
  const settings=path.join(h.home,"Library/Group Containers/group.com.docker/settings-store.json");
  let configured:boolean|null=null;
  try{
    const d=obj(await h.json(settings));
    if(typeof d.DataFolder==="string")configured=path.join(d.DataFolder,"Docker.raw")===disk;
  }catch{/* The job may lack access to the settings file. */}
  let diskOpen=false;
  if(configured!==false){
    try{
      const names=await h.command("/usr/sbin/lsof",["-nP","-Fc",disk],1700,8192);
      diskOpen=names.split("\n").some(s=>/^c(?:com\.apple\.Virtualization\.|com\.docker\.virtualization)/.test(s));
    }catch{/* No positive open-file evidence. */}
  }
  const persistence=configured===false?false:configured===true&&diskOpen?true:null;
  const details:Row["details"]=[
    ["Diskpfad",configured===true?"Freigegebener DATA-Pfad konfiguriert":configured===false?"Weicht vom freigegebenen DATA-Pfad ab":"Konfiguration nicht bestätigt"],
    ["Aktive Disk",diskOpen?"Virtualisierung hält die DATA-Disk offen":configured===false?"Pfadkonflikt":"Nicht bestätigt"],
  ];
  try{
    const socket="unix://"+path.join(h.home,".docker/run/docker.sock");
    const output=await h.command(path.join(h.home,".docker/bin/docker"),["--host",socket,"ps","-a","--format","{{.Names}}|{{.State}}|{{.Status}}"],2400,48*1024);
    const reported=new Map<string,[string,string]>();
    for(const line of output.trim().split("\n")){
      if(!line)continue;
      const [name,state,status]=line.split("|");
      if(!name||!state||!status)throw new Error("invalid container data");
      reported.set(name,[state,status]);
    }
    const running=[...reported.values()].filter(([state])=>state==="running").length;
    let critical=persistence===false, warning=false, healthy=0;
    for(const service of services){
      const observed=reported.get("supabase_"+service+"_Python_Trainer");
      const [state,status]=observed??["missing",""];
      const health=status.match(/\((healthy|unhealthy|health: starting)\)$/)?.[1];
      let description="Fehlt";
      if(service==="edge_runtime"&&(state==="exited"||state==="created"))description="Soll: beendet";
      else if(state!=="running"||health==="unhealthy"){
        description=state==="missing"?"Fehlt":health==="unhealthy"?"Healthcheck fehlgeschlagen":"Läuft nicht";
        critical=true;
      }else if(service==="edge_runtime"){description="Läuft entgegen Soll";warning=true;}
      else if(health==="healthy"){description="Healthcheck OK";if(service!=="rest")healthy++;}
      else if(service==="rest"&&!health)description="Läuft · ohne Healthcheck";
      else if(health==="health: starting"){description="Healthcheck läuft an";warning=true;}
      else{description="Healthcheck nicht bestätigt";warning=true;}
      details.push([service,description]);
    }
    return {...row(critical?"critical":warning||persistence!==true?"warning":"healthy",
      running+" von "+reported.size+" Containern laufen · "+healthy+" Soll-Healthchecks grün",details),persistence};
  }catch{
    return {...row(persistence===false?"critical":"unknown","Desktop-Daemon nicht verifizierbar",details),persistence};
  }
}

export function gatewayReading(raw:unknown,now:number):Reading {
  const g=obj(raw);
  const at=stamp(g.updated_at,now);
  if(typeof g.gateway_state!=="string"||!Array.isArray(g.served_profiles)||!Number.isSafeInteger(g.pid)||Number(g.pid)<=0)
    throw new Error("invalid gateway snapshot");
  const servedProfiles=g.served_profiles;
  const parkedProfiles=Array.isArray(g.parked_profiles)?g.parked_profiles:Object.keys(obj(g.parked_profiles));
  const served=profiles.filter(name=>servedProfiles.includes(name));
  const parked=profiles.filter(name=>parkedProfiles.includes(name));
  const details:Row["details"]=[["Profile",served.join(", ")||"Keine Soll-Profile gemeldet"],["Pausierte Soll-Profile",parked.join(", ")||"Keine"]];
  if(now-at>2*minute)return {...row("stale","Gateway-Zustandsdatei ist veraltet",details),at};
  const sessions=obj(g.session_store).status;
  const state=g.gateway_state;
  return {...row(state!=="running"?"critical":served.length!==profiles.length||parked.length||sessions!=="ok"?"warning":"healthy",
    state==="running"?"Gateway meldet laufenden Betrieb":"Gateway meldet keinen laufenden Betrieb",details),at};
}
async function hermes(h=host,now=Date.now()):Promise<Reading> {
  const raw=obj(await h.json(gatewayHome+"/gateway_state.json"));
  const reading=gatewayReading(raw,now);
  if(reading.status!=="healthy"&&reading.status!=="warning")return reading;
  try{
    const socket=await fs.lstat(gatewayHome+"/gateway.sock");
    if(!socket.isSocket())return {...reading,status:"critical",text:"Gateway-Socket fehlt oder hat falschen Typ"};
    const processName=await h.command("/bin/ps",["-p",String(raw.pid),"-o","comm="],1000,4096);
    if(!processName.trim())throw new Error("process not observable");
    return {...reading,details:[...reading.details,["Liveness","PID und Socket vorhanden"]]};
  }catch{return {...reading,status:"unknown",text:"Aktiver Gateway-Prozess oder Socket nicht bestätigt"};}
}

export function backupReading(raw:unknown,now:number):Reading {
  const b=obj(raw),at=stamp(b.checkedAt,now),generation=stamp(b.generationAt,now);
  if(generation>at||!["verified","failed","unverified"].includes(String(b.checksum)))throw new Error("invalid backup proof");
  const age=(now-generation)/3600000;
  const details:Row["details"]=[["Exportgeneration",b.minutePrecision===true?iso(generation).slice(0,16).replace("T"," ")+" UTC (minutengenau)":iso(generation)],["Letzte Zielprüfung",iso(at)],
    ["Prüfsummen",b.checksum==="verified"?"SHA-256 bestätigt":b.checksum==="failed"?"Prüfung fehlgeschlagen":"Unbestätigt"]];
  if(b.targetReachable===false)details.push(["Ziel","Unabhängiges Ziel nicht erreichbar"]);
  const status=b.targetReachable===false||b.checksum==="failed"||age>=24?"critical":b.checksum!=="verified"?"unknown":age>=16?"warning":"healthy";
  return {...row(status,age.toFixed(1)+" h seit der Exportgeneration",details),at};
}
export function restoreReading(raw:unknown,now:number):Reading {
  const r=obj(raw);
  const dateOnly=typeof r.checkedAt==="string"&&/^\d{4}-\d\d-\d\d$/.test(r.checkedAt);
  const at=stamp(dateOnly?r.checkedAt+"T00:00:00Z":r.checkedAt,now);
  if(!["database","application"].includes(String(r.scope))||!["passed","failed"].includes(String(r.result)))throw new Error("invalid restore proof");
  const full=r.scope==="application";
  return {...row(r.result==="failed"?"critical":!full?"warning":now-at>92*day?"stale":"healthy",
    r.result==="failed"?"Wiederherstellungsprüfung fehlgeschlagen":full?"Anwendungsrestore dokumentiert":"Datenbank-Teilrestore dokumentiert",
    [["Nachweis",dateOnly?String(r.checkedAt)+" · Uhrzeit nicht dokumentiert":iso(at)],
     ["Umfang",full?"Vollständiger Anwendungsrestore":"Datenbanken und Storage-Archiv · vollständiger Anwendungsrestore offen"]]),at:dateOnly?null:at};
}

export function strataReading(sources:readonly StrataReading[],ports:readonly number[],now:number):Reading {
  const current=ports.map(port=>sources.find(source=>source.port===port));
  const details:Row["details"]=ports.map((port,index)=>{
    const source=current[index];
    const verdict=!source?"Noch nicht beobachtet":now-source.at>10_000?"Messung veraltet":
      source.result==="unreachable"?"Nicht erreichbar":source.result==="invalid"?"Antwort unbestätigt":
      source.result==="unloaded"?"Erreichbar · Modell entladen":"Modell verfügbar"+(source.model?" · "+source.model:"");
    return ["127.0.0.1:"+port,verdict];
  });
  const fresh=current.filter((s):s is StrataReading=>!!s&&now-s.at<=10_000);
  const available=fresh.filter(s=>s.result==="available").length;
  const unreach=fresh.filter(s=>s.result==="unreachable").length;
  const status=!current.some(Boolean)?"unknown":!fresh.length?"stale":unreach===ports.length?"critical":
    available===ports.length?"healthy":fresh.some(s=>s.result==="unloaded"||s.result==="available"||s.result==="unreachable")?"warning":"unknown";
  return {...row(status,available+" von "+ports.length+" Endpunkten mit verfügbarem Modell",details),
    at:Math.max(...sources.map(source=>source.at),0)||null};
}

export function startReceipt(raw:unknown,now:number):Reading {
  const value=obj(raw),at=stamp(value.checkedAt,now);
  if(!["ready","blocked","unknown"].includes(String(value.gate))||typeof value.approved!=="boolean")
    throw new Error("invalid start proof");
  const expired=now-at>2*minute;
  const status=expired?"stale":value.gate==="blocked"?"critical":
    value.gate==="ready"&&value.approved===true?"healthy":value.gate==="ready"?"warning":"unknown";
  const text=status==="stale"?"Startnachweis ist veraltet":value.gate==="blocked"?"Startprüfung meldet eine Blockade":
    status==="healthy"?"Startvoraussetzungen und Betriebsfreigabe dokumentiert":
    status==="warning"?"Startvoraussetzungen gemeldet · Freigabe offen":"Startzustand unbestätigt";
  return {...row(status,text),at};
}

export interface OperationalSources {
  data:()=>Promise<DataReading>;
  docker:()=>Promise<DockerReading>;
  hermes:(now:number)=>Promise<Reading>;
  backup:(now:number)=>Promise<Reading>;
  restore:(now:number)=>Promise<Reading>;
  start?:(now:number)=>Promise<Reading>;
  strata:()=>readonly StrataReading[];
}
export const operationLabels={data:"OSCA-DATA",docker:"Docker Desktop",hermes:"Hermes",strata:"Strata",backup:"Sicherungen",restore:"Wiederherstellung",start:"Startprüfung"} as const;
type Key=keyof typeof operationLabels;
export type OperationsFrame={at:number;rows:Record<Key,Reading>;refreshing?:boolean;simulation?:boolean};
function unknown():Reading{return {...row("unknown","Keine bestätigte Messung"),at:null};}
function ageReading(value:Reading|undefined):Reading {
  return value?.status==="stale"?value:value?{...value,status:"stale",text:"Letzter Stand · "+value.text}:unknown();
}

export class OperationsMonitor {
  private cached:OperationsFrame|null=null;
  private running:Promise<void>|null=null;
  private next=0;
  private inFlight=new Set<Key>();
  constructor(private sources:OperationalSources,private ports:readonly number[],private now=Date.now){}
  frame():OperationsFrame{
    const now=this.now();
    if(!this.running&&now>=this.next){
      this.next=now+minute;
      this.running=this.refresh(now).catch(()=>{}).finally(()=>{this.running=null;});
    }
    const snapshot=this.cached;
    const rows=snapshot?{...snapshot.rows}:Object.fromEntries(Object.keys(operationLabels).map(k=>[k,unknown()])) as Record<Key,Reading>;
    if(snapshot&&now-snapshot.at>2*minute)
      for(const key of ["data","docker","hermes","backup","restore","start"] as const)rows[key]=ageReading(rows[key]);
    rows.strata=strataReading(this.sources.strata(),this.ports,now);
    return {at:now,rows,refreshing:this.running!==null};
  }
  async settle(){await this.running;}
  private async refresh(at:number){
    const read=async <T extends Reading>(key:Key,fn:()=>Promise<T>):Promise<T|Reading>=>{
      let timer:ReturnType<typeof setTimeout>|undefined;
      const previous=this.cached?.rows[key];
      if(this.inFlight.has(key))return ageReading(previous);
      this.inFlight.add(key);
      const measurement=Promise.resolve().then(fn).finally(()=>this.inFlight.delete(key));
      try{
        return await Promise.race([measurement,new Promise<never>((_,reject)=>{
          timer=setTimeout(()=>reject(new Error("timeout")),6000);timer.unref();
        })]);
      }catch{return ageReading(previous);}
      finally{clearTimeout(timer);}
    };
    const [data,docker,hermes,backup,restore,proof]=await Promise.all([
      read("data",async()=>({...await this.sources.data(),at})),
      read("docker",async()=>({...await this.sources.docker(),at})),
      read("hermes",()=>this.sources.hermes(at)),
      read("backup",()=>this.sources.backup(at)),
      read("restore",()=>this.sources.restore(at)),
      this.sources.start?read("start",()=>this.sources.start!(at)):Promise.resolve(unknown()),
    ]);
    const volumeReady="identity" in data?data.identity:null;
    const diskReady="persistence" in docker?docker.persistence:null;
    const blocked=volumeReady===false||diskReady===false;
    const verified=volumeReady===true&&diskReady===true;
    const status=blocked?"critical":!verified&&proof.status==="healthy"?"unknown":proof.status;
    const start={...row(status,blocked?"Startvoraussetzung blockiert":
      !verified&&proof.status==="healthy"?"Startnachweis vorhanden · Live-Voraussetzungen unbestätigt":
      proof.at===null?"Keine produktive Startfreigabe belegt":proof.text,
      [["OSCA-DATA",volumeReady===true?"Identität und Schreibbarkeit bestätigt":volumeReady===false?"Blockiert":"Unbestätigt"],
       ["Docker-Disk",diskReady===true?"Aktive Disk bestätigt":diskReady===false?"Pfadkonflikt":"Unbestätigt"],
       ["Abhängigkeiten","OSCA-DATA → Docker / Hermes; Docker → Supabase. Strata benötigt zusätzlich CORE."],
       ["Freigabe",proof.at===null?"Kein maschinenlesbarer Freigabenachweis":"Beobachteter Nachweis vom "+iso(proof.at)]]),at:proof.at??at};
    this.cached={at,rows:{data,docker,hermes,backup,restore,start,strata:unknown()}};
  }
}

export function localOperations(strata:()=>readonly StrataReading[],ports:readonly number[],
  evidenceDir=path.join(os.homedir(),"Library/Application Support/OSCA-Gate/evidence")):OperationsMonitor {
  const evidence=async (name:string,baseline:unknown)=>{
    try{return await host.json(path.join(evidenceDir,name+".json"));}
    catch(error){if((error as NodeJS.ErrnoException).code==="ENOENT")return baseline;throw error;}
  };
  return new OperationsMonitor({data:dataVolume,docker:desktop,hermes:(now)=>hermes(host,now),strata,
    backup:async(now)=>{
      const proof=await evidence("backup",initialBackup);
      const reading=backupReading(proof,now);
      if(proof===initialBackup)reading.details.push(["Quelle","Historischer NAS-Nachweis · Live-Zielstatus unbekannt"]);
      return reading;
    },
    restore:async(now)=>restoreReading(await evidence("restore",initialRestore),now),
    start:async(now)=>{const proof=await evidence("start",null);return proof===null?unknown():startReceipt(proof,now);}},ports);
}
