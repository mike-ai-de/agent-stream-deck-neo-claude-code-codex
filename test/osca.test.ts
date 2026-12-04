import {describe,it,expect,vi,afterEach} from "vitest";import http from "node:http";import sharp from "sharp";
import {remaining,percent,claudeQuota,codexQuota,quotaStale,emptyQuota,quotaCaption} from "../src/osca/quota.js";
import {parseOllama,parseEngines,parseMemory,parseGpu,parseBackup,hermesFromStatus,parseInferenceLog,parseGoDuration} from "../src/osca/local.js";
import {fetchJson,Poll} from "../src/osca/io.js";import * as io from "../src/osca/io.js";
import {PAGES,PAGE_NAMES,HERMES_HOME,HERMES_ROOT,reading,counts,type Snapshot} from "../src/osca/model.js";
import {OscaDashboard} from "../src/osca/dashboard.js";import {defaults} from "../src/osca/config.js";import {tiles,tile,tileSvg,render,preview,infoSvg} from "../src/osca/view.js";
import {actionFor,Actions,selectSession} from "../src/osca/actions.js";import {inferStatus,parseCodexSignal} from "../src/osca/sessions.js";
const snapshot=():Snapshot=>new OscaDashboard(defaults).snapshot();
afterEach(()=>{vi.restoreAllMocks();vi.useRealTimers();});
describe("remaining quota contract",()=>{
 it.each([[0,100],[50,50],[100,0]])("used %i -> REST %i exactly once",(used,rest)=>{expect(remaining(used,"used")).toBe(rest);expect(remaining(rest,"remaining")).toBe(rest);});
 it.each([undefined,null,NaN,Infinity,"0",false])("missing/malformed %s is unavailable",v=>{expect(percent(v)).toBeNull();expect(remaining(v,"used")).toBeNull();});
 it("Claude uses utilization as used, preserves remaining semantics",()=>{expect(claudeQuota({five_hour:{utilization:0},seven_day:{used_percentage:100}}).windows.map(w=>w.remaining)).toEqual([100,0]);expect(claudeQuota({five_hour:{remaining_percentage:95}}).windows[0].remaining).toBe(95);});
 it("ambiguous old limit.percent is not guessed",()=>{expect(claudeQuota({limits:[{kind:"session",percent:5}]}).windows[0].remaining).toBeNull();});
 it("Codex handles week-only, explicit remaining, bucket selection and no fake 5h",()=>{const q=codexQuota({rateLimits:{primary:{usedPercent:99}},rateLimitsByLimitId:{codex:{primary:{usedPercent:100,windowDurationMins:10080,resetsAt:2e9}},other:{primary:{usedPercent:0,windowDurationMins:300}}}});expect(q.windows[0]).toMatchObject({label:"5h",remaining:null});expect(q.windows[1]).toMatchObject({label:"7d",remaining:0,reset:2e12});expect(codexQuota({rateLimits:{primary:{remainingPercent:95,windowDurationMins:300}}}).windows[0].remaining).toBe(95);});
 it("renders both provider balances on the Elgato keys",()=>{
  const s=snapshot(),reset=Math.floor(Date.now()/1000)+3600;
  s.claudeQuota=claudeQuota({five_hour:{utilization:24,resets_at:reset},seven_day:{utilization:70,resets_at:reset}});
  s.codexQuota=codexQuota({rateLimits:{primary:{usedPercent:51,windowDurationMins:300,resetsAt:reset},secondary:{usedPercent:22,windowDurationMins:10080,resetsAt:reset}}});
  for(const [module,h5,d7] of [["claudeQuota",76,30],["codexQuota",49,78]] as const){
   const key=tileSvg(tile(s,module),s);
   expect(key).toContain("KONTINGENT ÜBRIG");
   expect(key).toContain(`5h REST ${h5} %`);
   expect(key).toContain(`7d REST ${d7} %`);
  }
 });
 it("stale timestamp and failed refresh never become fresh full quota",()=>{const q=codexQuota({rateLimits:{primary:{usedPercent:50,windowDurationMins:300}}},100);expect(quotaStale(q,700000)).toBe(true);expect(quotaStale({...q,error:"fetch failed"},101)).toBe(true);expect(emptyQuota("test").windows.every(w=>w.remaining===null)).toBe(true);});
 it("expired reset is stale, missing reset is allowed",()=>{const q=claudeQuota({five_hour:{utilization:20,resets_at:1}},1000);expect(quotaStale(q,1001)).toBe(true);expect(quotaStale(claudeQuota({five_hour:{utilization:0}},1000),1001)).toBe(false);});
 it("bar width follows REST, including empty/full/missing",()=>{const s=snapshot();for(const [used,width] of [[0,80],[50,40],[100,0]]){s.claudeQuota=claudeQuota({five_hour:{utilization:used},seven_day:{utilization:used}});const svg=tileSvg(tile(s,"claudeQuota"),s);expect(svg).toContain(`width="${width}" height="4" rx="2" fill="#63d7e5"`);expect(svg).toContain(`REST ${100-used} %`);}s.claudeQuota=emptyQuota("test");expect(tileSvg(tile(s,"claudeQuota"),s)).not.toContain('width="80" height="4" rx="2" fill="#63d7e5"');expect(quotaCaption(s.claudeQuota.windows[0])).toBe("REST —");});
});
describe("truthful local collectors",()=>{
 it("empty ps never falls back to installed tags",()=>{expect(parseOllama({models:[]})).toEqual({models:[],activity:"unknown"});});
 it("loaded models keep size and size_vram, without BUSY inference",()=>{expect(parseOllama({models:[{name:"model",size:100,size_vram:60}]})).toEqual({models:[{name:"model",size:100,vram:60}],activity:"unknown"});expect(parseOllama({models:[{name:"m"}]}).models[0].vram).toBeNull();});
 it("invalid ps shape is not a model",()=>{expect(()=>parseOllama([])).toThrow();expect(()=>parseOllama({name:"not-loaded"})).toThrow();});
 it("HTTP unreachability is rejected",async()=>{const s=http.createServer();await new Promise<void>(r=>s.listen(0,"127.0.0.1",r));const port=(s.address() as any).port;await new Promise<void>(r=>s.close(()=>r()));await expect(fetchJson(`http://127.0.0.1:${port}/api/ps`,100)).rejects.toThrow();});
 it("HTTP timeout aborts even a never-ending response",async()=>{const s=http.createServer((_q,r)=>{r.writeHead(200,{"Content-Type":"application/json"});r.write('{"models":');});await new Promise<void>(r=>s.listen(0,"127.0.0.1",r));try{await expect(fetchJson(`http://127.0.0.1:${(s.address() as any).port}`,80)).rejects.toThrow();}finally{s.closeAllConnections();await new Promise<void>(r=>s.close(()=>r()));}});
 it("HTTP output cap is enforced",async()=>{const s=http.createServer((_q,r)=>r.end(JSON.stringify({models:[],padding:"x".repeat(2000)})));await new Promise<void>(r=>s.listen(0,"127.0.0.1",r));try{await expect(fetchJson(`http://127.0.0.1:${(s.address() as any).port}`,1000,128)).rejects.toThrow("TOO LARGE");}finally{s.closeAllConnections();await new Promise<void>(r=>s.close(()=>r()));}});
 it("actual 16KiB pages, pressure signal and swap are separate",()=>{expect(parseMemory("1","vm.swapusage: total = 2048.00M used = 128.50M free = 0M","Mach Virtual Memory Statistics: (page size of 16384 bytes)\nPages free: 100.",128*1024**3)).toMatchObject({pressure:"NORMAL",pageSize:16384,freeBytes:1638400,swapBytes:128.5*1024**2});expect(parseMemory("", "", "").pressure).toBeNull();expect(parseMemory("4","used = 0.00M","page size of 4096 bytes").pressure).toBe("CRITICAL");});
 it("GPU unavailable != zero, but measured zero is valid",()=>{expect(parseGpu("nothing")).toBeNull();expect(parseGpu('"Device Utilization %"=0')).toBe(0);expect(parseGpu('"Device Utilization %"=48')).toBe(48);});
 it.each(["running","stopped","unknown"])("Hermes %s is explicit",state=>{const body={gateway_state:state,hermes_home:HERMES_HOME,pid:22,answering_pid:22,answered_at:Date.now()/1000,active_agents:0};expect(hermesFromStatus(body).state).toBe(state);});
 it("Hermes validates identity and actual answering PID",()=>{expect(()=>hermesFromStatus({hermes_home:"/old",pid:1,answering_pid:1,answered_at:Date.now()/1000})).toThrow();expect(()=>hermesFromStatus({hermes_home:HERMES_HOME,pid:1,answering_pid:2,answered_at:Date.now()/1000})).toThrow();});
 it("backup running, last successful backup and restore remain independent",()=>{expect(parseBackup("Running = 0;",null)).toMatchObject({running:false,lastSuccess:null,restore:"unverified"});expect(parseBackup("Running = 1;","/2026-10-26-054337.backup")).toMatchObject({running:true,lastSuccess:"2026-10-26-054337",restore:"unverified"});expect(parseBackup("denied",null).running).toBeNull();});
 it("last inference comes only from a successful inference route, tokens/s unavailable",()=>{const log='[GIN] 2026/10/26 - 17:28:15 | 200 | 993.3ms | 127.0.0.1 | POST "/v1/chat/completions"';expect(parseInferenceLog(log).value).toEqual({durationMs:993.3,tokensPerSecond:null});expect(parseInferenceLog(log.replace('200','500')).value).toBeNull();expect(parseInferenceLog(log.replace('/v1/chat/completions','/api/tags')).value).toBeNull();});
 it("long inference duration is parsed as composite Go duration, never replaced by an older shorter request",()=>{expect(parseGoDuration("1m45.123s")).toBeCloseTo(105123);expect(parseGoDuration("1h2m3s")).toBe(3723000);expect(parseGoDuration("bad")).toBeNull();});
});
describe("sessions and attention",()=>{
 it("completion is not an approval or input request",()=>{expect(inferStatus("idle")).toBe("idle");const raw=JSON.stringify({type:"event_msg",timestamp:new Date().toISOString(),payload:{type:"task_complete"}});expect(parseCodexSignal(raw,Date.now()).state).toBe("idle");});
 it("a long chat with a start marker outside the tail still has a bounded recent work signal",()=>{const now=Date.now();const event={type:"response_item",timestamp:new Date(now-1000).toISOString(),payload:{type:"reasoning"}};expect(parseCodexSignal(JSON.stringify(event),now,now).state).toBe("working");expect(parseCodexSignal(JSON.stringify(event),now,now+180000).state).not.toBe("working");});
 it("explicit waiting metadata creates attention",()=>{expect(inferStatus("waiting_for_input")).toBe("attention");});
 it("unanswered request is waiting; resolved request disappears",()=>{const a={type:"response_item",timestamp:new Date().toISOString(),payload:{type:"function_call",name:"request_user_input",call_id:"test"}};const b={type:"response_item",payload:{type:"function_call_output",call_id:"test"}};expect(parseCodexSignal(JSON.stringify(a),Date.now()).state).toBe("attention");expect(parseCodexSignal([a,b].map(x=>JSON.stringify(x)).join("\n"),Date.now()).state).not.toBe("attention");});
 it("oldest waiting wins and opening never acknowledges",async()=>{const s=snapshot();const sessions=[{provider:"codex" as const,id:"abcdef01",state:"attention" as const,open:true,at:200,waitingSince:200},{provider:"claude" as const,id:"abcdef02",state:"attention" as const,open:true,at:100,waitingSince:100}];s.claude=reading({sessions:[sessions[1]],waitingComplete:true,openComplete:true,source:"test"},"test");s.codex=reading({sessions:[sessions[0]],waitingComplete:true,openComplete:true,source:"test"},"test");expect(counts(s).oldest?.id).toBe("abcdef02");expect(selectSession(sessions)?.id).toBe("abcdef02");const run=vi.fn().mockResolvedValue("");const actions=new Actions(defaults,run);const before=JSON.stringify(s);await actions.perform({type:"session",provider:"codex"},s);expect(JSON.stringify(s)).toBe(before);expect(run).toHaveBeenCalledWith("/usr/bin/open",["codex://threads/abcdef01"]);});
 it("ALL CLEAR requires every relevant source, not zero counts",()=>{const s=snapshot();expect(tile(s,"needs").lines).toContain("UNAVAILABLE");s.claude=reading({sessions:[],waitingComplete:true,openComplete:true,source:"test"},"test");s.codex=reading({sessions:[],waitingComplete:true,openComplete:true,source:"test"},"test");s.hermes=reading({state:"running",active:0,whatsapp:"connected",pid:1,home:HERMES_HOME,attentionComplete:true},"test");expect(tile(s,"needs").lines).toContain("ALL CLEAR");s.codex.quality="partial";expect(tile(s,"needs").lines).not.toContain("ALL CLEAR");});
 it("Claude Desktop navigation uses the existing host session, not a CLI transfer or approval",async()=>{const s=snapshot();s.claude=reading({sessions:[{provider:"claude",id:"11112222-3333-4444-8555-666666666666",state:"idle",open:true,at:1,desktopId:"local_11111111-2222-4333-8444-555555555555"}],waitingComplete:true,openComplete:true,source:"test"},"test");const run=vi.fn().mockResolvedValue("");await new Actions(defaults,run).perform({type:"session",provider:"claude"},s);expect(run).toHaveBeenCalledWith("/usr/bin/open",["-a","/Applications/Claude.app","claude://code/continue?session=local_11111111-2222-4333-8444-555555555555"]);expect(run).toHaveBeenCalledTimes(1);});
});
describe("three complete pages and actions",()=>{
 it("all 24 positions exactly match the brief",()=>{expect(PAGES).toEqual([["claude","codex","hermes","agents","claudeQuota","codexQuota","ollama","needs"],["cpu","memory","gpu","disks","ollamaMemory","inference","speech","services"],["mail","notion","exchange","backup","hostinger","stop","nextCheck","control"]]);});
 it("parses Strata and Inkling as loaded only while they hold a model",()=>{
  expect(parseEngines({loaded:false,model:"q"},{models:[{name:"inkling-2-mini"}]})).toEqual({strata:null,inkling:"inkling-2-mini"});
  expect(parseEngines({loaded:true,model:"qwen3.8-flash-next-iq3_s"},null)).toEqual({strata:"qwen3.8-flash-next-iq3_s",inkling:null});
  expect(parseEngines({loaded:true},{data:[{id:"x"}]})).toEqual({strata:"strata",inkling:"x"});
  expect(parseEngines(null,{models:[]})).toEqual({strata:null,inkling:null});
 });
 it("LLM key counts Inkling and Strata as loaded models, not only Ollama",()=>{
  const s=snapshot();s.ollama=reading({activity:"unknown",models:[]},"t");
  s.engines=reading({strata:null,inkling:"inkling-2-mini"},"t");
  expect(tile(s,"ollama")).toMatchObject({title:"LLM",lines:["INKLING","1 LOADED","BUSY —"],quality:"ok"});
  s.engines=reading({strata:"q",inkling:"inkling-2-mini"},"t");expect(tile(s,"ollama").lines).toEqual(["STRATA","2 LOADED","BUSY —"]);
  s.ollama=reading({activity:"unknown",models:[{name:"osca-qwen3.8:27b",size:1,vram:1}]},"t");expect(tile(s,"ollama").lines).toEqual(["osca-qwen3.8…","3 LOADED","BUSY —"]);
  s.ollama=reading({activity:"unknown",models:[]},"t");s.engines=reading({strata:null,inkling:null},"t");expect(tile(s,"ollama").lines).toEqual(["NO MODEL","BUSY —"]);
  const down=snapshot();expect(tile(down,"ollama").lines).toEqual(["UNAVAILABLE","BUSY —"]);
  expect(tile(down,"services").lines[0]).toBe("0/3 LIVE");
  down.engines=reading({strata:null,inkling:"inkling-2-mini"},"t");expect(tile(down,"services").lines[0]).toBe("1/3 LIVE");
 });
 // Match the native-render test budget used in render.test.ts on Windows CI.
 it.each([0,1,2])("page %i renders eight RGBA keys and a Neo-sized infobar",async page=>{const s=snapshot();const b=await render(s,page);expect(b).toHaveLength(9);expect(b.slice(0,8).every(x=>x.length===96*96*4)).toBe(true);expect(b[8].length).toBe(248*58*4);expect(tiles(s,page).map(t=>t.module)).toEqual(PAGES[page]);const meta=await sharp(await preview(s,page)).metadata();expect([meta.width,meta.height]).toEqual([464,350]);},30_000);
 it("both touchpoints navigate on every page; key actions depend on visible page",()=>{for(let p=0;p<3;p++){expect(actionFor(p,8)).toEqual({type:"navigate",delta:-1});expect(actionFor(p,9)).toEqual({type:"navigate",delta:1});}expect(actionFor(0,0)).toEqual({type:"session",provider:"claude"});expect(actionFor(1,0)).toMatchObject({type:"open",target:"http://127.0.0.1:9463/#cpu"});expect(actionFor(2,5)).toEqual({type:"stop"});expect(actionFor(2,7)).toMatchObject({type:"open",target:"/Volumes/OSCA-DATA/00-Control"});});
 it("one collector failure leaves the others usable",async()=>{const bad=new Poll(1,async()=>{throw Error("offline")},1,()=>-1);const good=new Poll(1,async()=>42,0,()=>-1);bad.start();good.start();await Promise.all([bad.settle(),good.settle()]);expect(bad.value).toBe(-1);expect(good.value).toBe(42);const s=snapshot();s.cpu=reading(42,"test");expect(tile(s,"cpu").lines).toContain("42 %");expect((await render(s,2))).toHaveLength(9);});
 it("slow probes are marked failed but not duplicated",async()=>{vi.useFakeTimers();let release!:(v:number)=>void;let calls=0;const p=new Poll(1,()=>{calls++;return new Promise<number>(r=>release=r);},0,()=>-1);p.start();await vi.advanceTimersByTimeAsync(15001);expect(p.value).toBe(-1);p.start(true);expect(calls).toBe(1);release(4);await p.settle();expect(p.value).toBe(-1);});
 it("safe stop requires a second press, fresh identity, and only the exact official stopper",async()=>{
  const stopper = `${HERMES_ROOT}/Hermes Backend stoppen.command`;
  const readStopper = vi.spyOn(io,"textFile").mockResolvedValue(
   `#!/bin/bash\n"${HERMES_ROOT}/scripts/hermes-fresh" gateway status\n`
  );
  const run = vi.fn().mockResolvedValue("");
  const live = vi.fn().mockResolvedValue(reading({home:HERMES_HOME,state:"running",active:0},"test"));
  const actions = new Actions(defaults,run,live);
  const state = snapshot();

  await actions.perform({type:"stop"},state);
  expect(live).not.toHaveBeenCalled();
  expect(readStopper).not.toHaveBeenCalled();
  expect(run).not.toHaveBeenCalled();

  await expect(actions.perform({type:"stop"},state)).rejects.toThrow("Unexpected stop wrapper");
  expect(readStopper).toHaveBeenCalledWith(stopper,4096);
  expect(run).not.toHaveBeenCalled();

  readStopper.mockResolvedValue(`#!/bin/bash\n${HERMES_ROOT}/scripts/hermes-fresh gateway stop\n`);
  await actions.perform({type:"stop"},state);
  await actions.perform({type:"stop"},state);
  expect(live).toHaveBeenCalledTimes(2);
  expect(run).toHaveBeenCalledExactlyOnceWith("/bin/bash",[stopper],30000,128*1024);
 });
 it("expired/navigation-cancelled stop confirmation cannot stop anything",async()=>{const run=vi.fn();const a=new Actions(defaults,run);await a.perform({type:"stop"},snapshot());a.resetConfirmation();await a.perform({type:"stop"},snapshot());expect(run).not.toHaveBeenCalled();a.confirmUntil=Date.now()-1;await a.perform({type:"stop"},snapshot());expect(run).not.toHaveBeenCalled();});
 it("unknown or wrong Hermes identity fails closed",async()=>{const run=vi.fn();const a=new Actions(defaults,run,async()=>reading({home:"/old",state:"running",active:0} as any,"test"));await a.perform({type:"stop"},snapshot());await expect(a.perform({type:"stop"},snapshot())).rejects.toThrow();expect(run).not.toHaveBeenCalled();});
});
