import {command,tail} from "./io.js";
import type {ModelInstance} from "./flightdeck/models.js";

type Origin="CRON"|"DIREKT"|"GEMISCHT";
export function hermesOrigin(log:string, now:number):Origin|null {
 const live=new Map<string,Origin>();
 for(const line of log.split("\n")){
  const event=/^(\d{4}-\d\d-\d\d \d\d:\d\d:\d\d),\d+ INFO \[([^\]]+)\] agent\.(turn_context: conversation turn:|conversation_loop: Turn ended:)/.exec(line);
  if(!event) continue;
  const age=now-Date.parse(event[1].replace(" ","T"));
  if(!(age>=0&&age<600000))continue;
  if(event[3].startsWith("conversation_loop")){live.delete(event[2]);continue;}
  const platform=/ platform=(\w+)/.exec(line.split(" msg=")[0])?.[1];
  if(platform==="cron")live.set(event[2],"CRON");
  else if(platform==="desktop"||platform==="cli")live.set(event[2],"DIREKT");
 }
 const types=new Set(live.values());
 return types.size>1?"GEMISCHT":live.values().next().value??null;
}

export interface Activity {
 pi:number; background:boolean; origin:Origin|null;
 clients:{id:string;actor:string;pi:number|null}[];
}
export function activity(processes:string,titles:string,dirs:string,sockets:string,origin:Origin|null):Activity {
 const parents=new Map<number,number>(), actors=new Map<number,string>(), pi=new Set<number>();
 for(const line of processes.trim().split("\n")){
  const [pid,parent,name,...path]=line.trim().split(/\s+/);
  parents.set(+pid,+parent);
  if(/^claude(\.exe)?$/i.test(name)) actors.set(+pid,"Claude");
  else if(/hermes-home\/|\.hermes\//i.test(path.join(" ")))actors.set(+pid,"Hermes");
  else if(/^orca$/i.test(name))actors.set(+pid,"Orca");
  else if(/^codex$/i.test(name))actors.set(+pid,"Codex");
  else if(name==="pi")pi.add(+pid);
 }
 for(const line of titles.split("\n")){
  const m=/^\s*(\d+)\s+pi\s*$/.exec(line);
  if(m&&parents.has(+m[1]))pi.add(+m[1]);
 }
 let pid=0;
 for(const line of dirs.split("\n")){
  if(/^p\d+$/.test(line))pid=+line.slice(1);
  if(pi.has(pid)&&/^n\/(?:private\/)?tmp\/claude-\d+\/s\/[^/]+\/scratchpad\//.test(line))actors.set(pid,"Claude");
 }
 function owner(p:number){
  for(let n=0;n<24&&p>1;n++){
   if(actors.has(p))return actors.get(p);
   p=parents.get(p)??0;
  }
 }
 const clients:Activity["clients"]=[];
 for(const line of sockets.split("\n")){
  if(/^p\d+$/.test(line))pid=+line.slice(1);
  const match=/^n127\.0\.0\.1:\d+->127\.0\.0\.1:(11435|18080|18081|11434)$/.exec(line);
  if(!match)continue;
  const port=match[1],parent=owner(pid);
  const actor=pi.has(pid)?(parent?parent+" → Pi":"Pi"):parent;
  if(actor)clients.push({id:port==="11435"?"inkling":port==="11434"?"ollama":"strata-"+port,actor,pi:pi.has(pid)?pid:null});
 }
 return {pi:pi.size,background:[...pi].some(p=>owner(p)==="Claude"),origin,clients};
}

// Only aggregate labels leave the sampler. A connection alone never implies generation.
export function summarize(a:Activity,rows:ModelInstance[]){
 const active=new Set<number>(),labels:Record<string,string>={};
 for(const row of rows){
  if(row.state!=="writing"&&row.state!=="reading")continue;
  if(row.engine==="ollama"&&rows.filter(r=>r.engine==="ollama"&&r.state!=="unloaded").length!==1)continue;
  const clients=a.clients.filter(c=>c.id===(row.engine==="ollama"?"ollama":row.id));
  const names=new Set(clients.map(c=>c.actor));
  if(names.size!==1)continue;
  const name=clients[0].actor;
  labels[row.id]=name==="Hermes"&&a.origin?name+" · "+a.origin:name;
  const pids=new Set(clients.map(c=>c.pi));
  if(pids.size===1&&clients[0].pi!==null)active.add(clients[0].pi);
 }
 return {open:a.pi,working:active.size,background:a.background,labels};
}

export async function sampleActivity(){
 const processes=await command("/bin/ps",["-A","-o","pid=,ppid=,ucomm=,comm="]);
 const nodes=[...processes.matchAll(/^\s*(\d+)\s+\d+\s+node\s+/gm)].map(m=>m[1]);
 const titles=nodes.length?await command("/bin/ps",["-p",nodes.join(","),"-o","pid=,args="]):"";
 const ids=[...titles.matchAll(/^[ \t]*(\d+)[ \t]+pi[ \t]*$/gm)].map(m=>m[1]);
 const [dirs,sockets,log]=await Promise.all([
  ids.length?command("/usr/sbin/lsof",["-wanP","-p",ids.join(","),"-d","cwd","-Fn"],1500).catch(()=>""):"",
  command("/usr/sbin/lsof",["-wnP","-iTCP:11435,18080,18081,11434","-sTCP:ESTABLISHED","-Fpn"],1500).catch(()=>""),
  tail("/Volumes/OSCA-DATA/Projects/OSCA/Hermes/runtime/hermes-home/logs/agent.log",131072).catch(()=>"")
 ]);
 return activity(processes,titles,dirs,sockets,hermesOrigin(log,Date.now()));
}
