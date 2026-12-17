import { describe,it,expect,vi } from "vitest";
import { once } from "node:events";
import {
  backupReading,dataVolume,desktop,gatewayReading,OperationsMonitor,restoreReading,startReceipt,strataReading,
  type OperationalSources,
} from "../src/osca/operations.js";
import { CockpitHub } from "../src/osca/cockpit.js";
import { createMobileServer } from "../src/osca/mobile.js";
import { cockpitHtml } from "../src/osca/cockpit-page.js";

const at=Date.parse("2026-12-17T10:00:00Z");
const iso=(offset=0)=>new Date(at+offset).toISOString();
const mount="/Volumes/OSCA-DATA";
const uuid="4BF7DAF7-0B3C-4CA6-AB67-F908BE2DED7B";
const dataInfo={VolumeUUID:uuid,MountPoint:mount,DeviceIdentifier:"disk7s1",WritableVolume:true,FileVault:true,Locked:false,FilesystemType:"apfs"};
function dataHost(mountOutput:string,info:Record<string,unknown>=dataInfo){
  return {home:"/fake",json:async()=>({}),command:vi.fn(async(file:string)=>{
    if(file.endsWith("/mount"))return mountOutput;
    if(file.endsWith("/diskutil"))return "<plist />";
    if(file.endsWith("/plutil"))return JSON.stringify(info);
    return "/dev/disk7s1 10485760 1048576 9437184 10% "+mount;
  })};
}
const legit="/dev/disk7s1 on "+mount+" (apfs, local)";
const healthy={status:"healthy",text:"OK",details:[],at} as const;
function sources():OperationalSources{
  return {data:async()=>({status:"healthy",text:"OK",details:[],identity:true}),
    docker:async()=>({status:"healthy",text:"OK",details:[],persistence:true}),
    hermes:async()=>({...healthy,details:[]}),backup:async()=>({...healthy,details:[]}),
    restore:async()=>({...healthy,details:[]}),
    strata:()=>[{port:18080,at,result:"available",model:"qwen4"}]};
}
describe("Betriebsquellen",()=>{
  it("binds capacity to the actual mount and UUID",async()=>{
    const reading=await dataVolume(dataHost(legit));
    expect(reading).toMatchObject({status:"healthy",identity:true,text:"9.0 GiB verfügbar"});
  });
  it("blocks a missing or wrong volume and never queries df for it",async()=>{
    const absent=dataHost("");
    expect(await dataVolume(absent)).toMatchObject({status:"critical",identity:false});
    expect(absent.command).toHaveBeenCalledTimes(1);
    const wrong=dataHost(legit,{...dataInfo,VolumeUUID:"00000000-0000-4000-8000-000000000001"});
    expect(await dataVolume(wrong)).toMatchObject({status:"critical",identity:false});
    expect(wrong.command).toHaveBeenCalledTimes(3);
  });
  it("blocks a read-only mount even when its UUID matches",async()=>{
    expect(await dataVolume(dataHost(legit,{...dataInfo,WritableVolume:false})))
      .toMatchObject({status:"critical",identity:false});
  });
  it("reads only selected Docker states and reports a persistence conflict",async()=>{
    const read=await desktop({home:"/fake",json:async()=>({DataFolder:"/private/location",auth:"secret"}),
      command:async()=> "supabase_db_Python_Trainer|running|Up (unhealthy)\nprivate-project|running|Up\n"});
    expect(read).toMatchObject({status:"critical",persistence:false});
    expect(JSON.stringify(read)).not.toMatch(/private-project|private\/location|secret/);
    expect(read.details).toContainEqual(["db","Healthcheck fehlgeschlagen"]);
  });
  it("marks Hermes source age and filters non-approved profile names",()=>{
    const reading=gatewayReading({updated_at:iso(-180000),gateway_state:"running",pid:123,
      served_profiles:["default","private-profile"],parked_profiles:[],messages:["secret"]},at);
    expect(reading.status).toBe("stale");
    expect(JSON.stringify(reading)).not.toMatch(/private-profile|secret/);
  });
  it("reads the live Hermes parked profile map without exposing its reasons",()=>{
    const reading=gatewayReading({updated_at:iso(),gateway_state:"running",pid:123,
      served_profiles:["default","atlas","claude","gemini","nexus"],parked_profiles:{prism:"private reason"},
      session_store:{status:"ok"}},at);
    expect(reading.status).toBe("warning");
    expect(reading.details).toContainEqual(["Pausierte Soll-Profile","prism"]);
    expect(JSON.stringify(reading)).not.toContain("private reason");
  });
  it("distinguishes Strata reachability, availability and stale data",()=>{
    expect(strataReading([{port:18080,at,result:"unloaded",model:null}],[18080],at).status).toBe("warning");
    expect(strataReading([{port:18080,at,result:"unreachable",model:null}],[18080],at).status).toBe("critical");
    expect(strataReading([{port:18080,at,result:"available",model:"qwen4"}],[18080],at+11000).status).toBe("stale");
  });
  it("uses export time, not the snapshot check, and labels a partial restore",()=>{
    expect(backupReading({checkedAt:iso(),generationAt:iso(-25*3600000),checksum:"verified"},at).status).toBe("critical");
    expect(backupReading({checkedAt:iso(),generationAt:iso(-17*3600000),checksum:"verified"},at).status).toBe("warning");
    expect(restoreReading({checkedAt:iso(),scope:"database",result:"passed"},at).status).toBe("warning");
    expect(restoreReading({checkedAt:iso(-93*86400000),scope:"application",result:"passed"},at).status).toBe("stale");
    expect(startReceipt({checkedAt:iso(-180000),gate:"ready",approved:true},at).status).toBe("stale");
  });
});
describe("API and cache",()=>{
  it("deduplicates work and keeps unrelated sources available after failure",async()=>{
    let now=at;
    const mock=sources();
    const data=vi.fn(mock.data);mock.data=data;
    const monitor=new OperationsMonitor(mock,[18080],()=>now);
    expect(monitor.frame().refreshing).toBe(true);
    monitor.frame();
    await monitor.settle();
    expect(data).toHaveBeenCalledTimes(1);
    expect(monitor.frame().rows.start.status).toBe("unknown");
    data.mockRejectedValueOnce(new Error("unavailable"));
    now+=61000;
    monitor.frame();await monitor.settle();
    const frame=monitor.frame();
    expect(frame.rows.data.status).toBe("stale");
    expect(frame.rows.docker.status).toBe("healthy");
    expect(frame.rows.strata.status).toBe("stale");
  });
  it("never lets an approval receipt override a confirmed volume block",async()=>{
    const mock=sources();
    mock.data=async()=>({status:"critical",text:"Volume fehlt",details:[],identity:false});
    mock.start=async()=>startReceipt({checkedAt:iso(),gate:"ready",approved:true},at);
    const monitor=new OperationsMonitor(mock,[18080],()=>at);
    monitor.frame();await monitor.settle();
    expect(monitor.frame().rows.start.status).toBe("critical");
  });
  it("exposes a separate read-only route, leaving existing APIs available after an operation error",async()=>{
    const monitor=new OperationsMonitor(sources(),[18080],()=>at);
    monitor.frame();await monitor.settle();
    let fail=false;
    const cockpit=new CockpitHub({sensorsBin:"",upstream:""});
    const options={port:0,upstream:"",cockpit,operations:{frame:()=>{
      if(fail)throw Error("operating source error");
      return monitor.frame();
    }}};
    const server=createMobileServer(options);
    server.listen(0,"127.0.0.1");
    await once(server,"listening");
    try{
      const address=server.address() as {port:number};
      options.port=address.port;
      const root="http://127.0.0.1:"+address.port;
      expect((await (await fetch(root+"/api/cockpit/operations")).json()).rows.data.status).toBe("healthy");
      expect((await fetch(root+"/api/cockpit/operations",{method:"HEAD"})).status).toBe(200);
      expect((await fetch(root+"/api/cockpit/operations",{method:"DELETE"})).status).toBe(404);
      fail=true;
      expect((await fetch(root+"/api/cockpit/operations")).status).toBe(503);
      expect((await (await fetch(root+"/api/cockpit")).json()).ok).toBe(true);
      expect((await (await fetch(root+"/cockpit")).text())).toContain("ops-grid");
    }finally{server.closeAllConnections();server.close();await once(server,"close");}
  });
  it("keeps the existing model, usage and ledger components in SYS/PFD",()=>{
    const page=cockpitHtml("fixture");
    for(const element of ["modelStock","f-c5","f-x7","OFFIZIELLE SUMME (LEDGER)","ops-state-start"])
      expect(page).toContain(element);
  });
});
