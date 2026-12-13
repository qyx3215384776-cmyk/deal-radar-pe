// 泄漏测试：证明"无未来函数"
//   用法：node tests/leakage_test.js
// 对多个时点 t，比较三组引擎在 t 时刻的全部输出：
//   A. 全量数据
//   B. 截断数据：删掉 t 之后的观测、事件（含投行、交割）、市场数据与生成器隐变量
//   C. 扰动数据：保留数组长度，但把 t 之后的观测全部随机化，并插入虚假的未来事件
// 若引擎在任何地方读取了未来信息，B 或 C 的输出就会与 A 不同。
const path=require('path');
const DR=require(path.join(__dirname,'..','app.js'));
const M=require(path.join(__dirname,'..','model.js'));

const N=220, data=DR.buildData(42,N), graph=DR.buildGraph(data.companies,7);
const clone=o=>JSON.parse(JSON.stringify(o));

function truncate(d,t){const x=clone(d);
  x.companies.forEach(c=>{delete c._latent;for(const k in c.series)if(c.series[k])c.series[k]=c.series[k].slice(0,t+1);c.events=c.events.filter(e=>e.month<=t);});
  for(const s in x.market.mult)x.market.mult[s]=x.market.mult[s].slice(0,t+1);
  return x;}
function perturb(d,t,seed){const R=DR.makeRng(seed),x=clone(d);
  x.companies.forEach(c=>{delete c._latent;
    for(const k in c.series){const a=c.series[k];if(!a)continue;for(let m=t+1;m<a.length;m++)a[m]=k==='margin'?R.rand()*0.4:Math.round(1+R.rand()*5000);}
    c.events=c.events.filter(e=>e.month<=t);
    if(R.chance(0.5))c.events.push({type:'banker',month:t+1+R.randint(0,3),bank:'Fake Bank'});
    if(R.chance(0.5))c.events.push({type:'deal',month:t+1+R.randint(0,8),process:'auction',buyer:'Fake Capital',buyerType:'sponsor'});
    if(R.chance(0.3))c.events.push({type:'cfo',month:t+1,name:'Fake CFO',from:'未来'});});
  for(const s in x.market.mult){const a=x.market.mult[s];for(let m=t+1;m<a.length;m++)a[m]=Math.round((5+R.rand()*20)*10)/10;}
  return x;}

function outputs(E,t){
  const fp=v=>v==null?null:Number(v.toFixed(9));
  const L=E.learned(t),ws=[E.EXPERT_W];if(L.ok)ws.push(L.w);
  const o={learned:L.ok?Object.values(L.beta).map(fp):null,ranks:[]};
  for(const w of ws){const R=E.ranked(t,w);
    o.ranks.push({cal:[R.cal.n,R.cal.pos,fp(R.cal.a),fp(R.cal.b)],items:R.items.map(x=>{
      const ex=E.explain(x),an=E.analog(x),lb=E.lbo(E.lboDefaults(x.r)),mm=E.memo(x),pr=E.pricing(x.r),eq=E.equityCompare(x.r);
      return [x.r.id,fp(x.score),fp(x.p),x.rec,x.reason,fp(x.r.attr),fp(x.r.coverage),x.r.state,fp(x.r.ebitda),
        ex.ev.map(e=>e.label+'@'+e.ago).join(';'),ex.risks.join(';'),an?an.co.id+':'+fp(an.sim):null,fp(lb.irr),fp(lb.moic),
        fp(x.propOpp),fp(pr.fairA),fp(pr.fairP),fp(pr.propChance),fp(mm.price.maxEntry),mm.whyNow.join(';'),mm.thesis.join(';'),mm.next.join(';'),
        mm.levers.map(l=>l.name+':'+fp(l.dE)).join(';'),fp(mm.scen.down.irr),fp(mm.scen.up.irr),
        // 股权投资回报情景（少数股权）：三情景 IRR / MOIC / 投资额 / 退出股权价值，以及"去杠杆仍控股"的中间情景
        ...['down','base','up'].flatMap(k=>{const o=eq.eq[k];return o.ok?[fp(o.irr),fp(o.moic),fp(o.inv),fp(o.EqV1)]:['n/a'];}),fp(eq.noDebt.irr),fp(eq.eqUnlev.irr),fp(eq.p.debt)];})});}
  o.events=E.eventsAt(t).map(z=>z.co.id+':'+z.e.type+'@'+z.ago);
  return JSON.stringify(o);
}

let fail=0;
const full=M.createEngine(data,graph);
for(const t of [12,16,20,24,30,36,42,47]){
  const a=outputs(full,t),b=outputs(M.createEngine(truncate(data,t),graph),t),c=outputs(M.createEngine(perturb(data,t,1000+t),graph),t);
  if(!(a===b&&a===c))fail++;
  console.log(`t=${String(t).padStart(2)}  截断 ${a===b?'✓':'✗'}  扰动 ${a===c?'✓':'✗'}  (${(a.length/1024).toFixed(0)} KB 输出比对)`);
}
const bad=outputs(full,30)!==outputs(M.createEngine(perturb(data,29,77),graph),30);
console.log(`反向对照（扰动第 30 月本身的数据，输出应改变）：${bad?'✓ 能检出':'✗ 未检出'}`);if(!bad)fail++;
const d2=DR.buildData(42,N);const same=outputs(M.createEngine(d2,DR.buildGraph(d2.companies,7)),47)===outputs(full,47);
console.log(`确定性（同种子重建）：${same?'✓':'✗'}`);if(!same)fail++;

const bt=full.backtest(),pc=v=>(v*100).toFixed(1)+'%';
console.log(`\n回测摘要（cursors ${bt.cursors[0]}–${bt.cursors[bt.cursors.length-1]}，H=${bt.H}）  基准 ${pc(bt.base)}  样本 ${bt.totN}  正例 ${bt.totP}`);
bt.models.forEach(m=>console.log(`  AUC ${m.mean.toFixed(3)} ± ${(1.96*m.se).toFixed(3)}  ${m.name}`));
for(const k in bt.prec){const p=bt.prec[k];console.log(`  P@10% ${k}: ${pc(p.p)} [${pc(p.ci[0])}, ${pc(p.ci[1])}] lift ${p.lift.toFixed(2)}x`);}
console.log(`  学习 vs 专家（配对 ${bt.paired.n}）：${bt.paired.learned?.toFixed(3)} vs ${bt.paired.expert?.toFixed(3)}`);
console.log(`  抢先捕获 ${bt.recall.caught}/${bt.recall.eligible} = ${pc(bt.recall.rate)}  中位提前 ${bt.recall.medianLead} 月  独家 ${pc(bt.recall.byProc.proprietary.rate)}(n=${bt.recall.byProc.proprietary.n})  拍卖 ${pc(bt.recall.byProc.auction.rate)}(n=${bt.recall.byProc.auction.n})`);
console.log(`  Brier skill ${bt.calibration.bss?.toFixed(3)}  bins ${bt.calibration.bins.map(b=>`${(b.p*100).toFixed(0)}→${(b.y*100).toFixed(0)}`).join(' ')}`);
console.log(`  IC ${bt.ic.map(x=>`${x.key} ${x.mean.toFixed(3)}(t=${x.t.toFixed(1)})`).join(' | ')}`);
console.log(`  股东类型 lift ${Object.entries(bt.owner).map(([k,g])=>`${k} ${g.lift.toFixed(2)}x(top ${g.top}/${g.all})`).join(' | ')}`);
console.log(`  成交溢价 独家 ${bt.pricing.avgPrem.proprietary.mean?.toFixed(3)}(n=${bt.pricing.avgPrem.proprietary.n}) 拍卖 ${bt.pricing.avgPrem.auction.mean?.toFixed(3)}(n=${bt.pricing.avgPrem.auction.n})`);
console.log(`  覆盖度 lift ${Object.entries(bt.coverage).map(([k,g])=>`${k} ${g.lift.toFixed(2)}x`).join(' | ')}`);
if(bt.learnedNow.ok)console.log(`  学习权重(now) ${Object.entries(bt.learnedNow.w).map(([k,v])=>k+' '+(v*100).toFixed(0)+'%').join(' ')}`);
const R=full.ranked(47,full.adaptiveW(47)),cnt={};R.items.forEach(x=>cnt[x.rec]=(cnt[x.rec]||0)+1);
{const L=R.items.filter(x=>x.r.state!=='done').map(x=>full.equityCompare(x.r)),med=a=>{a=a.slice().sort((p,q)=>p-q);return a[a.length>>1];};
 console.log(`  股权情景（少数股权，演示假设）基准 IRR 中位数 ${pc(med(L.map(c=>c.eq.base.irr)))}  LBO 基准 ${pc(med(L.map(c=>c.lbo.irr)))}  去杠杆仍控股 ${pc(med(L.map(c=>c.noDebt.irr)))}  （${L.length} 家未交割公司）`);}
console.log(`  现在的建议分布 ${JSON.stringify(cnt)}  基准 ${R.cal.ok?pc(R.cal.base):'-'}  回测耗时 ${bt.ms} ms`);
console.log(fail?`\n✗ ${fail} 项失败`:'\n✓ 全部通过');
process.exit(fail?1:0);
