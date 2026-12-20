import { describe,it,expect } from "vitest";
import http from "node:http";
import { parseSensorLine,parseLlamaLog,parseOrcaTerminals,parseLedger,cockpitFrame,strataLoadedModel,inklingFlow,type SlotSample,CockpitHub,type SensorFrame } from "../src/osca/cockpit.js";
import { createMobileServer } from "../src/osca/mobile.js";
import { FlightRecorder } from "../src/osca/recorder.js";
import { OscaDashboard } from "../src/osca/dashboard.js";
import { defaults } from "../src/osca/config.js";
import { reading } from "../src/osca/model.js";

const now=1_800_000_000_000;
const sensors=(extra:Partial<SensorFrame>={}):SensorFrame=>({t:now,cpu:12,cores:[10,20],gpu:99,temp:{max:70,avg:60,hottest:72,sensors:67},thermal:"fair",swap:0,pressure:1,...extra});
const status=()=>{const s:any=new OscaDashboard(defaults).snapshot();
 s.claude=reading({sessions:[{provider:"claude",id:"secret-session",state:"working",open:true,at:now},{provider:"claude",id:"x",state:"idle",open:true,at:now}],waitingComplete:true,openComplete:true,source:"t"},"t");
 s.codex={...reading({sessions:[{provider:"codex",id:"y",state:"idle",open:false,at:now}],waitingComplete:false,openComplete:false,source:"t"},"t"),quality:"partial"};
 s.hermes=reading({state:"running",active:0,whatsapp:"connected",pid:4711,home:"/secret/home",attentionComplete:false},"t");
 s.ollama=reading({activity:"unknown",models:[{name:"osca-qwen3.8:27b",size:1,vram:1}]},"t");
 s.claudeQuota={windows:[{label:"5h",remaining:94,reset:now+3600000},{label:"7d",remaining:8,reset:now+86400000}],measuredAt:now,error:null,source:"t"};
 s.codexQuota={windows:[{label:"7d",remaining:64,reset:now+86400000}],measuredAt:now,error:null,source:"t"};
 return {snapshot:s};};

describe("Inkling slot rates",()=>{
 const run=(points:[number,number,number][],task=7)=>{let samples:SlotSample[]=[];let out={tps:null as number|null,prefillTps:null as number|null};
  for(const [at,read,written] of points){const f=inklingFlow(samples,{task,read,written,at:at*1000});samples=f.samples;out={tps:f.tps,prefillTps:f.prefillTps};}return out;};
 it("averages the block-wise prompt counter over a window instead of reading 0 between blocks",()=>{
  // 2048-token blocks arrive every 10 s: per-second deltas would be 0 almost every poll
  const pts:[number,number,number][]=[];for(let t=0;t<=30;t++)pts.push([t,2048*Math.floor(t/10),0]);
  expect(run(pts.slice(0,3)).prefillTps).toBeNull(); // not enough history yet: unknown, not a misleading 0
  expect(run(pts.slice(0,6)).prefillTps).toBeCloseTo(0,5); // first 5 s: no block yet
  const full=run(pts);expect(full.prefillTps).toBeGreaterThan(130);expect(full.prefillTps).toBeLessThan(300); // true mean 205/s; a 15 s window sees one or two blocks
  expect(run(pts.slice(0,24)).prefillTps).toBeGreaterThan(100);
 });
 it("keeps decode speed per poll, and a new task or a stalled counter resets cleanly",()=>{
  expect(run([[0,100,0],[1,100,5],[2,100,40]]).tps).toBe(35);
  expect(run([[0,100,0],[1,100,5]]).prefillTps).toBeNull(); // writing: no prefill rate
  const first=inklingFlow([],{task:1,read:2048,written:0,at:0});
  const next=inklingFlow(first.samples,{task:2,read:10,written:0,at:6000});
  expect(next.samples).toHaveLength(1);expect(next.prefillTps).toBeNull();
  const old=inklingFlow([{task:3,read:0,written:0,at:0}],{task:3,read:4096,written:0,at:60000});
  expect(old.samples).toHaveLength(1); // samples older than the window are dropped
  expect(run([[0,4096,0],[6,4096,0]]).prefillTps).toBe(0); // genuinely stalled for 6 s
 });
});

describe("loaded models in the LLM row",()=>{
 const noOllama=()=>{const s=status();s.snapshot.ollama=reading({activity:"unknown",models:[]},"t");return s;};
 const idle={phase:"idle" as const,tps:null,lastTps:null,prefillTps:null,progress:null};
 it("counts Inkling as loaded when Ollama holds no model",()=>{
  const f=cockpitFrame({sensors:sensors(),llm:idle,orca:null,status:noOllama(),inkling:idle,inklingModel:"inkling-2-mini",now});
  expect(f.llm).toMatchObject({loaded:true,model:"inkling-2-mini",lamp:"idle",engines:[{kind:"inkling",model:"inkling-2-mini"}]});
 });
 it("falls back to a generic label while the model name is not yet known, and is empty without any engine",()=>{
  expect(cockpitFrame({sensors:sensors(),llm:idle,orca:null,status:noOllama(),inkling:idle,now}).llm).toMatchObject({loaded:true,model:"inkling"});
  expect(cockpitFrame({sensors:sensors(),llm:idle,orca:null,status:noOllama(),inkling:null,now}).llm).toMatchObject({loaded:false,model:null,lamp:"off",engines:[]});
 });
 it("lists Ollama first, then Strata, then Inkling, and lights the lamp for any generating engine",()=>{
  const f=cockpitFrame({sensors:sensors(),llm:idle,orca:null,status:status(),strata:idle,strataModel:"qwen3.8-flash-next-iq3_s",
   inkling:{...idle,phase:"writing",tps:35},inklingModel:"inkling-2-mini",now});
  expect(f.llm.engines.map(e=>e.kind)).toEqual(["ollama","strata","inkling"]);
  expect(f.llm).toMatchObject({loaded:true,model:"osca-qwen3.8:27b",lamp:"active"});
 });
 it("reads Strata as loaded only while its metrics state is not unloaded",()=>{
  expect(strataLoadedModel({live:{state:"unloaded"},engine:{model:"m"}})).toBeNull();
  expect(strataLoadedModel({live:{state:"idle"},engine:{model:"qwen3.8-flash-next-iq3_s"}})).toBe("qwen3.8-flash-next-iq3_s");
  expect(strataLoadedModel({live:{state:"generating"}})).toBe("strata");
  expect(strataLoadedModel({live:{state:"weird"}})).toBeNull();
  expect(strataLoadedModel(null)).toBeNull();
 });
 it("keeps the lamp unknown without Neo status and without any engine",()=>{
  expect(cockpitFrame({sensors:sensors(),llm:null,orca:null,status:null,now}).llm.lamp).toBe("unknown");
  expect(cockpitFrame({sensors:sensors(),llm:null,orca:null,status:null,inkling:idle,inklingModel:"inkling-2-mini",now}).llm.lamp).toBe("idle");
 });
});

describe("cockpit sensors",()=>{
 it("parses sampler lines and drops invalid values",()=>{
  const f=parseSensorLine('{"t":1,"cpu":4.2,"cores":[1,250],"gpu":101,"temp":{"max":-9201,"avg":40,"hottest":50,"sensors":3},"thermal":"nominal","swap":0,"pressure":1}');
  expect(f).toMatchObject({t:1,cpu:4.2,cores:[1,0],thermal:"nominal",swap:0,pressure:1});
  expect(f?.gpu).toBeUndefined();expect(f?.temp).toBeUndefined();
  expect(parseSensorLine("not json")).toBeNull();expect(parseSensorLine('{"cpu":1}')).toBeNull();
 });
});

describe("cockpit LLM log",()=>{
 const log=["slot print_timing: id  0 | task 7 | prompt processing, n_tokens =   4431, progress = 0.81, t =   5.21 s / 850.47 tokens per second",
  "slot print_timing: id  0 | task 7 | n_gen =   5853, tg =  16.79 t/s, tg_3s =  16.64 t/s"].join("\n");
 it("detects writing with the current token rate",()=>{expect(parseLlamaLog(log,now,now)).toEqual({phase:"writing",tps:16.64,lastTps:16.79,prefillTps:850.47,progress:null});});
 it("switches to reading as soon as a new prompt starts",()=>{
  const l="slot   operator(): id  0 | task 3336 | new prompt, n_ctx_slot = 131072, n_keep = 4, task.n_tokens = 65967";
  expect(parseLlamaLog("slot      release: id  0 | task 3274 | stop processing: n_tokens = 63488, truncated = 0\n"+l,now,now)).toMatchObject({phase:"reading",progress:0,prefillTps:null});
  expect(parseLlamaLog(l+"\nsrv          stop: cancel task, id_task = 3336\nslot      release: id  0 | task 3336 | stop processing: n_tokens = 2048, truncated = 0",now,now).phase).toBe("idle");
 });
 it("detects reading the prompt",()=>{expect(parseLlamaLog(log.split("\n")[0],now,now)).toMatchObject({phase:"reading",progress:0.81,tps:null});});
 it("uses the momentary input rate between two progress lines of the same task",()=>{
  const p=(task:number,n:number,t:number,avg:number)=>`slot print_timing: id  0 | task ${task} | prompt processing, n_tokens =  ${n}, progress = 0.50, t =  ${t} s / ${avg} tokens per second`;
  expect(parseLlamaLog([p(9,50176,85.26,588.5),p(9,51200,87.61,584.39)].join("\n"),now,now).prefillTps).toBe(435.7);
  expect(parseLlamaLog(p(9,51200,87.61,584.39),now,now).prefillTps).toBe(584.39); // single line: fallback average
  expect(parseLlamaLog([p(8,1000,1,1000),p(9,2048,1,2048)].join("\n"),now,now).prefillTps).toBe(2048); // new task: no cross-task delta
  const cache="slot   operator(): id  0 | task 9 | cached n_tokens = 3072, memory_seq_rm [3072, end)";
  expect(parseLlamaLog([cache,p(9,4096,3.85,1062.56)].join("\n"),now,now).prefillTps).toBe(266); // first line without reused cache
  const fin=`slot print_timing: id  0 | task 9 | prompt processing, n_tokens =  31755, progress = 1.00, t =  60.12 s / 528.1 tokens per second`;
  expect(parseLlamaLog([p(9,30735,60,512.2),fin].join("\n"),now,now).prefillTps).toBe(512.2); // final jump ignored
 });
 it("falls back to idle when the log went quiet or the slot was released",()=>{
  expect(parseLlamaLog(log,now-60000,now).phase).toBe("idle");
  const done=parseLlamaLog(log+"\nslot      release: id  0 | task 7 | stop processing: n_tokens = 93, truncated = 0",now,now);
  expect(done).toMatchObject({phase:"idle",tps:null,lastTps:16.79});
 });
});

describe("cockpit Orca",()=>{
 it("counts recently active terminals and Pi sessions",()=>{
  const body={ok:true,result:{terminals:[{title:"Pi - LaserCraft",connected:true,lastOutputAt:now-2000},{title:"π - HomePage",connected:true,lastOutputAt:null},{title:"Build",connected:true,lastOutputAt:now-60000}]}};
  expect(parseOrcaTerminals(body,now)).toEqual({running:true,terminals:3,active:1,pi:2,piActive:1});
  expect(()=>parseOrcaTerminals({ok:false},now)).toThrow();
 });
});

describe("cockpit frame",()=>{
 it("maps lamps, quotas and alerts without leaking identifiers",()=>{
  const f=cockpitFrame({sensors:sensors(),llm:{phase:"writing",tps:16,lastTps:16,prefillTps:800,progress:null},orca:{running:true,terminals:2,active:1,pi:1,piActive:1},status:status(),now});
  expect(f.agents.claude).toEqual({lamp:"active",open:2,working:1});
  expect(f.agents.codex).toMatchObject({lamp:"idle",partial:true});
  expect(f.agents.hermes).toEqual({lamp:"idle",whatsapp:"connected"});
  expect(f.agents.orca.lamp).toBe("active");
  expect(f.llm).toMatchObject({lamp:"active",loaded:true,model:"osca-qwen3.8:27b"});
  expect(f.temp.level).toBe("ok"); // "fair" under sustained load is not a warning on its own
  expect(f.alerts).toEqual([{level:"warning",text:"CLAUDE 7D QUOTA 8% LEFT"}]);
  const raw=JSON.stringify(f);for(const leak of ["secret-session","/secret/home","4711"])expect(raw).not.toContain(leak);
 });
 it("passes the two provider windows through as remaining, including a missing Codex 5H or a zero balance",()=>{
  const inputs={sensors:sensors(),llm:null,orca:null,status:status(),now};
  expect(cockpitFrame(inputs).quota.codex.h5).toEqual({remaining:null,reset:null});
  inputs.status.snapshot.codexQuota.windows.unshift({label:"5h",remaining:0,reset:now+3600000});
  const f=cockpitFrame(inputs);
  expect(f.quota.claude).toEqual({h5:{remaining:94,reset:now+3600000},d7:{remaining:8,reset:now+86400000}});
  expect(f.quota.codex).toEqual({h5:{remaining:0,reset:now+3600000},d7:{remaining:64,reset:now+86400000}});
  expect(f.alerts).toContainEqual({level:"warning",text:"CODEX 5H QUOTA 0% LEFT"});
 });
 it("warns on heat and swap and reports lost sources",()=>{
  const hot=cockpitFrame({sensors:sensors({thermal:"serious",temp:{max:97,avg:90,hottest:99,sensors:1},swap:9*1024**3,pressure:4}),llm:null,orca:null,status:null,now});
  expect(hot.temp.level).toBe("warning");expect(hot.memory).toMatchObject({level:"warning",pressure:"CRITICAL"});
  expect(hot.agents.orca.lamp).toBe("off");expect(hot.agents.claude.lamp).toBe("unknown");
  expect(hot.alerts.map(a=>a.text)).toEqual(expect.arrayContaining(["NEO STATUS UNAVAILABLE"]));
  expect(hot.alerts[0].level).toBe("warning");
  const stale=cockpitFrame({sensors:sensors({t:now-10000}),llm:null,orca:null,status:null,now});
  expect(stale.sources.sensors).toBe(false);expect(stale.live.cpu).toBeNull();
 });
});

describe("cockpit routes",()=>{
 it("serves page, snapshot and live stream",async()=>{
  const hub=new CockpitHub({sensorsBin:"/nonexistent",upstream:"http://127.0.0.1:1"});
  const options={port:0,upstream:"http://127.0.0.1:1",cockpit:hub};const server=createMobileServer(options,async()=>status());
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{
   const port=(server.address() as {port:number}).port,url=`http://127.0.0.1:${port}`;options.port=port;
   const page=await fetch(url+"/cockpit");expect(page.status).toBe(200);
   expect(page.headers.get("content-security-policy")).toContain("script-src 'nonce-");
   const html=await page.text();expect(html).toContain("OPERATING SYSTEM · CORE · AGENT");expect(html).toContain("CODEX 5H");expect(html).toContain("KONTINGENT ÜBRIG");expect(html).not.toMatch(/<body[\s\S]*style="/);
   const neo=await (await fetch(url+"/")).text();expect(neo).toContain('href="/cockpit"');
   const snap=await (await fetch(url+"/api/cockpit")).json();expect(snap.ok).toBe(true);
   const ctrl=new AbortController();const stream=await fetch(url+"/api/cockpit/stream",{signal:ctrl.signal});
   expect(stream.headers.get("content-type")).toContain("text/event-stream");
   const first=await stream.body!.getReader().read();expect(new TextDecoder().decode(first.value)).toMatch(/^data: \{"ok":true/);
   ctrl.abort();
   const foreign=await new Promise<number>((resolve,reject)=>http.get({host:"127.0.0.1",port,path:"/api/cockpit",headers:{host:"evil.example"}},r=>{r.resume();resolve(r.statusCode||0);}).on("error",reject));
   expect(foreign).toBe(403);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));hub.stop();}
 });
});

describe("token ledger integration",()=>{
 const body={ok:true,init:"2026-10-25",at:now,ranges:{h1:{requests:1,inNew:10,inTotal:100,out:5},h24:{requests:2,inNew:20,inTotal:200,out:10},month:{requests:3,inNew:30,inTotal:300,out:15},year:{requests:4,inNew:40,inTotal:400,out:20},total:{requests:5,inNew:50,inTotal:500,out:25,from:1}},perDay:{inNew:2,out:1},archive:{files:6}};
 it("passes on only the token numbers",()=>{
  const t=parseLedger(body,now);expect(t.ranges.total).toEqual({requests:5,inNew:50,inTotal:500,out:25});expect(t.init).toBe("2026-10-25");expect(JSON.stringify(t)).not.toContain("archive");
  expect(()=>parseLedger({ok:false})).toThrow();
  const f=cockpitFrame({sensors:sensors(),llm:null,orca:null,status:status(),tokens:t,now});expect(f.sources.ledger).toBe(true);expect(f.tokens?.ranges.h24.out).toBe(10);
  expect(cockpitFrame({sensors:sensors(),llm:null,orca:null,status:status(),now}).tokens).toBeNull();
 });
 it("records the input rate while the prompt is read",()=>{
  const r=new FlightRecorder(":memory:");
  r.record(cockpitFrame({sensors:sensors(),llm:{phase:"reading",tps:null,lastTps:16,prefillTps:640,progress:0.4},orca:null,status:status(),now}),now);
  expect(r.series("1h",240,now+1000).points[0].slice(3)).toEqual([0,70,640]);
  r.record(cockpitFrame({sensors:sensors(),llm:{phase:"writing",tps:18.4,lastTps:18,prefillTps:640,progress:null},orca:null,status:status(),now:now+2000}),now+2000);
  expect(r.series("1h",240,now+3000).peak).toEqual({out:18.4,in:640});r.close();
 });
});

describe("flight recorder",()=>{
 it("records new model instances and sums simultaneous input and output without legacy double counting",()=>{
  const recorder=new FlightRecorder(":memory:");
  try{
   const base=cockpitFrame({sensors:null,llm:null,orca:null,status:null,now});
   const model={engine:"strata" as const,model:"unbekanntes-neues-modell",active:1,context:null,contextBasis:null};
   const writer={...model,id:"strata-new",state:"writing" as const,inputRate:null,outputRate:92.5};
   const reader={...model,id:"strata-reader",state:"reading" as const,inputRate:210,outputRate:null};
   const legacy={phase:"writing" as const,tps:300,lastTps:null,prefillTps:null,progress:null};
   recorder.record({...base,modelInstances:[writer]},now);
   recorder.record({...base,strata:legacy,modelInstances:[
    writer,{...writer,id:"strata-other",outputRate:30},reader,
    {...reader,id:"inkling",engine:"inkling",inputRate:75},
    {...writer,id:"strata-idle",state:"idle",active:0,outputRate:500},
   ]},now+1000);
   recorder.record({...base,modelInstances:[{...writer,outputRate:null},{...reader,state:"unknown"}]},now+2000);
   recorder.record({...base,modelInstances:[{...writer,state:"unknown",outputRate:null}]},now+3000);
   recorder.record({...base,modelInstances:[{...writer,state:"idle",active:0,outputRate:null}]},now+4000);
   const series=recorder.series("1m",240,now+5000);
   expect(series.points.map(point=>[point[3],point[5]])).toEqual([[92.5,0],[122.5,285],[null,0],[null,null],[0,0]]);
   expect(series.peak).toEqual({out:122.5,in:285});
  }finally{recorder.close();}
 });

 it("restores one-minute Strata graphs and keeps the latest measured rates past the window",()=>{
  const recorder=new FlightRecorder(":memory:");
  const now=Date.now();
  const base=cockpitFrame({sensors:sensors(),llm:null,orca:null,status:null});
  const strata={phase:"reading" as const,tps:null,lastTps:null,prefillTps:1714,progress:null};
  recorder.record({...base,strata},now-70000);
  recorder.record({...base,strata:{...strata,phase:"writing",tps:133.3}},now-1000);
  recorder.record({...base,strata:{...strata,phase:"idle"}},now);
  const live=recorder.series("1m",240,now+100);
  expect(live.step).toBe(1000);
  expect(live.points.map(point=>point[3])).toEqual([133.3,0]);
  expect(live.peak).toEqual({out:133.3,in:0});
  expect(live.last).toEqual({out:133.3,in:1714});
  expect(recorder.series("1h",240,now+100).peak).toEqual({out:133.3,in:1714});
  expect(recorder.series("1m",240,now+3601000).last).toEqual({out:null,in:null});
  recorder.close();
 });

 it("stores one row per second, buckets ranges and prunes old data",()=>{
  const r=new FlightRecorder(":memory:",1);
  const f=cockpitFrame({sensors:sensors(),llm:{phase:"writing",tps:16,lastTps:16,prefillTps:null,progress:null},orca:null,status:status(),now});
  r.record(f,now);r.record(f,now+400);r.record({...f,live:{...f.live,cpu:30}},now+1000);
  expect(r.count()).toBe(2);
  const s=r.series("1h",240,now+2000);expect(s.step).toBe(15000);expect(s.points).toHaveLength(1);
  expect(s.points[0].slice(1)).toEqual([21,99,16,70,0]);
  r.record(f,now-3*86400e3);expect(r.count()).toBe(3);expect(r.prune(now)).toBe(1);expect(r.count()).toBe(2);
  expect(()=>r.series("1y")).toThrow();
  r.close();
 });
 it("serves history ranges and the web app manifest",async()=>{
  const recorder=new FlightRecorder(":memory:");const hub=new CockpitHub({sensorsBin:"/nonexistent",upstream:"http://127.0.0.1:1",recorder});
  recorder.record(cockpitFrame({sensors:sensors({t:Date.now()}),llm:null,orca:null,status:null}));
  const options={port:0,upstream:"http://127.0.0.1:1",cockpit:hub};const server=createMobileServer(options,async()=>status());
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{
   const port=(server.address() as {port:number}).port,url=`http://127.0.0.1:${port}`;options.port=port;
   const live=await (await fetch(url+"/api/cockpit/history?range=1m")).json();expect(live).toMatchObject({ok:true,step:1000,last:{in:null,out:null}});expect(live.points).toHaveLength(1);
   const h=await (await fetch(url+"/api/cockpit/history?range=24h")).json();expect(h.ok).toBe(true);expect(h.points).toHaveLength(1);
   expect((await fetch(url+"/api/cockpit/history?range=forever")).status).toBe(400);
   const m=await (await fetch(url+"/manifest.webmanifest")).json();expect(m).toMatchObject({short_name:"OSCA",display:"standalone",start_url:"/cockpit"});
   expect((await fetch(url+"/cockpit")).headers.get("content-security-policy")).toContain("manifest-src 'self'");
   const js=await (await fetch(url+"/widget.js")).text();expect(js).toContain(`const BASE = "http://127.0.0.1:${port}";`);expect(js).toContain("accessoryRectangular");expect(js).toContain("TOKENS IN");
   expect(await (await fetch(url+"/widget")).text()).toContain("SKRIPT KOPIEREN");
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));hub.stop();recorder.close();}
 });
});
