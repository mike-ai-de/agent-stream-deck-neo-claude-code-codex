import {it,expect} from "vitest";
import {runInNewContext} from "node:vm";
import {widgetScript} from "../src/osca/widget.js";
import {CockpitHub} from "../src/osca/cockpit.js";

async function render(family:string,legacy=false){
 const frame=new CockpitHub({sensorsBin:"",upstream:""}).frame();
 const labels:string[]=[];
 const agents=legacy?{...frame.agents,pi:undefined,agy:undefined}:{
  ...frame.agents,agy:{lamp:"active"},pi:{lamp:"active"},orca:{lamp:"idle"},
  claude:{lamp:"active"},claudeBackground:true,hermes:{lamp:"active"},hermesOrigin:"CRON",
  owners:{inkling:"Claude → Pi",q:"Hermes · CRON"}};
 const data={...frame,agents,modelInstances:[
  {id:"q",engine:"strata",model:"qwen4-35b",state:"reading"},
  {id:"inkling",engine:"inkling",model:"inkling-2-mini",state:"writing",outputRate:21}]};
 class Stack {
  addText(s:string){labels.push(s);return {};}
  addStack(){return this;}
  addSpacer(){} centerAlignContent(){} setPadding(){}
  addImage(){return {centerAlignImage(){}};}
 }
 let done=false;
 await runInNewContext(`(async()=>{${widgetScript("http://osca.test")}})()`,{
  config:{widgetFamily:family,runsInWidget:true},args:{widgetParameter:"tps"},
  Request:class{async loadJSON(){return data;}},ListWidget:Stack,
  Color:class{static white(){return {};}},
  Font:{boldMonospacedSystemFont(){},heavySystemFont(){},semiboldSystemFont(){}},
  DrawContext:class{
   addPath(){} setFillColor(){} fillPath(){} getImage(){} setStrokeColor(){} setLineWidth(){}
   strokePath(){} setTextAlignedCenter(){} setTextColor(){} setFont(){} drawTextInRect(s:string){labels.push(s);}
  },
  Path:class{addRoundedRect(){} move(){} addLine(){}},Rect:class{},Size:class{},Point:class{},
  Script:{setWidget(){},complete(){done=true;}}
 });
 expect(done).toBe(true);
 return labels;
}
it.each(["small","medium","large","accessoryRectangular"])("shows separate Pi, AGY, Orca and background work in %s",async family=>{
 const labels=await render(family);
 expect(labels).toEqual(expect.arrayContaining(["●P","●A","○O"]));
 expect(labels.join(" ")).toMatch(/BG→P/);
 expect(labels.join(" ")).toContain("CRON");
 if(family==="medium"||family==="large"){
  expect(labels.join(" ")).toContain("Inkling Claude BG→Pi");
  expect(labels).toContain("21.0 T/S");
 }
});
it("keeps circular gauges and inline activity",async()=>{
 expect(await render("accessoryCircular")).toContain("21");
 expect((await render("accessoryInline"))[0]).toContain("CAHP");
});
it("shows missing agents as unknown on older frames",async()=>{
 expect(await render("small",true)).toEqual(expect.arrayContaining(["?A","?P"]));
});
