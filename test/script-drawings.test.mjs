// Direct Node tests of the actual worker/result boundary/primitive/chart lifecycle. No packages installed.
import assert from 'node:assert/strict';
import { sanitizeResult, coerceParam } from '../public/js/script-sanitize.js';
import { createDrawingApi, collectScriptNotices } from '../public/js/script-drawings-data.js';
import { ScriptDrawings } from '../public/js/script-drawings.js';
import { applyEntryVisibility } from '../public/js/entry-visibility.js';
let count = 0;
const ok = (name, fn) => { fn(); count++; console.log('  ok ' + name); };
let reply;
globalThis.self = { postMessage: (m) => { reply = m; } };
await import('../public/js/script-worker.js');
function run(code, inputs = {}, ctx = {}) {
  const data = Object.fromEntries(['time', 'open', 'high', 'low', 'close', 'volume'].map((k) => [k, Float64Array.from([0, 1, 2, 3].map((i) => k === 'time' ? 1700000000 + i * 300 : 100 + i))]));
  self.onmessage({ data: { id: 1, code, data, inputs, ctx: { tfSec: 300, ...ctx } } });
  if (reply.ok) reply.result = sanitizeResult(reply.result, { bars: 4 });
  return reply;
}
// Drawing scripts work with main's existing positional inputs; no separate settings API is needed.
const source = `indicator('Geometry', {overlay:true, shortName:'G'});
const color=input('Color','#abCDEF',{type:'color'});
const start=input('Start','09:30');
const rows=input('Rows','// comment\\n0930, blue, NY Open');
draw.box(0,104,1,99,{color,opacity:15});
draw.line(1,104,3,104,{color,width:2,style:'dashed'});
draw.text(3,104,{text:'ASIA.H',color,position:'below',fontSize:10});
draw.vline(2,{color,text:start,style:'dotted'});
draw.table([['Session','Range'],['ASIA','5.00']],{position:'bottomRight'});
notify('test','A local message');`;
let result;
ok('worker and page carry the complete bounded drawing API', () => {
  const r = run(source); assert.equal(r.ok, true, r.error); result = r.result;
  assert.deepEqual(result.drawings.map((d) => d.type), ['box','line','text','vline','table']);
  assert.equal(result.drawings[2].position, 'below'); assert.equal(result.plots.length, 0);
  assert.equal(result.notices[0].key, 'test');
});
ok('drawing-only scripts retain existing positional color/text declarations', () => {
  assert.deepEqual(result.inputs.map((p) => p.key), ['in0','in1','in2']);
  assert.deepEqual(result.inputs.map((p) => p.type), ['color','text','text']);
});
ok('existing positional overrides drive drawings without losing newlines', () => {
  const r = run(source, { in0: '#FF0000', in1: '23:59', in2: 'x\ny' });
  assert.equal(r.result.drawings[0].color, '#ff0000'); assert.equal(r.result.drawings[3].text, '23:59');
  assert.equal(coerceParam('x\ny', r.result.inputs[2]), 'x\ny');
});
ok('invalid native color overrides keep safe declared drawing defaults', () => {
  const r = run(source, { in0: 'red;background:url(x)' });
  assert.equal(r.result.drawings[0].color, '#abcdef'); assert.equal(r.result.drawings[3].text, '09:30');
});
ok('legacy key names and boolean/text/number defaults remain backward compatible', () => {
  const r = run(`indicator('Old'); input('Length',14); input('On',true); input('Mode','EMA',{options:['EMA','SMA']}); input('Text','notes'); plot(close);`);
  assert.deepEqual(r.result.inputs.map((p) => p.key), ['in0','in1','in2','in3']);
  assert.deepEqual(r.result.drawings, []); assert.deepEqual(r.result.notices, []);
});
ok('draw skips noninteger/out-of-range anchors and nonfinite prices', () => {
  const r = run(`draw.line(-1,1,2,1);draw.line(0,NaN,2,1);draw.text(4,1,{text:'X'});draw.text(1.5,2,{text:'X'});draw.box(3,2,1,1);`);
  assert.equal(r.ok, true); assert.equal(r.result.drawings.length, 0);
});
ok('all drawing objects share one 512 budget, no silent over-budget worker output', () => {
  assert.equal(run(`for(let i=0;i<512;i++)draw.line(0,1,3,1);`).result.drawings.length, 512);
  const r = run(`for(let i=0;i<513;i++)draw.line(0,1,3,1);`); assert.equal(r.ok, false); assert.match(r.error, /512/);
});
ok('table bounds and one-table limit enforced in worker and rechecked on page', () => {
  assert.equal(run(`draw.table(Array.from({length:25},()=>['x']));`).ok, false);
  assert.equal(run(`draw.table([Array(9).fill('x')]);`).ok, false);
  assert.equal(run(`draw.table([['x']]);draw.table([['y']]);`).ok, false);
  const r = sanitizeResult({drawings:[{type:'table',rows:[['x']]},{type:'table',rows:[['y']]},{type:'table',rows:[Array(9).fill('x')]}]}, {bars:4});
  assert.equal(r.drawings.length, 1);
});
ok('untrusted geometry is flat, colors/strokes/fonts/text/opacity independently sanitized', () => {
  const r = sanitizeResult({drawings:[{type:'text',i1:0,p1:1,text:'x'.repeat(100),fontSize:900,color:'url(x)',position:'<x>',align:'bad',extra:{}}, {type:'box',i1:0,i2:1,p1:2,p2:1,opacity:500,borderWidth:-5}]}, {bars:4});
  assert.equal(r.drawings[0].text.length, 40); assert.equal(r.drawings[0].fontSize, 24);
  assert.equal(r.drawings[0].color, '#4FA3F7'); assert.equal(r.drawings[0].position, 'right'); assert.ok(!('extra' in r.drawings[0]));
  assert.equal(r.drawings[1].opacity, 100); assert.equal(r.drawings[1].borderWidth, 0);
});
ok('drawing API is frozen and report-only calls skip even table validation/budgets', () => {
  const items = [], draw = createDrawingApi(4, items, () => '#000000', true);
  assert.equal(Object.isFrozen(draw), true);
  for (let i = 0; i < 1000; i++) { draw.table(Array(25).fill(Array(9).fill('x'))); draw.vline(0); }
  assert.deepEqual(items, []);
});
ok('worker and page independently bound notice counts and plain strings', () => {
  const r = run(`for(let i=0;i<20;i++)notify('k'.repeat(100),'t'.repeat(300));`);
  assert.equal(r.ok, true); assert.equal(r.result.notices.length, 20);
  assert.equal(r.result.notices[0].key.length, 80); assert.equal(r.result.notices[0].text.length, 200);
  const over = run(`for(let i=0;i<21;i++)notify('k','text');`);
  assert.equal(over.ok, false); assert.match(over.error, /20 notices/);
  const clean = sanitizeResult({notices:Array(30).fill({key:'x'.repeat(100),text:'y'.repeat(300),extra:{}})}, {bars:4});
  assert.equal(clean.notices.length, 20); assert.deepEqual(clean.notices[0], {key:'x'.repeat(80),text:'y'.repeat(200)});
});
ok('main color, size-zero markers and UTC binding coexist with drawing output', () => {
  const r = run(`indicator('Mixed',{overlay:true}); const c=input('Color','#000000',{type:'color'});
    if(!Object.isFrozen(time_utc) || time_utc[0]!==time[0]-3600)throw Error('UTC binding changed');
    plot(close,{color:c}); marker(i=>i===0,{size:0,text:'Text only',color:c});
    draw.text(0,close[0],{text:String(time_utc[0]),color:c});`, {in0:'#ABCDEF'}, {tzOffset:3600});
  assert.equal(r.ok, true, r.error); assert.equal(r.result.plots[0].color, '#abcdef');
  assert.equal(r.result.markers[0].size, 0); assert.equal(r.result.markers[0].text, 'Text only');
  assert.equal(r.result.drawings[0].text, '1699996400'); assert.equal(r.result.drawings[0].color, '#abcdef');
});
ok('noPlots suppresses new drawings/notices even when their normal budget would overflow', () => {
  const r = run(source+`for(let i=0;i<1000;i++){draw.line(0,1,3,1);notify('x','y');}`, {}, {noPlots:true});
  assert.equal(r.ok, true); assert.equal(r.result.drawings.length, 0); assert.equal(r.result.notices.length, 0);
});
ok('initial notices and same-bar reruns are suppressed; next live break emits once', () => {
  let state = collectScriptNotices(null, 'A', 1, [{key:'initial',text:'Past'}]); assert.equal(state.pending.length, 0);
  state = collectScriptNotices(state, 'A', 1, [{key:'initial',text:'Past'},{key:'new',text:'Live'}]); assert.equal(state.pending.length, 1);
  state = collectScriptNotices(state, 'A', 1, [{key:'new',text:'Live'}]); assert.equal(state.pending.length, 0);
  state = collectScriptNotices(state, 'A', 2, [{key:'new',text:'New bar'}]); assert.equal(state.pending.length, 1);
});
ok('symbol/TF/settings/source/history/restart scopes and hidden/replay do not replay notices', () => {
  let state = collectScriptNotices(null, 'A', 1, []);
  state = collectScriptNotices(state, 'A', 1, [{key:'hidden',text:'Hidden'}], true); assert.equal(state.pending.length, 0);
  state = collectScriptNotices(state, 'A', 1, [{key:'hidden',text:'Hidden'}]); assert.equal(state.pending.length, 0);
  state = collectScriptNotices(state, 'B', 1, [{key:'new',text:'New scope'}]); assert.equal(state.pending.length, 0);
});
ok('notice strings/counts and dedupe memory are bounded', () => {
  let state = collectScriptNotices(null, 'A', 1, []);
  for(let i=0;i<500;i++) state = collectScriptNotices(state, 'A', i, [{key:'x'.repeat(100),text:'y'.repeat(500)}]);
  assert.equal(state.seen.size, 256); assert.equal(state.pending[0].key.length, 80); assert.equal(state.pending[0].text.length, 200);
});

const calls = [], stack = [];
const ctx = { save(){ stack.push({font:this.font,textBaseline:this.textBaseline,textAlign:this.textAlign}); }, restore(){Object.assign(this, stack.pop());},
  beginPath(){}, rect(...args){calls.push(['rect',...args]);}, clip(){}, moveTo(...a){calls.push(['move',...a]);},lineTo(...a){calls.push(['line',...a]);},stroke(){},setLineDash(){},
  fillRect(...a){calls.push(['box',...a]);},strokeRect(){},measureText(t){return {width:t.length*6};},
  fillText(t,x,y){calls.push(['text',t,x,y,this.font,this.textBaseline,this.textAlign]);} };
const target = {useMediaCoordinateSpace(fn){fn({context:ctx,mediaSize:{width:600,height:400}});}};
let dx=0,dy=0, requests=0;
const chart = { timeScale: () => ({timeToCoordinate:(t)=>t+dx,options:()=>({barSpacing:10})}) };
const series = {priceToCoordinate:(p)=>400-p+dy};
let data = [
 {type:'box',t1:10,t2:20,p1:300,p2:250,color:'#f00',opacity:15,borderWidth:1},
 {type:'line',t1:10,t2:20,p1:300,p2:300,color:'#f00',width:1,style:'solid'},
 {type:'text',t1:20,p1:300,text:'Broken.H',color:'#f00',fontSize:10,position:'below',align:'left'},
 {type:'text',t1:20,p1:250,text:'Live.L',color:'#f00',fontSize:10,position:'above',align:'right'},
];
const prim = new ScriptDrawings(()=>data);
prim.attached({chart,series,requestUpdate:()=>requests++});
ok('two real pane views split boxes below candles and lines/text above', () => {
  assert.deepEqual(prim.paneViews().map(v=>v.zOrder()), ['bottom','top']);
  prim.paneViews()[0].renderer().draw(target); assert.equal(calls.filter(c=>c[0]==='box').length,1); assert.equal(calls.filter(c=>c[0]==='text').length,0);
  assert.deepEqual(calls.find(c=>c[0]==='box').slice(1), [5,100,20,50]);
});
ok('broken endpoint text has TOP baseline exactly price-coordinate +4px and tiny10 font', () => {
  calls.length=0; prim.paneViews()[1].renderer().draw(target);
  assert.deepEqual(calls.find(c=>c[1]==='Broken.H'), ['text','Broken.H',26,104,'10px sans-serif','top','left']);
  assert.deepEqual(calls.find(c=>c[1]==='Live.L'), ['text','Live.L',14,146,'10px sans-serif','bottom','right']);
});
ok('pan/price-scale movement reprojects anchors rather than caching pixels', () => {
  dx=30;dy=20;calls.length=0;prim.draw(target,'top');
  assert.deepEqual(calls.find(c=>c[1]==='Broken.H').slice(2,4),[56,124]);
});
ok('off-screen time/price text is skipped, never pinned to top/right/bottom edges', () => {
  dx=600;calls.length=0;prim.draw(target,'top');assert.equal(calls.filter(c=>c[0]==='text').length,0);
  dx=0;dy=900;calls.length=0;prim.draw(target,'top');assert.equal(calls.filter(c=>c[0]==='text').length,0);dy=0;
});
ok('hidden primitive requests an update and draws nothing, detach severs chart references', () => {
  prim.setHidden(true);calls.length=0;prim.draw(target,'top');assert.equal(calls.length,0);assert.ok(requests>0);
  prim.setHidden(false);prim.detached();assert.equal(prim.chart,null);assert.equal(prim.series,null);
});
ok('table and geometry provide no autoscale/axis/series interfaces or synthetic OHLC', () => {
  assert.equal(typeof prim.autoscaleInfo, 'undefined');assert.equal(typeof prim.priceAxisViews,'undefined');
  assert.equal(typeof prim.timeAxisViews,'undefined');
});

globalThis.window = new EventTarget();
const { ChartView } = await import('../public/js/chart-view.js');
const view = Object.create(ChartView.prototype);
let attached=0,detached=0;
view.main={attachPrimitive(p){attached++;p.attached({chart,series,requestUpdate:()=>{}});},detachPrimitive(p){detached++;p.detached();}};
const entry={def:{overlay:true},inst:{},series:[]};
ok('chart binds index geometry to actual run times and only to main series, reuses one primitive', () => {
  view.applyScriptDrawings(entry,result.drawings,[10,20,30,40]);
  assert.equal(attached,1);assert.equal(entry.drawData[1].t1,20);assert.equal(entry.drawData[1].t2,40);
  view.applyScriptDrawings(entry,result.drawings,[100,200,300,400]);assert.equal(attached,1);assert.equal(entry.drawData[1].t2,400);
});
ok('eye/focus visibility includes drawing-only entries with no plots', () => {
  entry.inst.hidden=true;applyEntryVisibility(entry);assert.equal(entry.drawPrim.hidden,true);
  delete entry.inst.hidden;applyEntryVisibility(entry);assert.equal(entry.drawPrim.hidden,false);
  entry.offChart=true;applyEntryVisibility(entry);assert.equal(entry.drawPrim.hidden,true);entry.offChart=false;
});
ok('empty worker result detaches all old geometry; missing subplot never attaches to wrong pane', () => {
  view.applyScriptDrawings(entry,[],[1,2,3,4]);assert.equal(detached,1);assert.equal(entry.drawPrim,null);assert.deepEqual(entry.drawData,[]);
  entry.def.overlay=false;view.applyScriptDrawings(entry,result.drawings,[1,2,3,4]);assert.equal(attached,1);
});
ok('removal/rebuild clears drawing primitives and dedupe state without touching main series', () => {
  entry.def.overlay=true;view.applyScriptDrawings(entry,result.drawings,[1,2,3,4]);entry.noticeState={seen:new Set(['x'])};
  view.removeEntrySeries(entry);assert.equal(entry.drawPrim,null);assert.equal(entry.noticeState,null);assert.equal(detached,2);
});
ok('actual result application exposes only declared old inputs and no generated plot settings', () => {
  const v = Object.create(ChartView.prototype), applied = {inst:{id:'draw',params:{in0:'#ABCDEF'}},series:[]};
  v.chart = {panes:()=>[]}; v.main = view.main; v.state = {}; v.hooks = {};
  v.buildLegend = () => {}; v.updateLegend = () => {};
  v.applyScriptResult(applied, result, [10,20,30,40]);
  assert.deepEqual(applied.def.plots, []); // No synthetic plot means no generated plot-color controls.
  assert.deepEqual(applied.def.params.map((p)=>[p.key,p.type]), [['in0','color'],['in1','text'],['in2','text']]);
  assert.equal(applied.inst.params.in0, '#abcdef');
  assert.equal(applied.drawTarget, v.main); assert.equal(applied.drawData.length, 5);
  v.applyScriptResult(applied, sanitizeResult({meta:{name:'Now empty',overlay:true}}, {bars:4}), [10,20,30,40]);
  assert.equal(applied.drawPrim, null); assert.deepEqual(applied.drawData, []);
});
ok('real reset rendering clears geometry and notice state before scheduling new worker output', () => {
  const v = Object.create(ChartView.prototype), e = {script:true,def:{overlay:true},inst:{},series:[]};
  v.main = view.main; v.applyScriptDrawings(e, result.drawings, [10,20,30,40]);
  e.noticeState = {scope:'old',seen:new Set(['old'])}; v.live = new Map([['draw',e]]);
  v.dataGen = 1; v.state = {chartType:'candles',tf:'1h'}; v.bars = [];
  v.main = {...view.main, setData:()=>{}}; v.compareEntries = new Map();
  v.computeAndSet = (entry) => {assert.equal(entry.drawPrim, null); assert.equal(entry.noticeState, null);};
  v.drawings = {setBars:()=>{}}; v.chart = {applyOptions:()=>{}};
  for (const method of ['updateLegend','applyPaperMarkers','updateQuickTrade','updateToLatest']) v[method] = () => {};
  v.renderAll(true); assert.equal(v.dataGen, 2); assert.deepEqual(e.drawData, []);
});
// Import the real method and result application, rather than extracting source into a new env.
// Only the engine reply/store and chart/legend collaborators are stand-ins; no saved profile is read.
const { engine, scriptStore } = await import('../public/js/scripts.js');
const runner = engine(), previousRun = runner.run, previousGet = scriptStore.get;
try {
  const v = Object.create(ChartView.prototype), emitted = [];
  const e = {inst:{id:'legacy',scriptId:'local',params:{}},series:[]};
  v.live = new Map([['legacy',e]]); v.state = {symbol:'SAMPLE',tf:'1h'}; v.meta = {tzOffset:0};
  v.bars = [{time:1700000000,open:1,high:2,low:0,close:1,volume:1}];
  v.chart = {panes:()=>[]}; v.main = view.main; v.hooks = {onScriptNotice:(_,notice)=>emitted.push(notice)};
  v.buildLegend = () => {}; v.updateLegend = () => {};
  const {drawings,notices,...legacy} = sanitizeResult({meta:{name:'Legacy',overlay:true}}, {bars:1});
  let output = legacy;
  runner.run = () => Promise.resolve(output);
  scriptStore.get = () => ({code:"indicator('Legacy',{overlay:true});",name:'Legacy'});
  const rerun = async () => {
    v.runScript(e, true);
    await new Promise((resolve)=>setImmediate(resolve)); // Drain then/catch/finally, not a timing sleep.
    assert.equal(e.running, false); assert.equal(e.error, null);
  };
  await rerun(); assert.equal(e.noticeState, null); assert.deepEqual(emitted, []);
  e.noticeState = {scope:'stale',seen:new Set(['old']),pending:[{key:'old',text:'Old'}]};
  await rerun(); assert.equal(e.noticeState, null); assert.deepEqual(emitted, []);
  output = {...legacy,notices:[]}; await rerun(); assert.deepEqual(e.noticeState.pending, []);
  output = {...legacy,notices:[{key:'live',text:'New live event'}]};
  await rerun(); assert.deepEqual(emitted, [{key:'live',text:'New live event'}]);
  await rerun(); assert.equal(emitted.length, 1);
  output = {...legacy,notices:'not an extension'}; await rerun(); assert.equal(e.noticeState, null);
  count++; console.log('  ok real ChartView.runScript accepts legacy results and keeps notice opt-in/dedupe explicit');
} finally {
  runner.run = previousRun; scriptStore.get = previousGet;
}
ok('replay newBars clears series, drawings, overflow and notices without resetting the view', () => {
  const v = Object.create(ChartView.prototype), cleared = [];
  const e = {script:true,def:{overlay:true},inst:{},series:[{api:{setData:(data)=>cleared.push(data)}}]};
  v.main = {...view.main, setData:()=>{}};
  v.applyScriptDrawings(e, result.drawings, [10,20,30,40]);
  const oldPrimitive = e.drawPrim;
  let overflowRemoved = 0;
  oldPrimitive.textOverflow.element = {remove:()=>overflowRemoved++};
  oldPrimitive.textLayout = [{status:'overflow'}];
  e.noticeState = {scope:'old',seen:new Set(['old'])};
  v.live = new Map([['draw',e]]); v.dataGen = 7;
  v.state = {chartType:'candles',tf:'1h'}; v.bars = [{time:10}];
  v.mainPoint = () => ({time:10,value:1}); v.compareEntries = new Map();
  v.drawings = {setBars:()=>{}}; v.chart = {applyOptions:()=>{}};
  for (const method of ['updateLegend','applyPaperMarkers','updateQuickTrade','updateToLatest']) v[method] = () => {};
  v.resetView = () => assert.fail('replay must retain the current view');
  let computed = 0;
  v.computeAndSet = (entry) => {
    computed++;
    assert.equal(v.dataGen, 8); assert.deepEqual(cleared, [[]]);
    assert.equal(entry.drawPrim, null); assert.equal(entry.noticeState, null);
    assert.deepEqual(entry.drawData, []); assert.equal(oldPrimitive.chart, null);
    assert.deepEqual(oldPrimitive.textLayout, []); assert.equal(oldPrimitive.textOverflow.element, null);
    assert.equal(overflowRemoved, 1);
  };
  v.renderAll(false, true); assert.equal(computed, 1);
});

// A pending pre-replay worker reply must not repopulate the cleared geometry or emit a stale toast.
try {
  const v = Object.create(ChartView.prototype), emitted = [], pending = [];
  const e = {script:true,inst:{id:'replay',scriptId:'local',params:{}},series:[]};
  v.live = new Map([['replay',e]]); v.state = {symbol:'SAMPLE',tf:'1h',chartType:'candles'};
  v.meta = {tzOffset:0}; v.dataGen = 1;
  v.bars = [10,20].map((time)=>({time,open:1,high:2,low:0,close:1,volume:1}));
  v.chart = {panes:()=>[],applyOptions:()=>{}}; v.main = {...view.main,setData:()=>{}};
  v.compareEntries = new Map(); v.drawings = {setBars:()=>{}};
  v.hooks = {onScriptNotice:(_,notice)=>emitted.push(notice)};
  for (const method of ['buildLegend','updateLegend','applyPaperMarkers','updateQuickTrade','updateToLatest']) v[method] = () => {};
  v.resetView = () => assert.fail('replay must retain the current view');
  runner.run = () => new Promise((resolve)=>pending.push(resolve));
  scriptStore.get = () => ({code:"indicator('Replay',{overlay:true});",name:'Replay'});
  const output = (label) => sanitizeResult({meta:{name:'Replay',overlay:true},
    drawings:[{type:'text',i1:0,p1:1,text:label}],notices:[{key:label,text:label}]}, {bars:1});
  v.applyScriptResult(e, output('initial'), [10,20]);
  e.noticeState = {scope:'old',seen:new Set(),pending:[]};
  v.runScript(e, true); assert.equal(pending.length, 1);
  v.replay = {idx:0}; v.bars = v.bars.slice(0,1);
  v.renderAll(false, true);
  assert.equal(v.dataGen, 2); assert.equal(e.drawPrim, null); assert.equal(e.noticeState, null);
  e.lastRun = -Infinity; // Allow the coalesced rerun immediately, without a timing sleep.
  pending[0](output('stale'));
  await new Promise((resolve)=>setImmediate(resolve));
  assert.equal(pending.length, 2); assert.equal(e.drawPrim, null);
  assert.equal(e.noticeState, null); assert.deepEqual(emitted, []);
  pending[1](output('current'));
  await new Promise((resolve)=>setImmediate(resolve));
  assert.equal(e.running, false); assert.equal(e.error, null);
  assert.equal(e.drawData.length, 1); assert.equal(e.drawData[0].text, 'current');
  assert.equal(e.drawData[0].t1, 10); assert.deepEqual(emitted, []);
  assert.deepEqual(e.noticeState.pending, []);
  count++; console.log('  ok real replay generation rejects pending old drawings/notices and accepts the current result');
} finally {
  runner.run = previousRun; scriptStore.get = previousGet;
}
console.log(`\n${count} script drawing checks passed`);
