// Antigravity quota adapter tests (AGY flight deck integration).
// The reference values below are TESTDATA only: Mike's reading of the Antigravity View-Usage panel
// (Google AI Pro) from 18.12.2026 19:25 — Gemini Models week 80% / 5h 22%, Claude and GPT models
// week 50% / 5h 0%. They exercise the parser; they are never used as live defaults. The live CLI on
// this machine is not signed in, so every "real" readout path is tested against fake CLI scripts.
import {describe,it,expect,beforeAll,afterAll} from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import {AGY_SOURCE_CLAUDE_GPT,AGY_SOURCE_GEMINI,parseAgyUsageJson,parseAgyUsageText,readAgyQuota} from "../src/osca/agy.js";
import {quotaStale} from "../src/osca/quota.js";
import {OscaDashboard} from "../src/osca/dashboard.js";
import {defaults} from "../src/osca/config.js";
import {cockpitFrame,type CockpitFrame} from "../src/osca/cockpit.js";
import {cockpitHtml} from "../src/osca/cockpit-page.js";
import {widgetScript} from "../src/osca/widget.js";
import {createMobileServer} from "../src/osca/mobile.js";
import {CockpitHub} from "../src/osca/cockpit.js";
import type {Snapshot} from "../src/osca/model.js";

const REF_TEXT=[
 "Gemini Models\tWeekly Limit Remaining\t80%\t2026-12-25T04:00:00Z",
 "Gemini Models\tFive Hour Limit Remaining\t22%\t2026-12-18T23:00:00Z",
 "Claude and GPT models\tWeekly Limit Remaining\t50%\t2026-12-22T12:00:00Z",
 "Claude and GPT models\tFive Hour Limit Remaining\t0%\t2026-12-18T20:00:00Z"
].join("\n");
const T=1_800_000_000_000;
const win=(q:{windows:{label:string;remaining:number|null;reset:number|null}[]},label:string)=>q.windows.find(w=>w.label===label);

let dir:string;
beforeAll(()=>{dir=fs.mkdtempSync(path.join(os.tmpdir(),"osca-agy-test-"));});
afterAll(()=>{fs.rmSync(dir,{recursive:true,force:true});});

const fake=(name:string,script:string):string=>{const file=path.join(dir,name);fs.writeFileSync(file,script,{mode:0o755});return file;};
const heredoc=(body:string):string=>`#!/bin/sh\ncat <<'AGYEOF'\n${body}\nAGYEOF\n`;
const snapshot=():Snapshot=>new OscaDashboard(defaults).snapshot();
const withAgy=(gemini:number|null,claudeGpt:number|null,at=T):Snapshot=>{
 const s=snapshot();
 const quota=(value:number|null)=>({windows:[{label:"5h",remaining:value,reset:value===null?null:at+3600000},{label:"7d",remaining:value,reset:value===null?null:at+86400000}],measuredAt:value===null?0:at,error:value===null?"UNAVAILABLE":null,source:"test"});
 s.agyGeminiQuota=quota(gemini);s.agyClaudeGptQuota=quota(claudeGpt);
 return s;
};
const frameOf=(s:Snapshot|null,now=T):CockpitFrame=>cockpitFrame({sensors:null,llm:null,orca:null,status:s===null?null:{snapshot:s},now});
const agyPoll=(d:OscaDashboard)=>(d as unknown as {aq:{start:(force?:boolean)=>void;settle:()=>Promise<void>}}).aq;

describe("Antigravity text readout (documented CLI format)",()=>{
 it("parses the reference values with the two groups strictly separated",()=>{
  const pair=parseAgyUsageText(REF_TEXT,T)!;
  expect(pair).not.toBeNull();
  expect(pair.gemini.source).toBe(AGY_SOURCE_GEMINI);
  expect(pair.claudeGpt.source).toBe(AGY_SOURCE_CLAUDE_GPT);
  expect(pair.gemini.windows.map(w=>[w.label,w.remaining])).toEqual([["5h",22],["7d",80]]);
  expect(pair.claudeGpt.windows.map(w=>[w.label,w.remaining])).toEqual([["5h",0],["7d",50]]);
  expect(pair.gemini.measuredAt).toBe(T);expect(pair.claudeGpt.measuredAt).toBe(T);
  expect(pair.gemini.error).toBeNull();expect(pair.claudeGpt.error).toBeNull();
 });
 it("keeps reset times per window and group distinct and epoch-correct",()=>{
  const pair=parseAgyUsageText(REF_TEXT,T)!;
  const resets=[win(pair.gemini,"5h")!.reset,win(pair.gemini,"7d")!.reset,win(pair.claudeGpt,"5h")!.reset,win(pair.claudeGpt,"7d")!.reset];
  expect(resets).toEqual([Date.parse("2026-12-18T23:00:00Z"),Date.parse("2026-12-25T04:00:00Z"),Date.parse("2026-12-18T20:00:00Z"),Date.parse("2026-12-22T12:00:00Z")]);
  expect(new Set(resets).size).toBe(4);
 });
 it("accepts a missing reset column without inventing one",()=>{
  const pair=parseAgyUsageText("Gemini Models\tFive Hour Limit Remaining\t100%\nClaude and GPT models\tWeekly Limit Remaining\t97%\t2026-12-22T12:00:00Z",T)!;
  expect(win(pair.gemini,"5h")).toMatchObject({remaining:100,reset:null});
  expect(win(pair.claudeGpt,"7d")).toMatchObject({remaining:97});
  expect(quotaStale(pair.gemini,T+1000)).toBe(false);
 });
 it("accepts runs separated by two or more spaces as a fallback",()=>{
  const pair=parseAgyUsageText("Gemini Models  Weekly Limit Remaining  80%  2026-12-25T04:00:00Z",T)!;
  expect(win(pair.gemini,"7d")).toMatchObject({remaining:80,reset:Date.parse("2026-12-25T04:00:00Z")});
 });
 it("clamps out-of-range percentages and never guesses a count",()=>{
  const pair=parseAgyUsageText("Gemini Models\tFive Hour Limit Remaining\t120%\nClaude and GPT models\tFive Hour Limit Remaining\t3 of 5",T)!;
  expect(win(pair.gemini,"5h")!.remaining).toBe(100);
  expect(win(pair.claudeGpt,"5h")!.remaining).toBeNull();
 });
 it("skips unknown groups instead of merging them into a known one",()=>{
  expect(parseAgyUsageText("Foo Models\tWeekly Limit Remaining\t80%\t2026-12-25T04:00:00Z",T)).toBeNull();
  const pair=parseAgyUsageText("Foo Models\tWeekly Limit Remaining\t80%\t2026-12-25T04:00:00Z\nGemini Models\tWeekly Limit Remaining\t80%\t2026-12-25T04:00:00Z",T)!;
  expect(win(pair.gemini,"7d")!.remaining).toBe(80);
  expect(pair.claudeGpt.measuredAt).toBe(0);
 });
 it("missing and malformed output stays unreadable, never a value",()=>{
  for(const text of ["","Error: Please sign in to view account usage.","not a quota report at all","\n\n"]){
   expect(parseAgyUsageText(text,T)).toBeNull();
  }
 });
});

describe("Antigravity JSON readout (tolerant, no schema guessing)",()=>{
 it("reads a text report inside a JSON envelope",()=>{
  const pair=parseAgyUsageJson({response:REF_TEXT},T)!;
  expect(pair.gemini.windows.map(w=>w.remaining)).toEqual([22,80]);
  expect(pair.claudeGpt.windows.map(w=>w.remaining)).toEqual([0,50]);
 });
 it("reads row objects with field-name variants and leaves missing windows null",()=>{
  const pair=parseAgyUsageJson([
   {group:"Gemini Models",window:"Five Hour Limit Remaining",remaining:22,reset:"2026-12-18T23:00:00Z"},
   {model_group:"Claude and GPT models",limit:"Weekly Limit Remaining",remainingPercent:50}
  ],T)!;
  expect(win(pair.gemini,"5h")).toMatchObject({remaining:22,reset:Date.parse("2026-12-18T23:00:00Z")});
  expect(win(pair.gemini,"7d")).toMatchObject({remaining:null,reset:null});
  expect(win(pair.claudeGpt,"7d")).toMatchObject({remaining:50});
 });
 it("rejects envelopes without recognizable quota rows",()=>{
  expect(parseAgyUsageJson({},T)).toBeNull();
  expect(parseAgyUsageJson({foo:"bar"},T)).toBeNull();
  expect(parseAgyUsageJson({quotas:[{x:1}]},T)).toBeNull();
  expect(parseAgyUsageJson(null,T)).toBeNull();
 });
});

describe("Antigravity thresholds 0/5/15/50/100 and reset handling",()=>{
 it("warns at 0 and 5 percent, cautions at 15, stays silent at 50 and 100",()=>{
  for(const [value,expected] of [[0,"warning"],[5,"warning"],[15,"caution"],[50,null],[100,null]] as const){
   const f=frameOf(withAgy(value,value));
   const agyAlerts=f.alerts.filter(a=>a.text.startsWith("AGY"));
   if(expected===null){expect(agyAlerts).toEqual([]);continue;}
   expect(agyAlerts).toContainEqual({level:expected,text:`AGY GEMINI 5H QUOTA ${value}% LEFT`});
   expect(agyAlerts).toContainEqual({level:expected,text:`AGY CLAUDE/GPT 7D QUOTA ${value}% LEFT`});
  }
 });
 it("maps both groups through the cockpit frame without mixing them",()=>{
  const f=frameOf(withAgy(22,0));
  expect(f.quota.agyGemini).toEqual({h5:{remaining:22,reset:T+3600000},d7:{remaining:22,reset:T+86400000}});
  expect(f.quota.agyClaudeGpt).toEqual({h5:{remaining:0,reset:T+3600000},d7:{remaining:0,reset:T+86400000}});
  expect(f.quota.claude).toEqual({h5:{remaining:null,reset:null},d7:{remaining:null,reset:null}});
  expect(f.quota.codex).toEqual({h5:{remaining:null,reset:null},d7:{remaining:null,reset:null}});
 });
 it("an unreadable Antigravity source raises no quota alerts and no values",()=>{
  const f=frameOf(snapshot());
  expect(f.quota.agyGemini).toEqual({h5:{remaining:null,reset:null},d7:{remaining:null,reset:null}});
  expect(f.quota.agyClaudeGpt).toEqual({h5:{remaining:null,reset:null},d7:{remaining:null,reset:null}});
  expect(f.alerts.filter(a=>a.text.startsWith("AGY"))).toEqual([]);
 });
 it("a past reset or an old measurement is stale, a fresh reading is not",()=>{
  const pair=parseAgyUsageText(`Gemini Models\tFive Hour Limit Remaining\t22%\t${new Date(T+3600000).toISOString()}`,T)!;
  expect(quotaStale(pair.gemini,T+3600000+1)).toBe(true);
  expect(quotaStale(pair.gemini,T+10*60_000+1)).toBe(true);
  expect(quotaStale(pair.gemini,T+60_000)).toBe(false);
 });
});

describe("Antigravity CLI adapter (fake CLIs, real spawn path)",()=>{
 it("reads tab-separated output from the CLI",async()=>{
  const pair=await readAgyQuota(fake("text.sh",heredoc(REF_TEXT)),T);
  expect(pair.gemini.windows.map(w=>w.remaining)).toEqual([22,80]);
  expect(pair.claudeGpt.windows.map(w=>w.remaining)).toEqual([0,50]);
 });
 it("reads a JSON envelope and a JSON row array from the CLI",async()=>{
  const envelope=await readAgyQuota(fake("env.sh",heredoc(JSON.stringify({response:REF_TEXT}))),T);
  expect(envelope.gemini.windows.map(w=>w.remaining)).toEqual([22,80]);
  const rows=await readAgyQuota(fake("rows.sh",heredoc(JSON.stringify([
   {group:"Gemini Models",limit:"Five Hour Limit Remaining",remaining:22},
   {group:"Gemini Models",limit:"Weekly Limit Remaining",remaining:80},
   {group:"Claude and GPT models",limit:"Five Hour Limit Remaining",remaining:0},
   {group:"Claude and GPT models",limit:"Weekly Limit Remaining",remaining:50}
  ]))),T);
  expect(rows.claudeGpt.windows.map(w=>w.remaining)).toEqual([0,50]);
 });
 it("carries a sanitized sign-in reason and never a value",async()=>{
  const file=fake("signin.sh","#!/bin/sh\nprintf '%s\\n' 'Error: Please sign in to view account usage. Launch the CLI without arguments to sign in.' >&2\nexit 1\n");
  await expect(readAgyQuota(file,T)).rejects.toThrow(/SIGN IN TO VIEW ACCOUNT USAGE/);
  await expect(readAgyQuota(file,T)).rejects.not.toThrow(/\/Users\//);
 });
 it("reports unreadable output and a missing CLI explicitly",async()=>{
  await expect(readAgyQuota(fake("garbage.sh",heredoc("Error: something else went wrong")),T)).rejects.toThrow("AGY USAGE UNREADABLE");
  await expect(readAgyQuota(path.join(dir,"no-such-agy"),T)).rejects.toThrow("AGY CLI UNAVAILABLE");
 });
 it("feeds the dashboard poller and keeps the unknown state on failure",async()=>{
  const ok=new OscaDashboard({...defaults,agyExecutable:fake("dash-ok.sh",heredoc(REF_TEXT))});
  agyPoll(ok).start(true);await agyPoll(ok).settle();
  const snap=ok.snapshot();
  expect(snap.agyGeminiQuota.windows.map(w=>w.remaining)).toEqual([22,80]);
  expect(snap.agyClaudeGptQuota.windows.map(w=>w.remaining)).toEqual([0,50]);
  expect(snap.agyGeminiQuota.error).toBeNull();
  const bad=new OscaDashboard({...defaults,agyExecutable:fake("dash-bad.sh","#!/bin/sh\nprintf '%s\\n' 'Error: Please sign in to view account usage.' >&2\nexit 1\n")});
  agyPoll(bad).start(true);await agyPoll(bad).settle();
  const failed=bad.snapshot();
  expect(failed.agyGeminiQuota.windows.every(w=>w.remaining===null)).toBe(true);
  expect(failed.agyGeminiQuota.measuredAt).toBe(0);
  expect(failed.agyGeminiQuota.error).toContain("UNAVAILABLE");
  expect(failed.agyGeminiQuota.error).toContain("SIGN IN");
  expect(failed.agyClaudeGptQuota.measuredAt).toBe(0);
 });
});

describe("Antigravity presentation on Flight Deck and widget",()=>{
 it("renders the four new fuel rows while keeping the existing ones",()=>{
  const html=cockpitHtml("n");
  for(const id of ["f-c5","f-c7","f-x5","f-x7","f-ag5","f-ag7","f-ac5","f-ac7"])expect(html).toContain('id="'+id+'"');
  for(const label of ["CLAUDE 5H","CODEX 5H","AGY GEMINI 5H","AGY GEMINI 7D","AGY CLAUDE/GPT 5H","AGY CLAUDE/GPT 7D","KONTINGENT ÜBRIG"])expect(html).toContain(label);
  expect(html).toContain("#f-ag5,#f-ag7{--fuel:#3FD0F0}");
  expect(html).toContain("#f-ac5,#f-ac7{--fuel:#3CB54A}");
  expect(html).toContain("grid-template-columns:148px 1fr 46px");
 });
 it("the real cockpit client script fills the new rows and survives a frame without agy quota",async()=>{
  const html=cockpitHtml("n");const script=html.split('<script nonce="n">')[1].split("</script>")[0];
  expect(script).not.toMatch(/\?\.|\?\?/);
  const elements=new Map<string,any>();
  const el=(id:string):any=>{if(elements.has(id))return elements.get(id);const e:any={id,textContent:"",innerHTML:"",className:"",style:{},children:[],
   getAttribute(){return null;},setAttribute(){},appendChild(c:any){this.children.push(c);return c;},append(...c:any[]){this.children.push(...c);},
   querySelector(selector:string){return el(id+"-"+selector);},querySelectorAll(){return [];},getBoundingClientRect(){return {width:300,height:200};},
   getContext(){return new Proxy(function(){},{get:()=>()=>({data:[],addColorStop(){}}),set:()=>true});},classList:{toggle(){},add(){},remove(){}},addEventListener(){}};
   elements.set(id,e);return e;};
  const document:any={getElementById:el,createElement:(t:string)=>el("new-"+t+Math.random()),addEventListener(){},visibilityState:"visible",documentElement:el("html"),querySelector:(s:string)=>el(s),querySelectorAll:()=>[]};
  const sandbox:any={document,console,Math,Date,JSON,Number,String,Array,Object,isNaN,
   window:{devicePixelRatio:1,innerWidth:393,innerHeight:852,addEventListener(){},EventSource:undefined},navigator:{},performance:{now:()=>Date.now()},
   requestAnimationFrame:()=>{},setInterval:()=>0,clearInterval(){},setTimeout:()=>0,clearTimeout(){},
   fetch:()=>Promise.resolve({ok:true,json:()=>Promise.resolve({ok:false})})};
  sandbox.window.window=sandbox.window;vm.createContext(sandbox);
  vm.runInContext(script,sandbox);
  const frame=frameOf(withAgy(22,0));
  sandbox.apply({...frame,quota:{...frame.quota,agyGemini:{h5:{remaining:22,reset:null},d7:{remaining:80,reset:null}},agyClaudeGpt:{h5:{remaining:0,reset:null},d7:{remaining:50,reset:null}}}});
  for(const [id,value,width] of [["f-c5","—","0%"],["f-x7","—","0%"],["f-ag5","22%","22%"],["f-ag7","80%","80%"],["f-ac5","0%","0%"],["f-ac7","50%","50%"]] as const){
   const row=el(id);
   expect(row.querySelector(".v").textContent,value).toBe(value);
   expect(row.querySelector("i").style.width).toBe(width);
  }
  expect(el("f-ac5").className).toBe("f warning");
  // Regression: a frame from an older server without the agy fields must not crash the client.
  expect(()=>sandbox.apply({...frame,quota:{claude:{h5:{remaining:76,reset:null},d7:{remaining:30,reset:null}},codex:{h5:{remaining:49,reset:null},d7:{remaining:78,reset:null}}}})).not.toThrow();
  expect(el("f-ag5").querySelector(".v").textContent).toBe("—");
  expect(el("f-c5").querySelector(".v").textContent).toBe("76%");
 });
 it("extends the widget script with AG/AC rows and keeps CL/CX",()=>{
  const script=widgetScript("http://osca.test");
  expect(script).toContain('["CL", limits.claude, C.claude]');
  expect(script).toContain('["CX", limits.codex, C.codex]');
  expect(script).toContain('if (limits.agyGemini) providers.push(["AG", limits.agyGemini, C.agyGemini]);');
  expect(script).toContain('if (limits.agyClaudeGpt) providers.push(["AC", limits.agyClaudeGpt, C.agyClaudeGpt]);');
  expect(script).toContain('"agyGemini":"#3FD0F0"');
  expect(script).toContain('"agyClaudeGpt":"#3CB54A"');
  expect(script).not.toContain("`");
 });
 it("serves the updated script at /widget.js through the mobile service",async()=>{
  const hub=new CockpitHub({sensorsBin:"/nonexistent",upstream:"http://127.0.0.1:1"});
  const options={port:0,upstream:"http://127.0.0.1:1",cockpit:hub};
  const server=createMobileServer(options,async()=>({snapshot:snapshot()}));
  await new Promise<void>(resolve=>server.listen(0,"127.0.0.1",resolve));
  try{
   const port=(server.address() as {port:number}).port;options.port=port;
   const js=await (await fetch(`http://127.0.0.1:${port}/widget.js`)).text();
   expect(js).toContain('providers.push(["AG", limits.agyGemini, C.agyGemini]);');
   expect(js).toContain('providers.push(["AC", limits.agyClaudeGpt, C.agyClaudeGpt]);');
   expect(js).toContain(`const BASE = "http://127.0.0.1:${port}";`);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));hub.stop();}
 });
});