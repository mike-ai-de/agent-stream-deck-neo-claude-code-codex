// Antigravity (Google AI Pro) usage quota for the Flight Deck.
// Two strictly separated model groups — "Gemini Models" and "Claude and GPT models" — each with a
// five-hour limit and a weekly limit, a remaining percentage and a reset time. These groups are
// Antigravity plan quota and stay separate from the direct Claude Code and Codex quota.
//
// Authorized data source: the official Antigravity CLI (agy, v1.5.22+) via `agy usage --json`,
// the documented script interface (antigravity.google/docs/cli/commands/usage). The readout runs
// against the CLI session that already exists on this machine: no credential files are read, no
// protection mechanisms are bypassed and no (paid) models are invoked. The command is unavailable
// when the CLI is signed in with a Gemini API key — then the adapter reports "unbekannt".
//
// Output handling is tolerant: the documented tab-separated text rows are the primary format, a
// JSON envelope or row array is accepted as well. Unreadable, missing or stale output never becomes
// a value: the quota stays UNAVAILABLE ("unbekannt") and no live number is ever invented.
import type {Quota,QuotaWindow} from "./model.js";
import {agySanitize,agyUsageRpc} from "./io.js";
import {percent} from "./quota.js";

export interface AgyQuotaPair{gemini:Quota;claudeGpt:Quota}
export const AGY_SOURCE_GEMINI="Antigravity CLI · Gemini Models";
export const AGY_SOURCE_CLAUDE_GPT="Antigravity CLI · Claude and GPT models";

type Group="gemini"|"claudeGpt";
type Window="5h"|"7d";
interface Row{group:Group;window:Window;remaining:number|null;reset:number|null}

// Group names as printed by the CLI ("Gemini Models", "Claude and GPT models"). An unknown group
// is skipped, never merged into another group.
function groupOf(name:unknown):Group|null{
 const n=String(name??"").toLowerCase();
 if(n.includes("gemini"))return "gemini";
 if(n.includes("claude")||n.includes("gpt"))return "claudeGpt";
 return null;
}
function windowOf(name:unknown):Window|null{
 const l=String(name??"").toLowerCase();
 if(l.includes("week")||/\b7\s*d\b/.test(l))return "7d";
 if(l.includes("five")||l.includes("hour")||/\b5\s*h\b/.test(l))return "5h";
 return null;
}
// Text rows carry "81%" (a percentage is required there — a bare count must not become a percent).
// JSON values accept a number within 0..100 or a percent string; anything else stays unknown.
function remainingOf(value:unknown):number|null{
 if(typeof value==="number")return Number.isFinite(value)&&value>=0&&value<=100?percent(value):null;
 const m=/^\s*(\d+(?:[.,]\d+)?)\s*%\s*$/.exec(String(value??""));
 return m?percent(Number(m[1].replace(",","."))):null;
}
// ISO timestamps as in the text rows; epoch seconds/milliseconds are accepted from JSON shapes.
function resetOf(value:unknown):number|null{
 if(typeof value==="number"&&Number.isFinite(value)&&value>0)return value<1e12?value*1000:value;
 const n=typeof value==="string"?Date.parse(value):NaN;
 return Number.isFinite(n)?n:null;
}

function assemble(rows:Row[],at:number):AgyQuotaPair|null{
 if(!rows.length)return null;
 const picked:Record<Group,Row[]>={gemini:[],claudeGpt:[]};
 for(const r of rows)if(!picked[r.group].some(x=>x.window===r.window))picked[r.group].push(r);
 const group=(name:Group,source:string):Quota=>{
  const rowsHere=picked[name];
  const windows:QuotaWindow[]=(["5h","7d"] as const).map(label=>{
   const r=rowsHere.find(x=>x.window===label);
   return {label,remaining:r?r.remaining:null,reset:r?r.reset:null};
  });
  const measured=windows.some(w=>w.remaining!==null);
  return {windows,measuredAt:measured?at:0,error:measured?null:"UNAVAILABLE",source};
 };
 return {gemini:group("gemini",AGY_SOURCE_GEMINI),claudeGpt:group("claudeGpt",AGY_SOURCE_CLAUDE_GPT)};
}

// Documented real-world text format, one row per limit, tab-separated:
//   Gemini Models <TAB> Weekly Limit Remaining <TAB> 81% <TAB> 2026-12-13T05:29:58Z
// The reset column is optional. Runs separated by two or more spaces are accepted as a fallback.
export function parseAgyUsageText(text:string,at=Date.now()):AgyQuotaPair|null{
 const rows:Row[]=[];
 const push=(cells:string[])=>{
  if(cells.length<3)return;
  const group=groupOf(cells[0]),win=windowOf(cells[1]);
  if(!group||!win)return;
  rows.push({group,window:win,remaining:remainingOf(cells[2]),reset:resetOf(cells[3])});
 };
 for(const line of String(text).split(/\r?\n/)){
  const cells=line.split("\t");
  if(cells.length>=3)push(cells);
  else{const wide=line.split(/\s{2,}/);if(wide.length>=3)push(wide);}
 }
 return assemble(rows,at);
}

// `agy usage --json` has no published schema. Accept the plausible shapes without guessing values:
// a text report inside a JSON envelope (headless print mode wraps slash-command reports), or an
// array of row objects with the usual field-name variants.
export function parseAgyUsageJson(body:unknown,at=Date.now()):AgyQuotaPair|null{
 if(typeof body==="string")return parseAgyUsageText(body,at);
 if(Array.isArray(body))return rowsFromObjects(body,at);
 if(body&&typeof body==="object"){
  const b=body as Record<string,unknown>;
  for(const key of ["response","text","output","result","report","stdout","message"]){
   if(typeof b[key]==="string"){const r=parseAgyUsageText(b[key] as string,at);if(r)return r;}
  }
  for(const key of ["quotas","limits","rows","usage","groups","data"]){
   if(Array.isArray(b[key])){const r=rowsFromObjects(b[key] as unknown[],at);if(r)return r;}
  }
 }
 return null;
}

function rowsFromObjects(list:unknown[],at:number):AgyQuotaPair|null{
 const pick=(o:Record<string,unknown>,names:string[]):unknown=>{for(const n of names){const v=o[n];if(v!==undefined&&v!==null)return v;}return undefined;};
 const rows:Row[]=[];
 for(const item of list){
  if(!item||typeof item!=="object")continue;
  const o=item as Record<string,unknown>;
  const group=groupOf(pick(o,["group","model_group","modelGroup","group_name","groupName","name"]));
  const win=windowOf(pick(o,["window","limit","limit_name","limitName","window_name","windowName","type"]));
  if(!group||!win)continue;
  rows.push({group,window:win,
   remaining:remainingOf(pick(o,["remaining","remaining_percent","remainingPercent","percent","value","left"])),
   reset:resetOf(pick(o,["reset","resets_at","resetAt","reset_at","resetsAt","refreshes_at","refreshed_at"]))});
 }
 return assemble(rows,at);
}

// One CLI call per poll. On any failure (CLI missing, not signed in, unreadable output) the error
// reason is carried sanitized; the dashboard poller keeps the previous value or the empty quota.
export async function readAgyQuota(executable:string,at=Date.now()):Promise<AgyQuotaPair>{
 const {out,err}=await agyUsageRpc(executable);
 const head=out.trim();
 let parsed:AgyQuotaPair|null=null;
 if(head.startsWith("{")||head.startsWith("[")){
  try{parsed=parseAgyUsageJson(JSON.parse(head),at);}catch{parsed=null;}
 }
 if(!parsed)parsed=parseAgyUsageText(out,at);
 if(parsed)return parsed;
 throw new Error(agySanitize(err)||"AGY USAGE UNREADABLE");
}