const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");
const { pwaReport, annotationMessage } = require("../asin-diagnostic");

function harness() {
  const elements = new Map();
  const storage = new Map();
  function element() {
    return { hidden: false, disabled: false, textContent: "", children: [],
      append(...args) { this.children.push(...args); },
      replaceChildren(...args) { this.children = args; },
      classList: { remove(){}, add(){}, toggle(){} } };
  }
  const context = vm.createContext({
    document: { getElementById(id){ if(!elements.has(id)) elements.set(id,element()); return elements.get(id); },
      querySelectorAll(){return []}, createElement:element },
    localStorage: { getItem:k=>storage.get(k) || null,setItem:(k,v)=>storage.set(k,v),removeItem:k=>storage.delete(k) },
    console, Date, Set, Map, URL, setTimeout, window: {}
  });
  const html=fs.readFileSync(path.join(__dirname,"../../index.html"),"utf8");
  const js=html.match(/<script>([\s\S]*?)<\/script>/)[1].replace("    init();","");
  vm.runInContext(js,context);
  return {context,elements,storage,run:code=>vm.runInContext(code,context)};
}

test("diagnostic annotation contains run identity and strips full deal data",()=>{
  const report={asin:"B0HNK24MBS",storage:{deal:{asin:"B0HNK24MBS",title:"10% off",unneeded:"x"},ordinaryDiscovery:null}};
  const compact=pwaReport(report,"123","2");
  assert.equal(compact.storage.deal.unneeded,undefined);
  assert.equal(compact.runId,"123");
  assert.equal(compact.runAttempt,"2");
  assert.ok(annotationMessage(compact).includes("10%25 off"));
});

test("PWA matches only the diagnostic with the generated request id",async()=>{
  const h=harness();
  h.context.runs=[
    {id:11,created_at:new Date().toISOString(),display_title:"ASIN Diagnostic B0HNK24MBS wrong"},
    {id:12,created_at:new Date().toISOString(),display_title:"ASIN Diagnostic B0HNK24MBS right"}
  ];
  h.run("listWorkflowRuns = async () => runs");
  const run=await h.run("waitForWorkflowRun({workflowFile:'asin-diagnostic.yml',knownRunIds:[],dispatchStartedAt:new Date().toISOString(),inputs:{asin:'B0HNK24MBS',request_id:'right'}})");
  assert.equal(run.id,12);
});

test("PWA renders and persists only a matching run report",async()=>{
  const h=harness();
  h.context.report={asin:"B0HNK24MBS",runId:"123",runAttempt:"1",checkedAt:new Date().toISOString(),
    historic:{reason:"no_historical_audit"},live:{product:{returned:true,title:"Example",rating:4.4,ratingAllowed:true},lightningOffers:{offers:[]}},storage:{},errors:[]};
  h.run("githubActionsRequest = async () => ({jobs:[{name:'diagnose',check_run_url:'https://api.github.com/repos/example/check-runs/456'}]})");
  h.context.fetch=async()=>({ok:true,json:async()=>[{title:"ASIN Diagnostic Result",message:JSON.stringify(h.context.report)}]});
  await h.run("loadDiagnosticReport({asin:'B0HNK24MBS',runId:123,runAttempt:1})");
  assert.equal(JSON.parse(h.storage.get("woodenRobot.lastDiagnostic.v1")).report.runId,"123");
  assert.ok(h.elements.get("diagnosticMessage").textContent.includes("Diagnostic results"));
  h.context.report.runId="999";
  await h.run("loadDiagnosticReport({asin:'B0HNK24MBS',runId:123,runAttempt:1})");
  assert.ok(h.elements.get("diagnosticMessage").textContent.includes("does not match"));
  assert.equal(h.elements.get("diagnosticReloadBtn").hidden,false);
  assert.equal(JSON.parse(h.storage.get("woodenRobot.lastDiagnostic.v1")).report.runId,"123");
});
