import { describe,it,expect } from "vitest";
import vm from "node:vm";
import { cockpitHtml } from "../src/osca/cockpit-page.js";
import { cockpitFrame,parseStrataMetrics } from "../src/osca/cockpit.js";
import { catalogFromInventory,strataInstance } from "../src/osca/flightdeck/models.js";

// Runs the real cockpit client script against a minimal fake DOM: catches runtime errors and name collisions
// (e.g. a variable overwriting a function) that type checks cannot see.
function fakeDom(){
 const elements=new Map<string,any>();const handlers:Record<string,()=>void>={};
 const ctx2d:any=new Proxy(function(){},{get:(_t,k)=>k==="getImageData"?()=>({data:[]}):k==="measureText"?()=>({width:10}):k==="createLinearGradient"?()=>({addColorStop(){}}):()=>{},set:()=>true});
 const el=(id:string):any=>{if(elements.has(id))return elements.get(id);let text="";const e:any={id,get textContent():string{return text+this.children.map((c:any)=>typeof c==="string"?c:c.textContent).join("");},set textContent(value:string){text=value;this.children=[];},innerHTML:"",className:"",hidden:false,style:{},width:0,height:0,offsetWidth:300,offsetHeight:200,firstChild:{style:{}},
  attrs:{} as Record<string,string>,children:[] as any[],
  getAttribute(n:string){return this.attrs[n]??null;},setAttribute(n:string,v:string){this.attrs[n]=v;},appendChild(c:any){this.children.push(c);return c;},append(...nodes:any[]){this.children.push(...nodes);},
  querySelector(selector:string){return el(id+"-"+selector);},querySelectorAll(){return [];},getBoundingClientRect(){return {width:300,height:200,left:0,top:0,right:300,bottom:200};},
  getContext(){return ctx2d;},classList:{toggle(){},add(){},remove(){}},addEventListener(){},set onclick(f:()=>void){handlers[id]=f;}};elements.set(id,e);return e;};
 const rangeButtons=["live","1h","24h","7d","30d"].map(r=>{const b=el("rng-"+r);b.attrs["data-r"]=r;return b;});
 const totalButtons=["h1","h24","month","year","total"].map(t=>{const b=el("trng-"+t);b.attrs["data-t"]=t;return b;});
 const document:any={getElementById:el,createElement:(t:string)=>el("new-"+t+Math.random()),addEventListener(name:string,callback:()=>void){handlers[name]=callback;},visibilityState:"visible",documentElement:el("html"),
  querySelector:(s:string)=>el(s),querySelectorAll:(s:string)=>s==="#rng button"?rangeButtons:s==="#trng button"?totalButtons:[]};
 return {document,handlers};
}

describe("cockpit client script",()=>{
 it("keeps iOS 12 Safari syntax and checks for deployed cockpit revisions",()=>{
  const html=cockpitHtml("n","test-revision");
  expect(html).toMatch(/\.f \.bar i\{position:absolute;top:0;bottom:0;left:0;/);
  const script=html.split('<script nonce="n">')[1].split("</script>")[0];
  expect(script).not.toMatch(/\?\.|\?\?/);
  expect(script).toContain('var pageRevision="test-revision"');
  expect(script).toContain('fetch("/api/cockpit/revision"');
 });
 it("replaces the fixed model gauge with a responsive live table and a native details control",()=>{
  const html=cockpitHtml("n");
  expect(html).not.toContain('id="gTps"');
  expect(html).not.toContain('id="strataRate"');
  expect(html).toContain('.model-live table{width:100%;border-collapse:collapse;table-layout:fixed');
  expect(html).toContain('<details class="model-stock" id="modelStock">');
  for(const id of ["gCpu","sCpu","gGpu","sGpu","chipValue","sTemp"])expect(html).toContain('id="'+id+'"');
  expect(html).not.toContain('id="gTemp"');
 });
 it("runs, draws, applies live data and switches all ranges without errors or overwritten functions",async()=>{
  const html=cockpitHtml("n");const script=html.split('<script nonce="n">')[1].split("</script>")[0];
  const {document,handlers}=fakeDom();const raf:((t:number)=>void)[]=[];const fetched:string[]=[];const errors:unknown[]=[];
  let history={ok:true,range:"1h",step:15000,from:0,peak:{out:18.3,in:612},last:{out:15.2,in:540},points:[[1,10,99,15,60,0],[2,12,98,16,61,0],[3,null,null,null,null,null],[4,11,97,0,62,540]]};
  const sandbox:any={document,console,Math,Date,JSON,Number,String,Array,Object,isNaN,
   window:{devicePixelRatio:2,innerWidth:393,innerHeight:852,addEventListener(){},EventSource:undefined},navigator:{},performance:{now:()=>Date.now()},
   requestAnimationFrame:(f:(t:number)=>void)=>{raf.push(f);},setInterval:()=>0,clearInterval(){},setTimeout:()=>0,clearTimeout(){},
   fetch:(u:string)=>{fetched.push(u);return Promise.resolve({ok:true,json:()=>Promise.resolve(u.includes("/history")?history:{ok:false})});}};
  sandbox.window.window=sandbox.window;vm.createContext(sandbox);
  const fnNames=[...script.matchAll(/^function ([A-Za-z_$][\w$]*)\(/gm)].map(m=>m[1]);expect(fnNames.length).toBeGreaterThan(10);
  vm.runInContext(script,sandbox);
  for(const n of fnNames)expect(typeof sandbox[n],`function ${n} overwritten`).toBe("function");
  await new Promise(res=>setImmediate(res));
  expect(document.getElementById("tpsSub").textContent).toBe("LAST OUT 15.2");
  expect(document.getElementById("pre").textContent).toBe("LAST IN 540");
  expect(document.getElementById("pkOut").textContent).toBe("18.3");
  expect(document.getElementById("pkIn").textContent).toBe("612");
  expect(sandbox.series("cpu")).toEqual([10,12,null,11]);
  document.visibilityState="hidden";handlers.visibilitychange();
  history={...history,last:{out:21.8,in:780},points:[[5,22,91,21.8,64,780]]};
  document.visibilityState="visible";handlers.visibilitychange();
  await new Promise(res=>setImmediate(res));
  expect(sandbox.series("tps")).toEqual([21.8]);
  expect(document.getElementById("tpsSub").textContent).toBe("LAST OUT 21.8");
  const frame=cockpitFrame({sensors:{t:Date.now(),cpu:12,cores:[10,20,30],gpu:99,temp:{max:66,avg:60,hottest:70,sensors:60},thermal:"fair",swap:0,pressure:1},llm:{phase:"reading",tps:null,lastTps:15,prefillTps:480,progress:0.4},orca:null,status:null,
   tokens:{init:"2026-10-25",at:Date.now(),ranges:{h1:{requests:1,inNew:1,inTotal:2,out:3},h24:{requests:1,inNew:1,inTotal:2,out:3},month:{requests:1,inNew:1,inTotal:2,out:3},year:{requests:1,inNew:1,inTotal:2,out:3},total:{requests:5496,inNew:41012027,inTotal:250782518,out:7151608}},perDay:{inNew:1,out:1}}});
  let frameTime=Date.now()+1800;
  const run=(n:number)=>{for(let i=0;i<n;i++){const f=raf.shift();if(!f)break;try{f(frameTime+=300);}catch(e){errors.push(e);}}};
  sandbox.apply({...frame,quota:{claude:{h5:{remaining:76,reset:null},d7:{remaining:30,reset:null}},codex:{h5:{remaining:49,reset:null},d7:{remaining:78,reset:null}}}});
  for(const [id,value] of [["f-c5","76%"],["f-c7","30%"],["f-x5","49%"],["f-x7","78%"]]){
   const row=document.getElementById(id);
   expect(row.querySelector(".v").textContent).toBe(value);
   expect(row.querySelector("i").style.width).toBe(value);
  }
  const qwen3="qwen3.8-flash-next-iq3_s",qwen4="qwen4-35b-a3b-ud-q4-k-xl";
  const old={engine:{model:qwen3,max_context:250000},live:{state:"reading",prefill_tok_s_mean:1629}};
  const next={engine:{model:qwen4,max_context:98304},live:{state:"generating",tok_s:0,running:1}};
  const instances=[
   strataInstance("strata-18080",old,parseStrataMetrics(old))!,
   strataInstance("strata-18081",next,parseStrataMetrics(next))!,
  ];
  expect(instances.map(row=>[row.model,row.inputRate,row.outputRate])).toEqual([[qwen3,1629,null],[qwen4,null,0]]);
  const inventory={schema_version:1,models:[{id:"gguf:test",engine:"strata",name:"Qwen4 UD-Q4_K_XL",
   storage_complete:true,documented_max_context:{value:1048576,source:"GGUF-Dateikopf: Feld qwen4exp.context_length"}}]};
  const modelCatalog=catalogFromInventory(inventory,{releases:[{storage_id:"gguf:test",alias:qwen4,context_profile:"qwen4-96k"}]},
   {profiles:[{id:"qwen4-96k",status:"unerprobt",recommended_context_per_request:98304,output_reserve:8000}]});
  sandbox.apply({...frame,modelInstances:instances,modelCatalog});run(8);
  expect(document.getElementById("imageModel").hidden).toBe(true);
  for (const [state,label,completed,lastMs] of [
   ["ready","Bereit",1,19700],["busy","Generiert",0,null],["offline","Offline",null,null],
  ] as const) {
   sandbox.apply({...frame,modelInstances:instances,modelCatalog,
    imageGeneration:{model:"ming-image-0.2-design",state,completed,lastMs}});
   expect(document.getElementById("imageModel").hidden).toBe(false);
   expect(document.getElementById("imageState").textContent).toBe(label);
   expect(document.getElementById("imageStats").textContent).toBe(
    state==="ready"?"1 Bild seit Start · 19,7 s":state==="busy"?"0 Bilder seit Start":""
   );
  }
  expect(document.getElementById("chipValue").textContent).toBe("66,0 °C");
  expect(document.getElementById("therm").textContent).toBe("FAIR");
  expect(document.getElementById("tAvg").textContent).toBe("60 / 70 °C");
  const rows=document.getElementById("modelLive").children[0].children[1].children;
  expect(rows.map((row:any)=>row.attrs["data-instance"])).toEqual(["strata-18080","strata-18081"]);
  expect(rows[0].textContent).toMatch(/Qwen3.8 Flash Next.*Liest.*1.629—/);
  expect(rows[1].textContent).toMatch(/Qwen4 35B A3B.*Schreibt.*—0/);
  expect(document.getElementById("modelStockList").textContent).toContain("Dokumentierter Kontext 1.048.576");
  expect(document.getElementById("modelStockList").textContent).toContain("Empfehlung 98.304");
  expect(document.getElementById("modelStockList").textContent).toContain("Serverfenster 98.304");
  document.getElementById("modelStock").open=true;
  const unloaded={...next,live:{state:"unloaded"}};
  sandbox.apply({...frame,modelCatalog,modelInstances:[strataInstance("strata-18081",unloaded,parseStrataMetrics(unloaded))]});
  expect(document.getElementById("modelStock").open).toBe(true);
  expect(document.getElementById("modelLive").textContent).toContain("Qwen4 35B A3BSTRATAEntladen——");
  expect(document.getElementById("modelStockList").textContent).toContain("Entladen");
  sandbox.apply({...frame,temp:{...frame.temp,max:null}});
  expect(document.getElementById("chipValue").textContent).toBe("—");
  sandbox.renderLiveModels([],true);
  expect(document.getElementById("modelLive").textContent).toBe("Keine aktuellen Modelldaten");
  sandbox.apply(frame);run(8);
  for(const r of ["1h","24h","7d","30d","live"]){try{handlers["rng-"+r]();}catch(e){errors.push(e);}await new Promise(res=>setImmediate(res));run(3);}
  for(const t of ["h1","h24","month","year","total"]){try{handlers["trng-"+t]();}catch(e){errors.push(e);}}
  const display=document.getElementById;
  const keys=["h1","h24","month","year","total"] as const;
  const ranges=Object.fromEntries(keys.map((key,i)=>[key,{requests:i,inNew:i*7,inTotal:i*13,out:i*3}]));
  const tokens={...frame.tokens!,ranges};
  sandbox.apply({...frame,tokens:null,tokenStatus:{state:"offline",ageMs:null}});
  expect(display("oIn").textContent).toBe("—");
  expect(display("oOut").textContent).toBe("—");
  expect(display("oReq").textContent).toBe("— REQUESTS");
  for(const [state,ageMs,label,color] of [
   ["stale",65000,"LEDGER VERALTET · 1 min ALT","yellow"],
   ["offline",140000,"LEDGER OFFLINE · 2 min ALT","red"],
   ["fresh",500,"",null],
  ] as const){
   sandbox.apply({...frame,tokens,tokenStatus:{state,ageMs}});
   for(const [i,key] of keys.entries()){
    handlers["trng-"+key]();
    expect(display("oInAll").innerHTML).toBe("INCL. CACHE <b>"+i*13+"</b>");
    expect(display("oReq").innerHTML).toContain("<b>"+i+"</b> REQUESTS");
    expect(display("oIn").attrs["data-n"]).toBe("10");
   }
   expect(display("oLedger").textContent).toBe(label);
   expect(display("oLedger").style.color).toBe(color?sandbox.C[color]:"");
   expect(display("oLedger").hidden).toBe(state==="fresh");
  }
  expect(errors).toEqual([]);
  expect(fetched.filter(u=>u.includes("/api/cockpit/history")).map(u=>u.split("=")[1])).toEqual(["1m","1m","1h","24h","7d","30d","1m"]);
  expect(document.getElementById("pkR").textContent).toBe("PEAK T/S · LAST MINUTE");
  expect(document.getElementById("oIn").attrs["data-n"]).toBe("10");
 });
});
