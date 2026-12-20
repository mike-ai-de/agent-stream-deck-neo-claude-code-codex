import http from "node:http";
import { once } from "node:events";
import { setTimeout as delay } from "node:timers/promises";
import type { AddressInfo } from "node:net";
import { expect, it, vi } from "vitest";
import { CockpitHub } from "../src/osca/cockpit.js";

const keys=["h1","h24","month","year","total"] as const;
function totals(zero=false,age=0){
  return {
    ok:true,init:"2026-10-25",at:Date.now()-age,lastRun:Date.now()-age,perDay:{inNew:0,out:0},
    ranges:Object.fromEntries(keys.map((key,i)=>[key,{from:1,requests:zero?0:i+1,inNew:zero?0:10+i,inTotal:zero?0:100+i,out:zero?0:5+i}])),
  };
}

it("retains each range through delay, timeout, malformed data and outage before recovering to measured zero",async()=>{
  let returnResponse: (res:http.ServerResponse)=>Promise<void>;
  const server=http.createServer((req,res)=>{
    expect(req.url).toBe("/api/tokens");
    res.setHeader("Connection","close");
    void returnResponse(res);
  });
  const listen=async(port=0)=>{
    server.listen(port,"127.0.0.1");
    await once(server,"listening");
    return (server.address() as AddressInfo).port;
  };
  const close=async()=>{
    if(!server.listening)return;
    const stopped=once(server,"close");
    server.close();
    server.closeAllConnections();
    await stopped;
  };
  const port=await listen();
  const ledgerUrl=`http://127.0.0.1:${port}`;
  // Invoke the existing poll without starting any non-Ledger probes or touching their data.
  const hub=new CockpitHub({sensorsBin:"",upstream:"",ledgerUrl,flightdeckDataDir:"/nonexistent-c13-fixtures"});
  const poll=()=>hub["pollLedger"]();
  const respond=(body:unknown,status=200)=>{
    returnResponse=async res=>{res.writeHead(status);res.end(JSON.stringify(body));};
  };

  try{
    expect(hub.frame().tokens).toBeNull();
    respond({ok:false},503);
    await poll();
    expect(hub.frame()).toMatchObject({tokens:null,tokenStatus:{state:"stale",ageMs:null}});

    const valid=totals();
    returnResponse=async res=>{await delay(400);res.end(JSON.stringify(valid));};
    await poll();
    const cache=hub.frame().tokens!;
    const retrievedAt=hub.frame().flightdeck?.abgerufen_am;
    expect(Object.keys(cache.ranges)).toEqual([...keys]);
    expect(hub.frame()).toMatchObject({tokenStatus:{state:"fresh"},sources:{ledger:true}});

    returnResponse=async res=>{res.writeHead(200);res.write('{"ok":');};
    await poll(); // Headers and partial body arrived, but the normal 3 s timeout must abort.
    expect(hub.frame()).toMatchObject({tokens:cache,tokenStatus:{state:"stale"},sources:{ledger:false}});
    expect(hub.frame().flightdeck?.abgerufen_am).toBe(retrievedAt);
    expect(hub.frame().flightdeck?.offiziell?.requests).toBe(5);

    returnResponse=async res=>{res.end("{broken");};
    await poll();
    expect(hub.frame().tokens).toBe(cache);
    for(const malformed of [
      {...valid,at:undefined},
      {...valid,ranges:{...valid.ranges,year:null}},
      {...valid,ranges:{...valid.ranges,h1:{requests:3,inNew:null,inTotal:222,out:7}}},
      {...valid,perDay:{inNew:"invalid",out:0}},
    ]){
      respond(malformed);
      await poll();
      expect(hub.frame().tokens).toBe(cache);
    }

    await close();
    await poll(); // Connection refused.
    expect(hub.frame().tokens).toBe(cache);
    const now=Date.now();
    const clock=vi.spyOn(Date,"now").mockReturnValue(now+121000);
    try{
      expect(hub.frame()).toMatchObject({tokens:cache,tokenStatus:{state:"offline",ageMs:expect.any(Number)}});
    }finally{
      clock.mockRestore();
    }

    await listen(port);
    respond(totals(false,80000));
    await poll();
    expect(hub.frame().tokenStatus.state).toBe("stale");
    respond(totals(true));
    await poll();
    const fresh=hub.frame();
    expect(fresh.tokenStatus.state).toBe("fresh");
    for(const key of keys)expect(fresh.tokens?.ranges[key]).toEqual({requests:0,inNew:0,inTotal:0,out:0});
  }finally{
    await close();
    hub.stop();
  }
},12000);

it("keeps measured zero and the Ledger warning on the widget's existing token line",async()=>{
  const { widgetScript } = await import("../src/osca/widget.js");
  const { runInNewContext } = await import("node:vm");
  const frame=new CockpitHub({sensorsBin:"",upstream:""}).frame();
  const stats=totals(true);
  for(const [state,ageMs,suffix] of [
    ["fresh",50,""],
    ["stale",30_000," · LEDGER VERALTET · 30 s ALT"],
    ["offline",140_000," · LEDGER OFFLINE · 2 min ALT"],
  ] as const){
    const labels:string[]=[];
    const container={
      addText(value:string){labels.push(value);return {};},
      addStack(){return this;},
      addSpacer(){},
      centerAlignContent(){},
      setPadding(){},
      addImage(){return {};},
    };
    const external={
      config:{widgetFamily:"medium",runsInWidget:true},
      ListWidget:class{constructor(){return container;}},
      Color:class{}, Request:class{async loadJSON(){return {...frame,tokens:stats,tokenStatus:{state,ageMs}};}},
      Font:{boldMonospacedSystemFont(){},heavySystemFont(){},semiboldSystemFont(){}},
      DrawContext:class{
        addPath(){} setFillColor(){} fillPath(){} getImage(){}
      },
      Path:class{addRoundedRect(){}},
      Rect:class{},Size:class{},
      Script:{setWidget(){},complete(){}},
    };
    await runInNewContext(`(async()=>{${widgetScript("http://127.0.0.1")}})()`,external);
    expect(labels.filter(line=>line.startsWith("TOKENS"))).toEqual(["TOKENS IN 0 · OUT 0 · 24H 0/0"+suffix]);
  }
});
