import {it,expect} from "vitest";
import {activity,hermesOrigin} from "../src/osca/agent-activity.js";
import {cockpitFrame} from "../src/osca/cockpit.js";

const ps="61057 56947 node node\n35636 1 python /runtime/hermes-home/tools/python\n2324 1 node node";
const cwd="p61057\nfcwd\nn/private/tmp/claude-501/s/123/scratchpad/home-end/runs/test/work";
const socket="p61057\nf14\nn127.0.0.1:58348->127.0.0.1:11435";
const sample=activity(ps,"61057 pi  ",cwd,socket+"\np35636\nn127.0.0.1:55555->127.0.0.1:18081","CRON");
const row={state:"writing",model:"model",active:1,inputRate:null,outputRate:20,context:null,contextBasis:null} as const;
const frame=()=>cockpitFrame({sensors:null,llm:null,orca:null,activity:sample,status:{snapshot:{hermes:{value:{state:"working"}}}},
 modelInstances:[{...row,id:"inkling",engine:"inkling"},{...row,id:"strata-18081",engine:"strata"}]});
it("separates detached Claude Pi from concurrent Hermes cron without exposing identifiers",()=>{
 const f=frame();
 expect(f.agents).toMatchObject({pi:{working:1,lamp:"active"},orca:{lamp:"off"},claudeBackground:true,claude:{lamp:"active"},hermesOrigin:"CRON",owners:{inkling:"Claude → Pi","strata-18081":"Hermes · CRON"}});
 expect(JSON.stringify(f)).not.toMatch(/61057|scratchpad|35636|55555/);
});
it("ignores polling and does not infer generation from connections",()=>{
 expect(activity(ps,"","","p2324\nn127.0.0.1:56789->127.0.0.1:11435",null).clients).toEqual([]);
 const f=cockpitFrame({sensors:null,llm:null,orca:null,activity:sample,status:null,modelInstances:[{...row,id:"inkling",engine:"inkling",state:"idle"}]});
 expect(f.agents.pi?.working).toBe(0);
 expect(f.agents.owners).toEqual({});
});
it("expires and closes cron evidence and distinguishes direct turns",()=>{
 const now=new Date(2026,11,23,19,28).getTime();
 const prefix="2026-12-23 19:27:00,000 INFO [local-a] agent.";
 const log=prefix+"turn_context: conversation turn: session=a platform=cron history=0";
 expect(hermesOrigin(log,now)).toBe("CRON");
 expect(hermesOrigin(log.replace("cron","desktop"),now)).toBe("DIREKT");
 expect(hermesOrigin(log,now+600000)).toBeNull();
 expect(hermesOrigin(log+"\n"+prefix+"conversation_loop: Turn ended: reason=stop",now)).toBeNull();
});
