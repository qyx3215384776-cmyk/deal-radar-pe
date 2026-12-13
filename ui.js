// ============================ UI layer ============================
// 界面只消费引擎输出：所有数字都来自 E.ranked(t, w) / E.snapshot(t)，t 是时光机游标。
(function(){
'use strict';
const DR=window.DealRadar, M=window.DRModel;
const D=DR.buildData(42,220), DATA=D.companies, GRAPH=DR.buildGraph(DATA,7);
const E=M.createEngine(D,GRAPH);
const NOW=E.NOW, FK=E.FK, FACTORS=E.FACTORS, H=E.H, FUND=E.FUND;
const SEC=DR.SECTORS, SZ=DR.SECTOR_ZH, RZ=DR.REGION_ZH, OZ=DR.OWNER_ZH;
const el=id=>document.getElementById(id);
const esc=s=>String(s??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const meanA=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:0;
const pct=(v,d)=>v==null?'—':(v*100).toFixed(d??(Math.abs(v)<0.1?1:0))+'%';
const money=v=>v==null?'—':'$'+(Math.abs(v)<10?v.toFixed(1):Math.round(v).toLocaleString())+'M';
const agoTxt=n=>n<=0?'本月':n+' 个月前';
const FNAME=Object.fromEntries(FACTORS.map(f=>[f.key,f]));
const FCOL={ready:'#0284c7',heat:'#4f46e5',fin:'#059669',vc:'#7c3aed',lev:'#d97706'};
const sizeBand=e=>e<10?'lower':e<50?'core':'upper';
const SIZE_ZH={lower:'下中型市场（EBITDA < $10M）',core:'核心中型市场（$10–50M）',upper:'上中型市场（≥ $50M）'};

// ---------- 状态 ----------
const store={get(k,d){try{const v=localStorage.getItem('dealradar.pe.'+k);return v?JSON.parse(v):d;}catch(e){return d;}},set(k,v){try{localStorage.setItem('dealradar.pe.'+k,JSON.stringify(v));}catch(e){}}};
let view='overview', tm=NOW, weightMode=store.get('weightMode','adaptive');
let fbDelta=store.get('fbDelta',{}), sectorPref=store.get('sectorPref',{}), fbLog=store.get('fbLog',[]), statusMap=store.get('status',{});
let thesis=null, filterSector='All', filterRegion='All', sortKey='rec', recFilter=null, evFilter='all', pageSize=40, evPage=60;
let compare=new Set(), playTimer=null, lastMs=0, btReady=false, robust=null, caseIdx=0;
{const f=store.get('fund',null);if(f)E.setFund(f);}
const statusOf=c=>statusMap[c.id]||'New'; // 管道从空开始；只有你的操作（或演示预填）会改变状态
const STATUS_ZH={New:'覆盖中',Watching:'重点跟踪',Contacted:'已接触',Passed:'已 Pass'};
function persist(){store.set('weightMode',weightMode);store.set('fbDelta',fbDelta);store.set('sectorPref',sectorPref);store.set('fbLog',fbLog.slice(-40));store.set('status',statusMap);}

// ---------- 权重 ----------
function baseW(t){return weightMode==='expert'?E.EXPERT_W:E.adaptiveW(t);}
// 反馈调整是零和的；被压到 0 以下的部分从"被加权"的因子按比例扣回，保证方向与解释一致
function activeW(t){
  const b=baseW(t);if(!FK.some(k=>fbDelta[k]))return b;
  const o={};let clipped=0,posSum=0;
  FK.forEach(k=>{const d=fbDelta[k]||0,v=b[k]+d;if(v<0){clipped+=-v;o[k]=0;}else o[k]=v;if(d>0)posSum+=d;});
  if(clipped>0&&posSum>0)FK.forEach(k=>{const d=fbDelta[k]||0;if(d>0)o[k]-=clipped*d/posSum;});
  return E.normW(o);
}
const R=(t=tm)=>E.ranked(t,activeW(t));
function weightSource(t){
  const fb=FK.some(k=>fbDelta[k])?' + 你的反馈微调':'';
  if(weightMode==='expert')return '专家权重'+fb;
  const L=E.learned(t);
  return (L.ok?`学习权重（${L.n} 个已揭晓样本，截至 ${t-L.through} 个月前）`:'专家权重（学习样本不足，自动回退）')+fb;
}

// ---------- 小组件 ----------
const REC={'Act now':'#059669','Prop':'#047857','Watch':'#d97706','Nurture':'#0284c7','Price':'#dc2626','Size':'#7c3aed','Pass':'#6b7280','Auction':'#ea580c','Done':'#2563eb'};
const REC_ZH={'Act now':'Act now','Prop':'时机合适，仅独家成交可达标','Watch':'Watch','Nurture':'建立关系','Price':'时机好 · 价格不合适','Size':'时机好 · 规模不匹配','Pass':'Pass','Auction':'拍卖中','Done':'已交易'};
const REC_ORDER={'Act now':0,'Prop':1,'Watch':2,'Nurture':3,'Price':4,'Size':5,'Pass':6,'Auction':7,'Done':8};
const recLabel=r=>REC_ZH[r]||r;
const recTag=r=>`<span class="tag2" style="background:${REC[r]}22;color:${REC[r]}">${recLabel(r)}</span>`;
function probBadge(x,big){
  const c=REC[x.rec];
  const main=x.p!=null?pct(x.p):x.rec==='Done'||x.rec==='Auction'?'—':Math.round(x.score);
  const sub=x.p!=null?`×${x.lift.toFixed(1)} 基准`:recLabel(x.rec)==='已交易'?'已交易':x.rec==='Auction'?'拍卖中':'得分';
  return `<div class="probbadge${big?' big':''}" style="background:${c}1f;color:${c};border:1px solid ${c}55" title="未来 ${H} 个月内进入交易流程的校准概率；× 为相对同期基准率的倍数"><b>${main}</b><span>${sub}</span></div>`;
}
const fColor=v=>v>=65?'#059669':v>=50?'#d97706':'#6b7280';
function ownerPill(r){const c=r.co;
  if(c.own==='founder')return `创始人控股 · 实控人 ${r.age} 岁${c.hasSuccessor?' · 有接班人':''}`;
  if(c.own==='sponsor')return `PE 持有 ${(r.hold/12).toFixed(1)} 年 · ${c.sponsor}`;
  if(c.own==='division')return `${c.parent} 旗下业务`;
  return `上市公司 · ${c.ticker}`;}
function miniFactors(x){return `<div class="minif" title="五因子分位：${FK.map(k=>FNAME[k].short+' '+Math.round(x.r.fac[k])).join(' · ')}">${FK.map(k=>`<i style="height:${2+x.r.fac[k]/100*20}px;background:${FCOL[k]}"></i>`).join('')}</div>`;}
function toast(msg){const t=el('toast');t.textContent=msg;t.classList.add('on');clearTimeout(toast._t);toast._t=setTimeout(()=>t.classList.remove('on'),3000);}
function headHtml(title,sub,controls=''){const m=/^(.*?[^\x00-\x7f])\s+([A-Za-z][A-Za-z &]*)$/.exec(title);if(m)title=`${m[1]}<span class="en">${m[2]}</span>`;return `<div class="head"><div><h1>${title}</h1><div class="sub">${sub}</div></div><div class="controls">${controls}</div></div>`;}
const lboOf=x=>x.lbo||E.lbo(E.lboDefaults(x.r));
const evScore=x=>(x.p!=null?x.lift:x.score/50)*(x.r.attr/50);
const recScore=x=>-REC_ORDER[x.rec]*100+(x.propOpp||0)*20+evScore(x)*0.3; // 同一类别内，独家机会优先
const irrColor=v=>v==null||v<=-1?'var(--faint)':v>=E.FUND.hurdle?'var(--good)':v>=E.FUND.hurdle-0.05?'var(--watch)':'#dc2626';
const irrTxt=v=>v==null||v<=-1?'为负':pct(v,1);

function sparkline(arr,t,{w=230,h=40,color='#0284c7',mark=null,from=0}={}){
  if(!arr)return '<div class="hint">无数据</div>';
  const a=arr.slice(from,t+1);if(a.length<2)return '<div class="hint">数据不足</div>';
  const mx=Math.max(...a),mn=Math.min(...a),rg=(mx-mn)||1,X=i=>(i/(a.length-1))*w,Y=v=>h-2-((v-mn)/rg)*(h-4);
  let s=`<svg class="spark" width="100%" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none"><polyline points="${a.map((v,i)=>X(i)+','+Y(v)).join(' ')}" fill="none" stroke="${color}" stroke-width="1.6" vector-effect="non-scaling-stroke"/>`;
  if(mark!=null&&mark>=from&&mark<=t){const i=mark-from;s+=`<circle cx="${X(i)}" cy="${Y(a[i])}" r="3" fill="#ea580c"/>`;}
  return s+'</svg>';
}
function radarChart(series,size=200){
  const labels=FACTORS.map(f=>f.short),cx=size/2,cy=size/2,Rr=size*0.34,N=labels.length;
  const ang=i=>(-Math.PI/2)+i*2*Math.PI/N,pt=(i,r)=>[cx+Math.cos(ang(i))*r,cy+Math.sin(ang(i))*r];
  let g='';for(let k=1;k<=4;k++)g+=`<polygon points="${labels.map((_,i)=>pt(i,Rr*k/4).join(',')).join(' ')}" fill="none" stroke="#e5e7eb"/>`;
  labels.forEach((lb,i)=>{const[x,y]=pt(i,Rr);g+=`<line x1="${cx}" y1="${cy}" x2="${x}" y2="${y}" stroke="#e5e7eb"/>`;const[lx,ly]=pt(i,Rr+18);g+=`<text x="${lx}" y="${ly}" fill="#6b7280" font-size="11" text-anchor="middle" dominant-baseline="middle">${lb}</text>`;});
  g+=`<polygon points="${labels.map((_,i)=>pt(i,Rr*0.5).join(',')).join(' ')}" fill="none" stroke="#6b7280" stroke-dasharray="3 3"/>`;
  series.forEach(s=>{g+=`<polygon points="${s.vals.map((v,i)=>pt(i,Rr*clamp(v,0,100)/100).join(',')).join(' ')}" fill="${s.color}22" stroke="${s.color}" stroke-width="2"/>`;});
  return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}">${g}</svg>`;
}

// ---------- 投资论点：结构化选择 + 自由文本解析；匹配分与概率、吸引力分开 ----------
const KW={
  sectors:[[/算力|芯片|硬件|gpu|互联|供电|chip|compute/i,'Compute & Hardware'],[/数据|标注|合成数据|后训练|向量|training data|labeling/i,'Data & Training'],[/基础模型|大模型|前沿模型|开源模型|世界模型|foundation model|frontier/i,'Foundation Models'],[/llmops|mlops|模型运维|模型评估|模型网关|监控/i,'LLMOps'],[/智能体基础设施|智能体框架|agent infra|沙箱|记忆|智能体支付/i,'Agent Infrastructure'],[/编程|代码|软件工程|ai 编辑器|coding/i,'Coding & Software Engineering'],[/安全|治理|合规|security|governance/i,'AI Security & Governance'],[/企业应用|客服|销售|营销|人力资源|办公|流程自动化|enterprise/i,'Enterprise Applications'],[/行业应用|医疗|金融|保险|法律|政府|制造|房地产|零售|物流|教育|vertical/i,'Industry Applications'],[/生成式|图像|视频|数字人|语音|音乐|3d|创意|media|voice/i,'Generative Media & Voice'],[/消费级|消费|陪伴|个人效率|consumer/i,'Consumer AI'],[/机器人|人形|自动驾驶|无人机|航天|国防|神经技术|robot|physical ai/i,'Physical AI & Robotics'],[/ai for science|药物|蛋白|基因|细胞|临床|材料|气象|生物|bio/i,'AI for Science & Bio']],
  owners:[[/founder|family|创始人|家族|接班|succession/i,'founder'],[/secondary|二次|sponsor|pe 持有|pe持有|sponsor-backed/i,'sponsor'],[/carve.?out|分拆|剥离|division/i,'division'],[/take.?private|私有化|上市公司|public/i,'public']],
  sizes:[[/lower|下中型|小型/i,'lower'],[/core|核心中型/i,'core'],[/upper|上中型|大型/i,'upper']],
  regions:[[/北美|美国|加拿大|\bus\b|usa|north america/i,['North America']],[/欧洲|英国|德国|法国|europe|\buk\b/i,['Europe']],[/中国|china/i,['China']],[/以色列|israel/i,['Israel']],[/印度|india/i,['India']],[/日韩|日本|韩国|japan|korea/i,['Japan & Korea']],[/东南亚|新加坡|印尼|越南|southeast asia/i,['Southeast Asia']],[/中东|阿联酋|沙特|middle east/i,['Middle East']],[/全球|global/i,['North America','Europe','China','Israel','India','Japan & Korea','Southeast Asia','Middle East','Other']]],
};
function parseThesis(text){
  const o={sectors:new Set(),owners:new Set(),sizes:new Set(),regions:new Set()};if(!text)return o;
  KW.sectors.forEach(([re,v])=>{if(re.test(text))o.sectors.add(v);});
  KW.owners.forEach(([re,v])=>{if(re.test(text))o.owners.add(v);});
  KW.sizes.forEach(([re,v])=>{if(re.test(text))o.sizes.add(v);});
  KW.regions.forEach(([re,v])=>{if(re.test(text))v.forEach(g=>o.regions.add(g));});
  return o;
}
const hasPref=()=>Object.values(sectorPref).some(v=>v);
function fitScore(x){
  if(!thesis&&!hasPref())return null;
  const c=x.r.co;let num=0,den=0;
  if(thesis){
    if(thesis.sectors.length){den+=35;if(thesis.sectors.includes(c.sector))num+=35;}
    if(thesis.owners.length){den+=30;if(thesis.owners.includes(c.own))num+=30;}
    if(thesis.sizes.length){den+=20;if(thesis.sizes.includes(sizeBand(x.r.ebitda)))num+=20;}
    if(thesis.regions.length){den+=15;if(thesis.regions.includes(c.region))num+=15;}
  }
  return Math.round(clamp((den?num/den*100:50)+(sectorPref[c.sector]||0),0,100));
}

// ---------- 真实公司（公开信息，附来源；与合成数据完全分开） ----------
// 这里只展示可核实的事实和规则计算的指标，不跑任何模型：没有进入交易流程的概率、IRR 或风险判断。
const RL=(typeof REAL!=='undefined'&&REAL)?REAL:{asOf:'',cos:[]};
let rlSec='All', rlReg='All', rlSt='All', rlSort='date', rlQ='';
const RL_ST={private:'未上市',public:'已上市',acquired:'已被收购',pending:'被收购（已签约/宣布，交割未核实）',ipo_filed:'已递交上市申请'};
const RL_STS={private:'未上市',public:'已上市',acquired:'已被收购',pending:'被收购·待核实',ipo_filed:'已递交 IPO'};
const RL_STC={private:'',public:'late',acquired:'warn',pending:'warn',ipo_filed:'fit'};
const rlDate=d=>{const p=String(d||'').split('-').map(Number);return {y:p[0]||0,m:p[1]||null,d:p[2]||null};};
// 两个日期相差的整月数；只有年份时按年中（6 月）、只有年月时按月中处理，口径写在页面上
function rlMonths(from,to){const a=rlDate(from),b=rlDate(to);if(!a.y||!b.y)return null;const am=a.m??6,bm=b.m??6,ad=a.d??15,bd=b.d??15;let m=(b.y-a.y)*12+(bm-am);if(bd<ad)m-=1;return m;}
const rlTrim=x=>x.indexOf('.')<0?x:x.replace(/0+$/,'').replace(/\.$/,'');
const rlMoney=c=>c.lr.amt!=null?(c.lr.amt>=1000?'$'+rlTrim((c.lr.amt/1000).toFixed(c.lr.amt>=10000?1:2))+'B':'$'+c.lr.amt+'M'):null;
const rlVal=c=>c.lr.val==null?null:(c.lr.val<1?'$'+Math.round(c.lr.val*1000)+'M':'$'+rlTrim((+c.lr.val).toFixed(c.lr.val>=10?1:2))+'B');
function rlInd(c){
  const asOf=RL.asOf,since=rlMonths(c.lr.d,asOf);
  const cur=c.lr.cmp!=null?c.lr.cmp:c.lr.val;
  const step=(c.prev&&cur!=null&&c.prev.val)?{x:cur/c.prev.val,mo:rlMonths(c.prev.d,c.lr.d)}:null;
  const y1=(c.ev||[]).filter(e=>{const m=rlMonths(e.d,asOf);return m!=null&&m>=0&&m<12;}).length;
  const sec=(c.ev||[]).filter(e=>e.sec).length;
  const liq={public:'已完成上市',acquired:'已完成出售',pending:'已签约/宣布出售',ipo_filed:'已递交上市申请',private:'无公开的上市或出售事件'}[c.st];
  return {since,step,y1,sec,liq};
}
function rlFiltered(){
  const q=rlQ.trim().toLowerCase();
  let L=RL.cos.filter(c=>(rlSec==='All'||c.s===rlSec)&&(rlReg==='All'||c.r===rlReg)&&(rlSt==='All'||c.st===rlSt)&&(!q||(c.name+' '+c.sub+' '+(c.city||'')+' '+(c.lr.lead||'')).toLowerCase().includes(q)));
  const key={date:c=>-(rlDate(c.lr.d).y*400+(rlDate(c.lr.d).m||6)*31+(rlDate(c.lr.d).d||15)),amt:c=>-(c.lr.amt??-1),val:c=>-(c.lr.val??-1),name:c=>c.name.toLowerCase()}[rlSort];
  return L.slice().sort((a,b)=>{const x=key(a),y=key(b);return x<y?-1:x>y?1:0;});
}
function rlHead(){
  return headHtml('公开融资与并购 Funding & M&A',`${RL.cos.length} 家全球 AI 公司 · 只收录公开、可核实的信息，每条附来源 · 截至 ${RL.asOf}`,`
    <input class="ctrl" id="rlq" placeholder="搜索公司 / 细分 / 投资方" value="${esc(rlQ)}" style="width:190px"/>
    <select class="ctrl" id="rlsec"><option value="All">全部 AI 领域</option>${DR.LAYERS.map(L=>`<optgroup label="${esc(L.name)}">${L.sectors.map(s=>`<option value="${esc(s)}" ${s===rlSec?'selected':''}>${esc(SZ[s])}</option>`).join('')}</optgroup>`).join('')}</select>
    <select class="ctrl" id="rlreg"><option value="All">全部地区</option>${DR.REGIONS.map(r=>`<option value="${esc(r)}" ${r===rlReg?'selected':''}>${esc(RZ[r])}</option>`).join('')}</select>
    <select class="ctrl" id="rlst"><option value="All">全部状态</option>${Object.keys(RL_STS).map(k=>`<option value="${k}" ${k===rlSt?'selected':''}>${RL_STS[k]}</option>`).join('')}</select>
    <select class="ctrl" id="rlsort">${[['date','排序：最近事件优先'],['amt','排序：金额'],['val','排序：估值'],['name','排序：名称']].map(([v,l])=>`<option value="${v}" ${rlSort===v?'selected':''}>${l}</option>`).join('')}</select>`)+
  `<div class="realnote"><b>真实 · 附来源</b>：本页公司和数字都来自公开报道或公司公告，查不到的写"未公开"，不做估算。本页<b>不</b>计算进入交易流程的概率、IRR 或风险判断——这些模型只在合成数据上训练和回测过，没有在真实公司上验证。标注"二手"的事件来自 Sacra、DefiLlama 等汇总站，未直接核对一手报道。</div>`;
}
function rlWireHead(){
  const re=()=>renderBody();
  el('rlq').oninput=e=>{rlQ=e.target.value;re();};
  el('rlsec').onchange=e=>{rlSec=e.target.value;re();};
  el('rlreg').onchange=e=>{rlReg=e.target.value;re();};
  el('rlst').onchange=e=>{rlSt=e.target.value;re();};
  el('rlsort').onchange=e=>{rlSort=e.target.value;re();};
}
function rlBody(){
  const L=rlFiltered(),all=RL.cos;
  const cnt=k=>L.filter(c=>c.st===k).length;
  const withVal=L.filter(c=>c.lr.val!=null).length;
  const recent=L.filter(c=>{const m=rlMonths(c.lr.d,RL.asOf);return m!=null&&m<12;}).length;
  const kpis=`<div class="kpis">
    <div class="kpi"><div class="k">当前筛选</div><div class="v">${L.length}<span style="font-size:13px;color:var(--muted);font-weight:400"> / ${all.length} 家</span></div><div class="d n">${new Set(L.map(c=>c.s)).size} 个领域 · ${new Set(L.map(c=>c.r)).size} 个地区</div></div>
    <div class="kpi"><div class="k">未上市 / 已递交 IPO</div><div class="v">${cnt('private')} / ${cnt('ipo_filed')}</div><div class="d n">已上市 ${cnt('public')} · 已被收购 ${cnt('acquired')} · 待核实 ${cnt('pending')}</div></div>
    <div class="kpi"><div class="k">最近事件在 12 个月内</div><div class="v">${recent}</div><div class="d n">规则计算：按最近一次公开融资或资本事件</div></div>
    <div class="kpi"><div class="k">最近事件披露了估值</div><div class="v">${withVal}</div><div class="d n">其余 ${L.length-withVal} 家未公开或不适用</div></div></div>`;
  const heat=DR.SECTORS.map(s=>({s,n:all.filter(c=>c.s===s).length})).filter(x=>x.n);
  const cov=`<div class="realcov">${heat.map(x=>`<button class="rlchip ${rlSec===x.s?'on':''}" data-rlsec="${esc(x.s)}">${esc(SZ[x.s])} <b>${x.n}</b></button>`).join('')}</div>`;
  if(!L.length)return kpis+cov+`<div class="empty">没有符合筛选条件的公司</div>`;
  const rows=L.map(c=>{const I=rlInd(c),st=`<span class="pill ${RL_STC[c.st]}">${RL_STS[c.st]}</span>`;
    return `<tr data-rl="${esc(c.id)}" style="cursor:pointer">
      <td><div style="font-weight:600">${esc(c.name)}</div><div style="color:var(--faint);font-size:11.5px">${esc(c.city||'未公开')}</div></td>
      <td>${esc(SZ[c.s])}<div style="color:var(--faint);font-size:11.5px">${esc(c.sub)}</div></td>
      <td>${esc(RZ[c.r])}</td>
      <td>${st}</td>
      <td>${esc(c.lr.d)}<div style="color:var(--faint);font-size:11.5px">${esc(c.lr.type)}</div></td>
      <td style="font-variant-numeric:tabular-nums">${rlMoney(c)??`<span style="color:var(--faint)">${c.lr.amtTxt?'见详情':'未公开'}</span>`}</td>
      <td style="font-variant-numeric:tabular-nums">${rlVal(c)??`<span style="color:var(--faint)">${c.lr.valTxt?'见详情':'未公开'}</span>`}</td>
      <td style="font-variant-numeric:tabular-nums">${I.since!=null?I.since+' 个月':'—'}</td>
      <td style="color:var(--muted)">${c.src.length}</td></tr>`;}).join('');
  return kpis+cov+`<table class="ftable realt"><thead><tr><th>公司</th><th>领域 · 细分</th><th>地区</th><th>状态</th><th>最近公开事件</th><th>金额</th><th>估值</th><th title="规则计算：截至 ${RL.asOf}">距今</th><th>来源</th></tr></thead><tbody>${rows}</tbody></table>
  <div class="realfoot">金额、估值均为来源原文给出的美元数；非美元原文在详情页保留原币种。"距今"= 截至 ${RL.asOf} 距最近一次公开融资或资本事件的整月数（只有年月的按月中计）。点击一行查看全部事实和来源。</div>`;
}
function rlWire(){
  document.querySelectorAll('[data-rl]').forEach(tr=>tr.onclick=()=>openRealDrawer(tr.dataset.rl));
  document.querySelectorAll('[data-rlsec]').forEach(b=>b.onclick=()=>{rlSec=rlSec===b.dataset.rlsec?'All':b.dataset.rlsec;render();});
}
function openRealDrawer(id){
  const c=RL.cos.find(x=>x.id===id);if(!c)return;const I=rlInd(c);
  const sref=i=>i!=null&&c.src[i]?`<a href="${esc(c.src[i][1])}" target="_blank" rel="noopener" class="sref">[${i+1}]</a>`:'';
  const fact=(k,v,s)=>`<tr><th>${k}</th><td>${v}${s!=null?' '+sref(s):''}</td></tr>`;
  const na='<span style="color:var(--faint)">未公开 / 未核实</span>';
  const evs=(c.ev||[]).slice().sort((a,b)=>String(b.d).localeCompare(String(a.d)));
  el('drawer').innerHTML=`
   <div class="dx" data-close>✕</div>
   <div class="dtitle">${esc(c.name)}</div>
   <div class="meta" style="margin:8px 0 4px"><span class="pill real">真实 · 附来源</span><span class="pill">${esc(SZ[c.s])} · ${esc(c.sub)}</span><span class="pill">${esc(RZ[c.r])}</span><span class="pill ${RL_STC[c.st]}">${RL_STS[c.st]}</span></div>
   <div class="realnote" style="margin-top:10px">截至 ${RL.asOf}。以下只列公开信息，方括号是来源编号；查不到的字段写"未公开"。本页不给出进入交易流程的概率、IRR 或风险判断。</div>
   <div class="sec"><h3>基本事实</h3><table class="facts">
     ${fact('城市',c.city?esc(c.city):na)}
     ${fact('成立年份',(c.fy??na)+(c.fyNote?`<div style="color:var(--muted);font-size:12px;margin-top:2px">${esc(c.fyNote)}</div>`:''))}
     ${fact('状态',esc(RL_ST[c.st])+(c.stNote?`<div style="color:var(--muted);font-size:12px;margin-top:2px">${esc(c.stNote)}</div>`:''))}
   </table></div>
   <div class="sec"><h3>最近一次公开融资 / 资本事件</h3><table class="facts">
     ${fact('日期',esc(c.lr.d),c.lr.s)}
     ${fact('类型',esc(c.lr.type))}
     ${fact('金额',(rlMoney(c)?rlMoney(c):'')+(c.lr.amtTxt?`${rlMoney(c)?'<br>':''}<span style="color:var(--muted)">${esc(c.lr.amtTxt)}</span>`:'')||na)}
     ${fact('领投 / 主导方',c.lr.lead?esc(c.lr.lead):na)}
     ${fact('投后估值',(rlVal(c)?rlVal(c):'')+(c.lr.valTxt?`${rlVal(c)?'<br>':''}<span style="color:var(--muted)">${esc(c.lr.valTxt)}</span>`:'')||na)}
     ${c.prev?fact('上一轮对照',esc(c.prev.txt)+'（'+esc(c.prev.d)+'）',c.prev.s):''}
   </table></div>
   <div class="sec"><h3>规则指标 <span class="pill" style="font-weight:400">规则计算，基于公开信息</span></h3>
     <div class="rlind">
       <div><div class="k">距最近事件</div><div class="v">${I.since!=null?I.since+' 个月':'—'}</div><div class="d">截至 ${RL.asOf}</div></div>
       <div><div class="k">估值变化</div><div class="v">${I.step?I.step.x.toFixed(2)+'×':'—'}</div><div class="d">${I.step?`相对上一轮，间隔约 ${I.step.mo} 个月`:'缺少两轮可比估值'}</div></div>
       <div><div class="k">近 12 个月事件</div><div class="v">${I.y1}</div><div class="d">下方时间线中的条数${I.sec?`，其中二手 ${I.sec} 条`:''}</div></div>
       <div><div class="k">流动性状态</div><div class="v" style="font-size:14px;line-height:1.3">${I.liq}</div><div class="d">按状态字段直接映射</div></div>
     </div>
     <div style="color:var(--faint);font-size:11.5px;margin-top:6px">估值变化 = 最近一次估值 ÷ 上一轮估值，同一币种比较（收购按收购价）；只有年份或年月的日期按年中、月中计。这些是算术，不是判断。</div>
   </div>
   <div class="sec"><h3>事件时间线</h3>${evs.length?`<div class="rltl">${evs.map(e=>`<div class="rlev"><div class="d">${esc(e.d)}</div><div>${esc(e.t)} ${e.sec?'<span class="pill warn" style="font-size:10px">二手</span>':''} ${sref(e.s)}</div></div>`).join('')}</div>`:'<div style="color:var(--faint)">所引来源中没有其他事件</div>'}</div>
   <div class="sec"><h3>来源</h3><ol class="rlsrc">${c.src.map(([t,u])=>`<li><a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a><div class="u">${esc(u)}</div></li>`).join('')}</ol></div>`;
  el('scrim').classList.add('on');el('drawer').classList.add('on');el('drawer').scrollTop=0;
}

// ---------- 真实 GitHub 信号（公开仓库的真实提交历史；只展示事实与规则计算，不做预测） ----------
const GHD=(typeof GH!=='undefined'&&GH)?GH:{asOf:'',lastFull:'',months:[],repos:[]};
let ghSec='All', ghType='core', ghFund=false, ghSort='yoy', ghQ='';
const ghLF=GHD.months.indexOf(GHD.lastFull);
const ghMean=(arr,a,b)=>{let s=0,k=0;for(let i=a;i<=b;i++){if(i>=0&&i<arr.length){s+=arr[i];k++;}}return k?s/k:0;};
function ghDays(d){const a=new Date(d+'T00:00:00Z'),b=new Date(GHD.asOf+'T00:00:00Z');return Math.round((b-a)/864e5);}
function ghInd(r){
  const i=ghLF,cur=ghMean(r.a,i-2,i),prev=ghMean(r.a,i-5,i-3),yb=ghMean(r.a,i-14,i-12);
  const g=(x,b)=>b>=3?x/b-1:null;   // 基数月均不足 3 人时不算增速，避免小数字放大
  const idle=ghDays(r.last);
  return {cur,prev,yb,qoq:g(cur,prev),yoy:g(cur,yb),new3:r.n[i]+r.n[i-1]+r.n[i-2],c3:r.c[i]+r.c[i-1]+r.c[i-2],idle,
    st:idle>180?'停止更新':(cur<1?'很少更新':'活跃')};
}
const ghPct=x=>x==null?'<span style="color:var(--faint)" title="上一期月均活跃贡献者不足 3 人，不计算增速">基数小</span>':`<span style="color:${x>=0.2?'var(--good)':x<=-0.2?'#dc2626':'var(--muted)'}">${x>=0?'+':''}${Math.round(x*100)}%</span>`;
function ghSpark(arr,w=132,h=26){
  const s=arr.slice(ghLF-23,ghLF+1),mx=Math.max(1,...s);
  const pts=s.map((v,i)=>`${(i/(s.length-1)*w).toFixed(1)},${(h-2-(v/mx)*(h-4)).toFixed(1)}`).join(' ');
  return `<svg width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" style="display:block"><polyline points="${pts}" fill="none" stroke="#0284c7" stroke-width="1.4"/></svg>`;
}
function ghFunding(r){
  if(!r.rid)return [];
  const c=RL.cos.find(x=>x.id===r.rid);if(!c)return [];
  const L=[];const add=(d,t,s,sec)=>{if(!d)return;const m=String(d).slice(0,7);if(GHD.months.indexOf(m)<0)return;if(L.some(x=>x.d===d||(x.m===m&&String(d).length<10)))return;L.push({d,m,t,src:c.src[s]?c.src[s][1]:null,sec:!!sec});};
  // 同一天只留一条：先放时间线里的详细描述，再补最近一轮和上一轮
  (c.ev||[]).forEach(e=>add(e.d,e.t,e.s,e.sec));
  add(c.lr.d,`${c.lr.type}${rlMoney(c)?' '+rlMoney(c):''}${rlVal(c)?'，估值 '+rlVal(c):''}`,c.lr.s);
  if(c.prev)add(c.prev.d,c.prev.txt,c.prev.s);
  return L.sort((a,b)=>a.d.localeCompare(b.d));
}
function ghFiltered(){
  const q=ghQ.trim().toLowerCase();
  let L=GHD.repos.filter(r=>(ghSec==='All'||r.s===ghSec)&&(ghType==='all'||(ghType==='core'?r.core:!r.core))&&(!ghFund||r.rid)&&(!q||(r.co+' '+r.repo).toLowerCase().includes(q)));
  const I=new Map(L.map(r=>[r,ghInd(r)]));
  const key={yoy:r=>-(I.get(r).yoy??-9),qoq:r=>-(I.get(r).qoq??-9),cur:r=>-I.get(r).cur,tcon:r=>-r.tcon,name:r=>r.co.toLowerCase()}[ghSort];
  return L.sort((a,b)=>{const x=key(a),y=key(b);return x<y?-1:x>y?1:0;}).map(r=>[r,I.get(r)]);
}
function ghHead(){
  return headHtml('GitHub 开发活跃度',`${GHD.repos.length} 个 AI 公司的公开仓库 · 完整提交历史 · 采集于 ${GHD.asOf}`,`
    <input class="ctrl" id="ghq" placeholder="搜索公司或仓库" value="${esc(ghQ)}" style="width:160px"/>
    <select class="ctrl" id="ghsec"><option value="All">全部 AI 领域</option>${DR.LAYERS.map(L=>`<optgroup label="${esc(L.name)}">${L.sectors.map(s=>`<option value="${esc(s)}" ${s===ghSec?'selected':''}>${esc(SZ[s])}</option>`).join('')}</optgroup>`).join('')}</select>
    <select class="ctrl" id="ghtype">${[['core','核心开源产品'],['weak','SDK / 模型发布（信号弱）'],['all','全部仓库']].map(([v,l])=>`<option value="${v}" ${ghType===v?'selected':''}>${l}</option>`).join('')}</select>
    <select class="ctrl" id="ghsort">${[['yoy','排序：活跃贡献者同比'],['qoq','排序：活跃贡献者环比'],['cur','排序：近 3 月活跃贡献者'],['tcon','排序：累计贡献者'],['name','排序：名称']].map(([v,l])=>`<option value="${v}" ${ghSort===v?'selected':''}>${l}</option>`).join('')}</select>
    <label class="ctrl" style="display:flex;align-items:center;gap:6px;cursor:pointer"><input type="checkbox" id="ghfund" ${ghFund?'checked':''}/>只看有融资事件的</label>`)+
  `<div class="realnote"><b>真实数据 · 可核对</b>：直接读取公开仓库的完整提交历史，每个仓库都有链接。不含合并提交和机器人账号；贡献者按邮箱去重，是近似值。GitHub 数据接口在采集环境中不可用，所以<b>没有 star 历史</b>。本页只给事实和规则计算的指标，<b>不</b>预测融资或进入交易的概率——开发者活跃度和商业成功之间的关系，还没有在真实数据上验证过。</div>`;
}
function ghWireHead(){
  const re=()=>renderBody();
  el('ghq').oninput=e=>{ghQ=e.target.value;re();};
  el('ghsec').onchange=e=>{ghSec=e.target.value;re();};
  el('ghtype').onchange=e=>{ghType=e.target.value;re();};
  el('ghsort').onchange=e=>{ghSort=e.target.value;re();};
  el('ghfund').onchange=e=>{ghFund=e.target.checked;re();};
}
function ghBody(){
  const L=ghFiltered(),all=GHD.repos.map(r=>[r,ghInd(r)]),core=all.filter(([r])=>r.core);
  const up=core.filter(([,I])=>I.yoy!=null&&I.yoy>=0.2).length,down=core.filter(([,I])=>I.yoy!=null&&I.yoy<=-0.2).length;
  const stale=all.filter(([,I])=>I.st==='停止更新').length;
  const kpis=`<div class="kpis">
    <div class="kpi"><div class="k">收录仓库</div><div class="v">${GHD.repos.length}</div><div class="d n">核心开源产品 ${core.length} · SDK / 模型发布 ${GHD.repos.length-core.length}</div></div>
    <div class="kpi"><div class="k">核心仓库 · 活跃贡献者同比</div><div class="v" style="color:var(--good)">${up}<span style="font-size:14px;color:var(--muted);font-weight:400"> 增 / ${down} 降</span></div><div class="d n">增减 20% 以上；近 3 个完整月 vs 去年同期</div></div>
    <div class="kpi"><div class="k">超过 180 天没有提交</div><div class="v">${stale}</div><div class="d n">截至 ${GHD.asOf}</div></div>
    <div class="kpi"><div class="k">可叠加真实融资事件</div><div class="v">${GHD.repos.filter(r=>r.rid).length}</div><div class="d n">与"公开融资与并购"切换重合的公司</div></div></div>`;
  if(!L.length)return kpis+`<div class="empty">没有符合筛选条件的仓库</div>`;
  const rows=L.map(([r,I])=>`<tr data-gh="${esc(r.repo)}" style="cursor:pointer">
      <td><div style="font-weight:600">${esc(r.co)}${r.rid?' <span class="pill real" style="font-size:10.5px" title="公开融资与并购里有这家公司的融资信息">有融资信息</span>':''}</div><div style="color:var(--faint);font-size:11.5px">${esc(r.repo)}</div></td>
      <td>${esc(SZ[r.s])}<div style="color:var(--faint);font-size:11.5px">${r.core?'核心开源产品':'SDK / 模型发布'}</div></td>
      <td style="font-variant-numeric:tabular-nums">${I.cur.toFixed(1)}</td>
      <td>${ghPct(I.qoq)}</td><td>${ghPct(I.yoy)}</td>
      <td style="font-variant-numeric:tabular-nums">${I.new3}</td>
      <td style="font-variant-numeric:tabular-nums">${r.tcon.toLocaleString()}</td>
      <td>${esc(r.last)}<div style="color:${I.st==='活跃'?'var(--faint)':'#a16207'};font-size:11.5px">${I.st}</div></td>
      <td>${ghSpark(r.a)}</td></tr>`).join('');
  return kpis+`<div class="ftwrap"><table class="ftable realt"><thead><tr><th>公司 · 仓库</th><th>领域 · 类型</th><th title="2026-09 至 2026-11 月均">近 3 月活跃贡献者</th><th title="与 2026-06 至 08 相比">环比</th><th title="与 2025-09 至 11 相比">同比</th><th title="近 3 个完整月首次提交的人数">近 3 月新贡献者</th><th>累计贡献者</th><th>最近提交</th><th>近 24 个月活跃贡献者</th></tr></thead><tbody>${rows}</tbody></table></div>
  <div class="realfoot">"近 3 月"指最近 3 个完整月（2026-09 至 2026-11），12 月只到 12 日，不计入。增速只在对比期月均活跃贡献者 ≥ 3 人时计算。领域是本平台的归类，不是公司自报。SDK 和模型发布仓库提交很少，不能代表公司整体研发活跃度。点击一行查看月度曲线和融资事件。</div>`;
}
function ghWire(){document.querySelectorAll('[data-gh]').forEach(tr=>tr.onclick=()=>openGhDrawer(tr.dataset.gh));}
function ghChart(r,F){
  const W=600,H=190,l=36,rr=10,tp=14,b=26,M=GHD.months,i0=0,i1=M.length-1;
  const X=i=>l+(i-i0)/(i1-i0)*(W-l-rr);
  const mx=Math.max(1,...r.a,...r.n),Y=v=>H-b-(v/mx)*(H-b-tp);
  let s=`<svg class="chart" viewBox="0 0 ${W} ${H}" style="max-width:${W}px">`;
  [0,.5,1].forEach(f=>{const v=Math.round(mx*f),y=Y(v);s+=`<line x1="${l}" x2="${W-rr}" y1="${y}" y2="${y}" stroke="#e5e7eb"/><text x="${l-6}" y="${y+3}" text-anchor="end" class="m">${v}</text>`;});
  M.forEach((m,i)=>{if(m.endsWith('-01'))s+=`<text x="${X(i)}" y="${H-8}" text-anchor="middle" class="m">${m.slice(0,4)}</text>`;});
  F.forEach((f,k)=>{const x=X(M.indexOf(f.m));s+=`<line x1="${x}" x2="${x}" y1="${tp}" y2="${H-b}" stroke="#d97706" stroke-dasharray="3 3"/><text x="${x}" y="${tp-3}" text-anchor="middle" style="fill:#d97706;font-size:10px">${k+1}</text>`;});
  const line=(arr,col,wd)=>`<polyline points="${arr.map((v,i)=>`${X(i).toFixed(1)},${Y(v).toFixed(1)}`).join(' ')}" fill="none" stroke="${col}" stroke-width="${wd}"/>`;
  s+=line(r.n,'#7c3aed',1.2)+line(r.a,'#0284c7',1.8);
  const pi=M.length-1;s+=`<circle cx="${X(pi)}" cy="${Y(r.a[pi])}" r="2.5" fill="none" stroke="#0284c7"/>`;
  return s+'</svg>';
}
function ghBars(r){
  const W=600,H=96,l=36,rr=10,tp=8,b=8,M=GHD.months,mx=Math.max(1,...r.c),bw=(W-l-rr)/M.length;
  let s=`<svg class="chart" viewBox="0 0 ${W} ${H}" style="max-width:${W}px"><text x="${l-6}" y="${tp+8}" text-anchor="end" class="m">${mx}</text>`;
  r.c.forEach((v,i)=>{const h=(v/mx)*(H-tp-b);s+=`<rect x="${(l+i*bw+0.5).toFixed(1)}" y="${(H-b-h).toFixed(1)}" width="${Math.max(1,bw-1).toFixed(1)}" height="${h.toFixed(1)}" fill="${i===M.length-1?'#475569':'#3b82f6'}" opacity=".75"/>`;});
  return s+'</svg>';
}
function openGhDrawer(repo){
  const r=GHD.repos.find(x=>x.repo===repo);if(!r)return;const I=ghInd(r),F=ghFunding(r);
  el('drawer').innerHTML=`
   <div class="dx" data-close>✕</div>
   <div class="dtitle">${esc(r.co)}</div>
   <div class="meta" style="margin:8px 0 4px"><span class="pill real">真实 · 可核对</span><span class="pill">${esc(SZ[r.s])}</span><span class="pill">${r.core?'核心开源产品':'SDK / 模型发布（信号弱）'}</span><span class="pill"><a href="https://github.com/${esc(r.repo)}" target="_blank" rel="noopener">github.com/${esc(r.repo)}</a></span></div>
   <div class="sec"><h3>规则指标 <span class="pill" style="font-weight:400">规则计算，基于公开信息</span></h3>
     <div class="rlind">
       <div><div class="k">近 3 月活跃贡献者</div><div class="v">${I.cur.toFixed(1)}</div><div class="d">月均，2026-09 至 11</div></div>
       <div><div class="k">环比 / 同比</div><div class="v" style="font-size:15px;line-height:1.5">${ghPct(I.qoq)} / ${ghPct(I.yoy)}</div><div class="d">对比 06–08 / 去年 09–11</div></div>
       <div><div class="k">近 3 月新贡献者</div><div class="v">${I.new3}</div><div class="d">首次提交的人数</div></div>
       <div><div class="k">最近提交</div><div class="v" style="font-size:15px">${esc(r.last)}</div><div class="d">${I.idle} 天前 · ${I.st}</div></div>
     </div>
     <div style="color:var(--faint);font-size:11.5px;margin-top:6px">累计 ${r.tc.toLocaleString()} 次提交、${r.tcon.toLocaleString()} 位贡献者（仓库全部历史，第一次提交在 ${esc(r.first)}）。</div>
   </div>
   <div class="sec"><h3>活跃贡献者与新贡献者（2022-01 至 2026-12）</h3>
     <div style="display:flex;gap:14px;font-size:11.5px;color:var(--muted);margin-bottom:4px"><span><i style="display:inline-block;width:12px;height:2px;background:#0284c7;vertical-align:3px"></i> 当月活跃贡献者</span><span><i style="display:inline-block;width:12px;height:2px;background:#7c3aed;vertical-align:3px"></i> 当月新贡献者</span>${F.length?'<span><i style="display:inline-block;width:12px;border-top:1px dashed #d97706;vertical-align:3px"></i> 融资 / 资本事件</span>':''}</div>
     ${ghChart(r,F)}
     <div style="font-size:11.5px;color:var(--muted);margin:10px 0 2px">每月提交数（最后一根是 12 月 1–12 日，不完整）</div>
     ${ghBars(r)}
     <div style="color:var(--faint);font-size:11.5px;margin-top:8px">读图提醒：曲线突然断崖或跳升，常见原因是仓库拆分、合并或迁移（例如把集成代码挪到独立仓库），不一定是开发者真的离开或涌入。只统计这一个仓库，公司其他仓库的活动不在内。</div>
   </div>
   <div class="sec"><h3>同期的融资与资本事件</h3>${F.length?`<div class="rltl">${F.map((f,k)=>`<div class="rlev" style="grid-template-columns:118px 1fr"><div class="d" style="white-space:nowrap">${k+1} · ${esc(f.d)}</div><div>${esc(f.t)} ${f.sec?'<span class="pill warn" style="font-size:10px">二手</span>':''} ${f.src?`<a href="${esc(f.src)}" target="_blank" rel="noopener" class="sref">[来源]</a>`:''}</div></div>`).join('')}</div>
     <div style="color:var(--faint);font-size:11.5px;margin-top:8px">两条线并列展示，不代表因果。融资信息来自"公开融资与并购"切换。</div>
     <button class="btn ghost sm" id="ghtoreal" style="margin-top:10px">查看这家公司的全部融资信息</button>`
     :'<div style="color:var(--faint)">这家公司还没有收录进"公开融资与并购"，暂无经过核实的融资事件。</div>'}</div>`;
  el('scrim').classList.add('on');el('drawer').classList.add('on');el('drawer').scrollTop=0;
  const bt=el('ghtoreal');if(bt)bt.onclick=()=>{goView('real');openRealDrawer(r.rid);};
}

// ---------- 视图框架：表头/时光机只渲染一次，拖动时只刷新 #vbody ----------
const VIEWS={
  overview:{tm:true,head:()=>headHtml('概览 Overview','全球 AI 行业 · 13 个领域 · 9 个地区 —— 管道、领域与地区热度、本期新信号、事后验证，所有数字都只用所选时点及之前看得到的数据','<button class="btn" id="ovAct">查看全部 Act now →</button>'),wireHead:()=>{el('ovAct').onclick=()=>{recFilter='Act now';filterSector='All';goView('companies');};},body:ovBody,wire:ovWire},
  companies:{tm:true,head:coHead,wireHead:coWireHead,body:coBody,wire:coWire},
  events:{tm:true,head:()=>headHtml('交易信号','新任 CFO、审计升级、13D、战略评估、债务到期…… 这些事件往往比投行电话早 6–12 个月'),body:evBody,wire:evWire},
  pipeline:{tm:false,head:()=>headHtml('交易管道 Pipeline','按"现在"的数据展示；只有时机层面的判断会调整时机模型，每次调整都有记录、可重置'),body:plBody,wire:plWire},
  case:{tm:false,head:()=>headHtml('历史案例','回看一个已成交案例：信号何时出现、系统何时识别、最后怎么成交'),body:caseBody,wire:caseWire},
  backtest:{tm:false,head:btHead,wireHead:()=>{el('robBtn').onclick=runRobust;},body:btBody,wire:btWire},
  method:{tm:false,head:()=>headHtml('方法论 Methodology','每一条都对应代码里实际实现的逻辑，以及它的局限'),body:mdBody},
  real:{tm:false,head:rlHead,wireHead:rlWireHead,body:rlBody,wire:rlWire},
  gh:{tm:false,head:ghHead,wireHead:ghWireHead,body:ghBody,wire:ghWire},
};
// 左侧 5 个入口，其中 3 个用页内切换合并原来的页面。内部仍按原来的 9 个视图 id 路由，
// 所以所有跳转（链接、按钮、⌘K）只需 goView(原视图 id)，就会打开对应入口并选中对应的页内切换。
// 第一个子视图是该入口的默认切换；时光机仍由各视图自己的 tm 决定。
const NAV_GROUPS=[
  {label:'概览（演示）',views:[['overview','概览']]},
  {label:'标的筛选（演示）',views:[['companies','公司列表'],['events','交易信号']]},
  {label:'交易管道（演示）',views:[['pipeline','交易管道']]},
  {label:'模型验证（演示）',views:[['case','历史案例'],['backtest','回测'],['method','方法论']]},
  {label:'真实数据',views:[['real','公开融资与并购'],['gh','GitHub 开发活跃度']]},
];
const groupOf=v=>NAV_GROUPS.find(g=>g.views.some(([id])=>id===v));
function subTabs(){const g=groupOf(view);if(!g||g.views.length<2)return '';
  return `<div class="subtabs" role="tablist" aria-label="${esc(g.label)}">${g.views.map(([id,l])=>`<button role="tab" data-sub="${id}" aria-selected="${id===view}" class="${id===view?'on':''}">${esc(l)}</button>`).join('')}</div>`;}
function render(){const V=VIEWS[view];el('main').innerHTML=`${subTabs()}<div id="vhead">${V.head()}</div>${V.tm?`<div id="vtm">${tmBar()}</div>`:''}<div id="vbody"></div>`;
  el('main').querySelectorAll('[data-sub]').forEach(b=>b.onclick=()=>{if(b.dataset.sub!==view)goView(b.dataset.sub);});
  V.wireHead&&V.wireHead();if(V.tm)wireTM();renderBody();}
function renderBody(){const V=VIEWS[view],t0=performance.now();el('vbody').innerHTML=V.body();V.wire&&V.wire();lastMs=performance.now()-t0;renderObs();}
function goView(v){stopPlay();view=v;const g=groupOf(v);document.querySelectorAll('.nav button').forEach(x=>x.classList.toggle('on',groupOf(x.dataset.v)===g));render();window.scrollTo(0,0);}
document.querySelectorAll('.nav').forEach(n=>n.addEventListener('click',e=>{const b=e.target.closest('button');if(b)goView(b.dataset.v);}));

// ---------- 时光机 ----------
function tmLabel(){return tm>=NOW?'<b>现在</b>':`<b>${NOW-tm} 个月前</b>`;}
function tmBar(){return `<div class="tm"><button class="play" id="tmplay">${playTimer?'暂停':'按月回看'}</button>
  <span class="lbl">历史时点：<span id="tmlbl">${tmLabel()}</span></span>
  <input type="range" min="${E.T_MIN}" max="${NOW}" value="${tm}" id="tmr" aria-label="历史时点"/>
  <span class="now">不使用未来信息：特征、校准、权重学习都只用所选时点及之前的数据</span></div>`;}
function wireTM(){const r=el('tmr');r.oninput=()=>setTm(+r.value);el('tmplay').onclick=togglePlay;}
function setTm(v){tm=clamp(v,E.T_MIN,NOW);const r=el('tmr');if(r&&+r.value!==tm)r.value=tm;const l=el('tmlbl');if(l)l.innerHTML=tmLabel();renderBody();}
function togglePlay(){if(playTimer){stopPlay();return;}if(tm>=NOW)setTm(E.T_MIN);el('tmplay').textContent='暂停';playTimer=setInterval(()=>{if(tm>=NOW){stopPlay();return;}setTm(tm+1);},400);}
function stopPlay(){if(playTimer){clearInterval(playTimer);playTimer=null;}const b=el('tmplay');if(b)b.textContent='按月回看';}

function renderObs(){
  const S=E.snapshot(tm),Rr=R(),live=S.rows.filter(r=>r.state==='live'),bt=btReady?E.backtest():null;
  el('obs').innerHTML=`
   <div><span>数据</span><b class="n">合成 · seed 42</b></div>
   <div><span>覆盖公司</span><b>${DATA.length}</b></div>
   <div><span>所选时点未交易</span><b>${live.length}</b></div>
   <div><span>数据覆盖率</span><b>${Math.round(meanA(S.rows.map(r=>r.coverage))*100)}%</b></div>
   <div><span>校准样本 / 正例</span><b>${Rr.cal.ok?Rr.cal.n+' / '+Rr.cal.pos:'<span class="faint">不足</span>'}</b></div>
   <div><span>回测 AUC（默认）</span><b>${bt?bt.models[0].mean.toFixed(3):'…'}</b></div>
   <div><span>本次渲染</span><b>${lastMs.toFixed(0)} ms</b></div>`;
}

// 事后验证：某家上市场的公司，在此之前是否进入过前 10%
const entryOf=c=>{let o=null;for(const e of c.events)if((e.type==='banker'||e.type==='deal')&&e.month<=tm&&(o==null||e.month<o))o=e.month;return o;};
function validate(c,o){let lead=null,best=1;for(let u=Math.max(E.T_MIN,o-H);u<=o-1;u++){const x=R(u).byId.get(c.id);if(!x||x.r.state!=='live')continue;best=Math.min(best,x.topFrac);if(x.topFrac<=E.TOP&&lead==null)lead=o-u;}return {lead,best};}

// ================= 概览 =================
function ovBody(){
  const Rr=R(),items=Rr.items;
  const act=items.filter(x=>x.rec==='Act now').sort((a,b)=>evScore(b)-evScore(a)),watch=items.filter(x=>x.rec==='Watch');
  let newAct=[];if(tm>E.T_MIN){const prev=R(tm-1);newAct=act.filter(x=>{const p=prev.byId.get(x.r.id);return !p||p.rec!=='Act now';});}
  const recent=DATA.map(c=>({c,o:entryOf(c)})).filter(z=>z.o!=null&&tm-z.o<H&&z.o>E.T_MIN).map(z=>({...z,v:validate(z.c,z.o),proc:z.c.events.some(e=>e.type==='banker'&&e.month<=tm)?'拍卖':'独家'})).sort((a,b)=>b.o-a.o);
  const flagged=recent.filter(z=>z.v.lead!=null).length;
  const st={New:0,Watching:0,Contacted:0,Passed:0};DATA.forEach(c=>st[statusOf(c)]++);const fmax=Math.max(1,...Object.values(st));
  const bySec={};Rr.live.forEach(x=>(bySec[x.r.co.sector]=bySec[x.r.co.sector]||[]).push(x));
  const S=E.snapshot(tm);
  const secs=Object.entries(bySec).map(([k,a])=>({k,n:a.length,v:Rr.cal.ok?meanA(a.map(x=>x.lift)):meanA(a.map(x=>x.score))/50,act:a.filter(x=>x.rec==='Act now').length,deals:S.rows.filter(r=>r.co.sector===k&&r.deal&&r.doneAgo<12).length})).sort((a,b)=>b.v-a.v);
  const byReg={};Rr.live.forEach(x=>(byReg[x.r.co.region]=byReg[x.r.co.region]||[]).push(x));
  const regs=Object.entries(byReg).map(([k,a])=>({k,n:a.length,v:Rr.cal.ok?meanA(a.map(x=>x.lift)):meanA(a.map(x=>x.score))/50,deals:S.rows.filter(r=>r.co.region===k&&r.deal&&r.doneAgo<12).length})).sort((a,b)=>b.v-a.v);
  const heatA=v=>clamp(0.1+(v-0.6)*0.4,0.08,0.7),heat=v=>`rgba(56,189,248,${heatA(v)})`,heatK=v=>'';
  const follow=items.filter(x=>x.r.state==='live'&&(['Watching','Contacted'].includes(statusOf(x.r.co))||x.rec==='Act now')).sort((a,b)=>evScore(b)-evScore(a)).slice(0,7);
  const feed=E.eventsAt(tm,6).filter(z=>!['addon','litigation'].includes(z.e.type)).slice(0,7);
  const item=(id,name,meta,badge)=>`<div class="ovitem" data-open="${id}" tabindex="0">${badge}<span class="ovname">${esc(name)}</span><span class="ovmeta">${meta}</span></div>`;
  const pb=x=>`<span class="ovbadge" style="background:${REC[x.rec]}22;color:${REC[x.rec]}">${x.p!=null?pct(x.p):Math.round(x.score)}</span>`;
  return `
   <div class="kpis">
     <div class="kpi"><div class="k">立即行动 Act now</div><div class="v" style="color:var(--act)">${act.length}<span style="font-size:15px;color:#047857"> + ${items.filter(x=>x.rec==='Prop').length}</span></div><div class="d n">四道门槛全过 + 仅独家成交可达标</div></div>
     <div class="kpi"><div class="k">时机好，但不合适</div><div class="v" style="color:#dc2626">${items.filter(x=>x.rec==='Price'||x.rec==='Size').length}</div><div class="d n">价格/回报或规模不匹配</div></div>
     <div class="kpi"><div class="k">值得买，先建立关系</div><div class="v" style="color:#0284c7">${items.filter(x=>x.rec==='Nurture').length}</div><div class="d n">近期不太会卖</div></div>
     <div class="kpi"><div class="k">近 12 月进入交易流程 · 提前识别</div><div class="v">${flagged}<span class="faint" style="font-size:15px"> / ${recent.length}</span></div><div class="d n">进入交易前曾排在前 10%</div></div>
   </div>
   ${caseBanner()}
   <div class="ovgrid">
     <div class="ovcard"><div class="ovh">独家机会 <span class="faint" style="font-weight:400">· 进入交易流程的概率 × 同类独家比例 × 引荐路径</span></div>
       ${Rr.live.slice().sort((a,b)=>(b.propOpp||0)-(a.propOpp||0)).slice(0,6).map(x=>item(x.r.id,x.r.co.name,`独家可能 ${pct(x.propChance,0)} · ${x.path?x.path.level+'路径':'无路径'} · ${recLabel(x.rec)}`,pb(x))).join('')}
       <div class="hint">独家交易不只是公司的属性，而是"时机 + 渠道"共同创造的：早知道、又有人能引荐，才谈得到独家。</div>
     </div>
     <div class="ovcard"><div class="ovh">本期新进 Act now</div>
       ${newAct.length?newAct.slice(0,5).map(x=>item(x.r.id,x.r.co.name,`${SZ[x.r.co.sector]} · EBITDA ${money(x.r.ebitda)} · IRR ${irrTxt(lboOf(x).irr)}`,pb(x))).join(''):'<div class="hint">本期没有新进入 Act now 的公司。</div>'}
       <div class="ovh" style="margin-top:16px">交易管道 <span class="faint" style="font-weight:400">· 当前状态</span></div>
       ${[['New','覆盖中','#0284c7'],['Watching','重点跟踪','#d97706'],['Contacted','已接触','#059669'],['Passed','已 Pass','#6b7280']].map(([k,zh,col])=>`<div class="funnelrow"><span class="fnl">${zh}</span><div class="fnbar"><div class="fnfill" style="width:${Math.max(4,st[k]/fmax*100)}%;background:${col}"></div></div><span class="fnn">${st[k]}</span></div>`).join('')}
     </div>
   </div>
   <div class="ovgrid">
     <div class="ovcard"><div class="ovh">事后验证 · 近 12 个月进入交易的公司</div>
       ${recent.length?recent.slice(0,7).map(z=>item(z.c.id,z.c.name,(z.v.lead!=null?`<span style="color:var(--good)">✓ 提前 ${z.v.lead} 个月进入前 10%</span>`:`<span style="color:#dc2626">✗ 未提前识别（最好排前 ${Math.round(z.v.best*100)}%）</span>`)+` · ${z.proc}`,`<span class="ovbadge" style="background:#fb923c22;color:#ea580c">${agoTxt(tm-z.o)}</span>`)).join(''):'<div class="hint">该时点之前 12 个月内没有公司进入交易。</div>'}
       <div class="hint">失手的案例也会列出来。完整统计见「回测」。</div>
     </div>
     <div class="ovcard"><div class="ovh">最新触发事件 <span class="faint" style="font-weight:400">· 近 6 个月</span></div>
       ${feed.map(z=>item(z.co.id,z.co.name,`${E.EVT[z.e.type]} · ${agoTxt(z.ago)}`,evIcon[z.e.type])).join('')||'<div class="hint">暂无</div>'}
     </div>
   </div>
   <div class="ovgrid">
     <div class="ovcard"><div class="ovh">AI 领域热度 <span class="faint" style="font-weight:400">· ${Rr.cal.ok?'未交易公司进入交易流程概率的平均倍数':'平均得分 ÷ 50'}</span></div>
       <div class="heatwrap">${secs.map(s=>`<div class="heatcell${heatK(s.v)}" style="background:${heat(s.v)}" data-sec="${esc(s.k)}" title="${esc(SZ[s.k])} · ${s.n} 家 · 近 12 月 ${s.deals} 笔交易"><div class="hcname">${esc(SZ[s.k])}</div><div class="hcv">×${s.v.toFixed(2)}</div><div class="hcn">${s.n} 家 · 近 12 月成交 ${s.deals}</div></div>`).join('')}</div>
       <div class="ovh" style="margin-top:14px">地区热度</div>
       <div class="heatwrap">${regs.map(s=>`<div class="heatcell${heatK(s.v)}" style="background:${heat(s.v)}" data-reg="${esc(s.k)}" title="${esc(RZ[s.k])} · ${s.n} 家 · 近 12 月 ${s.deals} 笔交易"><div class="hcname">${esc(RZ[s.k])}</div><div class="hcv">×${s.v.toFixed(2)}</div><div class="hcn">${s.n} 家 · 近 12 月成交 ${s.deals}</div></div>`).join('')}</div>
     </div>
     <div class="ovcard"><div class="ovh">⏰ 待跟进 <span class="faint" style="font-weight:400">· 重点跟踪 / 已接触 / Act now</span></div>
       ${follow.map(x=>item(x.r.id,x.r.co.name,`${STATUS_ZH[statusOf(x.r.co)]} · ${recLabel(x.rec)} · IRR ${irrTxt(lboOf(x).irr)}`,pb(x))).join('')||'<div class="hint">暂无</div>'}
     </div>
   </div>`;
}
function ovWire(){
  el('vbody').querySelectorAll('[data-open]').forEach(d=>d.onclick=()=>openDrawer(+d.dataset.open));
  el('vbody').querySelectorAll('.heatcell[data-sec]').forEach(d=>d.onclick=()=>{filterSector=d.dataset.sec;filterRegion='All';recFilter=null;goView('companies');});
  el('vbody').querySelectorAll('.heatcell[data-reg]').forEach(d=>d.onclick=()=>{filterRegion=d.dataset.reg;filterSector='All';recFilter=null;goView('companies');});
  el('vbody').querySelectorAll('[data-case]').forEach(a=>a.onclick=()=>goView('case'));
}
function caseBanner(){const cs=E.caseStudies();if(!cs.length)return '';const c=cs[0];
  return `<div class="callout" style="border-left-color:var(--acc2);background:rgba(56,189,248,.06);border-color:rgba(56,189,248,.25)"><b>从一个案例讲起：</b>${esc(c.co.name)}（${esc(OZ[c.co.own])}）在进入交易前 <b>${c.lead} 个月</b>就被系统排进前 10%，最终以${c.process==='proprietary'?'<b>独家</b>':'拍卖'}方式成交${c.deal&&c.deal.mult?`，${c.deal.mult}× EBITDA`:''}。 <a data-case style="cursor:pointer">打开历史案例 →</a></div>`;}

// ================= 标的雷达 =================
function thesisBar(){
  const sel=(id,opts,ph,cur)=>`<select class="ctrl" id="${id}"><option value="Any">${ph}</option>${opts.map(([v,l])=>`<option value="${esc(v)}" ${cur===v?'selected':''}>${esc(l)}</option>`).join('')}</select>`;
  const t=thesis||{};
  const chips=thesis?[...thesis.sectors.map(s=>SZ[s]),...thesis.owners.map(o=>OZ[o]),...thesis.sizes.map(s=>SIZE_ZH[s].split('（')[0]),...(thesis.regions.length>=9?['全球']:thesis.regions.map(r=>RZ[r]))]:[];
  return `<div class="thesis">
    <input id="thinput" value="${esc(t.text||'')}" placeholder='投资论点：例如 "北美或以色列创始人控股的 AI 安全与智能体基础设施，核心中型市场"（会自动解析）'/>
    ${sel('thSector',SEC.map(s=>[s,SZ[s]]),'AI 领域 · 不限',t.selSector)}${sel('thOwner',Object.entries(OZ),'股东类型 · 不限',t.selOwner)}${sel('thSize',Object.entries(SIZE_ZH).map(([k,v])=>[k,v.split('（')[0]]),'规模 · 不限',t.selSize)}
    <button class="btn" id="thGo">匹配论点</button>${thesis?'<button class="btn ghost" id="thClear">清除</button>':''}
  </div>${thesis?`<div class="thesis chips">已识别：${chips.length?chips.map(c=>`<span class="pill fit">${esc(c)}</span>`).join(''):'<span class="faint">未识别到条件</span>'} <span class="faint">· 论点只影响"匹配分"，不改变进入交易流程的概率与吸引力</span></div>`:''}`;
}
function coHead(){
  return headHtml('标的筛选','谁会在 12 个月内进入交易（时机）× 买进来能改善什么（吸引力）',`
    <select class="ctrl" id="fsec"><option value="All">全部 AI 领域</option>${DR.LAYERS.map(L=>`<optgroup label="${esc(L.name)}">${L.sectors.map(s=>`<option value="${esc(s)}" ${s===filterSector?'selected':''}>${esc(SZ[s])}</option>`).join('')}</optgroup>`).join('')}</select>
    <select class="ctrl" id="freg"><option value="All">全部地区</option>${DR.REGIONS.map(r=>`<option value="${esc(r)}" ${r===filterRegion?'selected':''}>${esc(RZ[r])}</option>`).join('')}</select>
    <select class="ctrl" id="fsort">${[['rec','排序：推荐优先'],['prop','排序：独家机会'],['irr','排序：基准 IRR'],['p','排序：进入交易流程的概率'],['attr','排序：投资吸引力'],['fit','排序：论点匹配优先'],['cov','排序：数据覆盖度']].map(([v,l])=>`<option value="${v}" ${sortKey===v?'selected':''}>${l}</option>`).join('')}</select>
    <div class="tgl" id="wmode" title="自适应：样本足够时用 walk-forward 学习到的权重"><button data-m="adaptive" class="${weightMode==='adaptive'?'on':''}">自适应权重</button><button data-m="expert" class="${weightMode==='expert'?'on':''}">专家权重</button></div>`)+thesisBar();
}
function coWireHead(){
  el('fsec').onchange=e=>{filterSector=e.target.value;pageSize=40;renderBody();};
  el('freg').onchange=e=>{filterRegion=e.target.value;pageSize=40;renderBody();};
  el('fsort').onchange=e=>{sortKey=e.target.value;renderBody();};
  el('wmode').querySelectorAll('button').forEach(b=>b.onclick=()=>{weightMode=b.dataset.m;persist();render();});
  const go=()=>{
    const text=el('thinput').value.trim(),p=parseThesis(text),sS=el('thSector').value,sO=el('thOwner').value,sZ=el('thSize').value;
    if(sS!=='Any')p.sectors.add(sS);if(sO!=='Any')p.owners.add(sO);if(sZ!=='Any')p.sizes.add(sZ);
    thesis={text,selSector:sS,selOwner:sO,selSize:sZ,sectors:[...p.sectors],owners:[...p.owners],sizes:[...p.sizes],regions:[...p.regions]};
    sortKey='fit';render();
  };
  el('thGo').onclick=go;el('thinput').onkeydown=e=>{if(e.key==='Enter')go();};
  const cl=el('thClear');if(cl)cl.onclick=()=>{thesis=null;if(sortKey==='fit')sortKey='rec';render();};
}
function fundStrip(){return `<div class="wstrip"><span>基金参数：</span>单笔股权 $<input class="fin" id="fmin" type="number" min="0" value="${FUND.checkMin}"/>–<input class="fin" id="fmax" type="number" min="0" value="${FUND.checkMax}"/>M · 基准 IRR 门槛（hurdle rate） <input class="fin" id="fhur" type="number" min="0" max="60" value="${Math.round(FUND.hurdle*100)}"/>% <span class="faint">· 只影响推荐分类，不影响时机模型；⌘K 里有大型 / 上中型 / 中型基金预设</span></div>`;}
function setFundUI(f){E.setFund(f);store.set('fund',{checkMin:FUND.checkMin,checkMax:FUND.checkMax,hurdle:FUND.hurdle});}
function weightStrip(){const w=activeW(tm);return `<div class="wstrip"><span>进入交易流程的概率权重：</span>${FK.map(k=>`<span class="wchip"><i style="display:inline-block;width:8px;height:8px;border-radius:2px;background:${FCOL[k]};margin-right:5px"></i>${FNAME[k].short} <b>${Math.round(w[k]*100)}%</b></span>`).join('')}<span class="faint">· ${esc(weightSource(tm))}</span></div>`;}
function coBody(){
  const Rr=R();let items=Rr.items;const cnt=k=>Rr.items.filter(x=>x.rec===k).length;
  if(filterSector!=='All')items=items.filter(x=>x.r.co.sector===filterSector);
  if(filterRegion!=='All')items=items.filter(x=>x.r.co.region===filterRegion);
  if(recFilter)items=items.filter(x=>x.rec===recFilter);
  const fn={rec:recScore,ev:evScore,prop:x=>x.propOpp||0,irr:x=>x.lbo?x.lbo.irr:-9,p:x=>x.score,attr:x=>x.r.attr,fit:x=>(fitScore(x)??0)*1000+recScore(x),cov:x=>x.r.coverage*1000+x.score}[sortKey]||recScore;
  const live=items.filter(x=>x.r.state==='live').sort((a,b)=>fn(b)-fn(a));
  const auction=items.filter(x=>x.r.state==='auction'),done=items.filter(x=>x.r.state==='done').sort((a,b)=>a.r.doneAgo-b.r.doneAgo);
  return `
   <div class="kpis">
     <div class="kpi"><div class="k">立即行动 Act now</div><div class="v" style="color:var(--act)">${cnt('Act now')}<span style="font-size:15px;color:#047857"> + ${cnt('Prop')}</span></div><div class="d n">四道门槛全过 + 仅独家成交可达标</div></div>
     <div class="kpi"><div class="k">时机好，但不合适</div><div class="v" style="color:#dc2626">${cnt('Price')}<span class="faint" style="font-size:15px"> + ${cnt('Size')}</span></div><div class="d n">价格/回报不达标 + 规模不匹配</div></div>
     <div class="kpi"><div class="k">值得买，先建立关系</div><div class="v" style="color:#0284c7">${cnt('Nurture')}</div><div class="d n">回报与规模合适，近期不太会卖</div></div>
     <div class="kpi"><div class="k">12 个月进入交易流程的基准率</div><div class="v">${Rr.cal.ok?pct(Rr.cal.base):'—'}</div><div class="d n">${Rr.cal.ok?Rr.cal.n+' 个已揭晓样本':'样本不足'} · 拍卖 ${cnt('Auction')} / 已交易 ${cnt('Done')}</div></div>
   </div>
   ${fundStrip()}
   ${weightStrip()}
   ${recFilter?`<span class="filterchip" id="rfclear">仅显示 ${recLabel(recFilter)} ✕</span>`:''}
   <div class="list" id="list">${live.slice(0,pageSize).map((x,i)=>coRow(x,i)).join('')||'<div class="empty">该筛选下没有公司</div>'}</div>
   ${live.length>pageSize?`<button class="more" id="more">显示更多（还有 ${live.length-pageSize} 家）</button>`:''}
   ${auction.length&&!recFilter?`<details class="lategrp"><summary>拍卖中 · ${auction.length} 家（投行已启动流程，不再是独家机会）</summary><div class="list" style="margin-top:8px">${auction.map(x=>coRow(x,0,true)).join('')}</div></details>`:''}
   ${done.length&&!recFilter?`<details class="lategrp"><summary>已交易 · ${done.length} 家</summary><div class="list" style="margin-top:8px">${done.map(x=>coRow(x,0,true)).join('')}</div></details>`:''}
   ${compareBar()}`;
}
function coRow(x,i,isLate){
  const c=x.r.co,{ev,risks}=E.explain(x),fit=fitScore(x),lb=isLate?null:lboOf(x);
  const sigs=ev.filter(e=>e.lead||e.ago<=3).slice(0,3).map(e=>`<span class="sig">${esc(e.label)}</span>`).join('');
  return `<div class="row" data-id="${c.id}" tabindex="0">
    <div class="top">
      <div class="rank">${isLate?'':'#'+(i+1)}</div>
      <label class="cmpchk" title="加入对比" onclick="event.stopPropagation()"><input type="checkbox" data-cmp="${c.id}" ${compare.has(c.id)?'checked':''}></label>
      ${probBadge(x)}
      <div style="min-width:0">
        <div class="coname">${esc(c.name)}</div>
        <div class="meta"><span class="pill" title="主领域 · 细分方向">${esc(SZ[c.sector])} · ${esc(c.subsector)}</span>${c.platform?`<span class="pill plat" title="横跨：${esc(c.alsoIn.map(z=>SZ[z]).join('、'))}">大型平台</span>`:''}<span class="pill">${esc(ownerPill(x.r))}</span><span class="pill">${esc(RZ[c.region])}</span>
          <span class="pill" title="${x.r.marginEst?'利润率为行业中位数估计':'EBITDA = 估计收入 × 利润率'}">EBITDA ${money(x.r.ebitda)}${x.r.marginEst?'*':''}</span>
          <span class="attrchip" title="财务质量 45% + 价值创造 30% + 杠杆承受力 25%">吸引力 ${Math.round(x.r.attr)}</span>
          ${!isLate&&x.propChance!=null?`<span class="pill ${x.access==='proprietary'?'prop':''}" title="同类公司历史独家成交比例；路径：${x.path?x.path.level:'无'}">${x.access==='proprietary'?'有独家机会 · ':'预计拍卖 · '}独家可能 ${pct(x.propChance,0)}${x.path?' · '+x.path.level+'路径':' · 无路径'}</span>`:''}
          ${x.r.coverage<0.7?`<span class="pill warn">覆盖 ${Math.round(x.r.coverage*100)}%</span>`:''}
          ${fit!=null?`<span class="pill fit">匹配 ${fit}</span>`:''}</div>
      </div>
      ${miniFactors(x)}
      <div class="rec">${recTag(x.rec)}${lb?`<div class="win eq" title="默认假设下的基准情景；${FUND.name}单笔区间 $${FUND.checkMin}–${FUND.checkMax}M、IRR 门槛 ${pct(FUND.hurdle,0)}"><span style="color:${irrColor(lb.irr)}">IRR ${irrTxt(lb.irr)}</span> · <span style="color:${lb.inFund?'var(--muted)':'#d97706'}">股权 ${money(lb.Eq0)}${lb.inFund?'':(lb.Eq0>FUND.checkMax?' ↑':' ↓')}</span></div>`:''}</div>
    </div>
    <div class="sigrow">${sigs||'<span class="sig" style="opacity:.5">暂无突出的先行事件</span>'}${risks.slice(0,1).map(r=>`<span class="sig risk">${esc(r)}</span>`).join('')}</div>
  </div>`;
}
function coWire(){
  el('vbody').querySelectorAll('.row').forEach(r=>{r.onclick=()=>openDrawer(+r.dataset.id);r.onkeydown=e=>{if(e.key==='Enter')openDrawer(+r.dataset.id);};});
  el('vbody').querySelectorAll('input[data-cmp]').forEach(ch=>ch.onchange=()=>{const id=+ch.dataset.cmp;if(ch.checked){if(compare.size>=4){ch.checked=false;toast('最多对比 4 家');return;}compare.add(id);}else compare.delete(id);renderCompareBar();});
  const m=el('more');if(m)m.onclick=()=>{pageSize+=40;renderBody();};
  const rf=el('rfclear');if(rf)rf.onclick=()=>{recFilter=null;renderBody();};
  const fw=()=>{const a=+el('fmin').value,b=+el('fmax').value,h=+el('fhur').value;if(!(a>=0&&b>a&&h>0))return;setFundUI({checkMin:a,checkMax:b,hurdle:h/100});renderBody();};
  ['fmin','fmax','fhur'].forEach(id=>el(id).onchange=fw);
  renderCompareBar();
}
function compareBar(){return `<div id="cmpbar" class="cmpbar"><span class="cmpn"></span><div class="cmpchips" id="cmpchips"></div><button class="btn" id="cmpgo">并排对比</button><button class="btn ghost" id="cmpclr">清空</button></div>`;}
function renderCompareBar(){
  const bar=el('cmpbar');if(!bar)return;
  bar.classList.toggle('on',compare.size>0);
  bar.querySelector('.cmpn').innerHTML=`已选 <b>${compare.size}</b> / 4 家`;
  bar.querySelector('#cmpchips').innerHTML=[...compare].map(id=>`<span class="cmpchip">${esc(E.byId.get(id).name)} <i data-rm="${id}">✕</i></span>`).join('');
  bar.querySelector('#cmpgo').disabled=compare.size<2;
  bar.querySelectorAll('[data-rm]').forEach(x=>x.onclick=()=>{compare.delete(+x.dataset.rm);const ch=document.querySelector(`input[data-cmp="${x.dataset.rm}"]`);if(ch)ch.checked=false;renderCompareBar();});
  bar.querySelector('#cmpgo').onclick=openCompare;
  bar.querySelector('#cmpclr').onclick=()=>{compare.clear();document.querySelectorAll('input[data-cmp]').forEach(c=>c.checked=false);renderCompareBar();};
}

// ================= 触发事件 =================
// 引擎证据里的 emoji 只在界面上换成文字徽标；model.js 不改
const EVB={'👔':'CFO','🧾':'审计','📋':'招聘','📣':'13D','🏛️':'评估','⏳':'年龄','⌛':'持有','🏦':'债务','📉':'降级','🧩':'并购','📈':'增长','🔔':'投行','✅':'成交'};
const evBadge=ic=>{const t=EVB[ic]||EVB[String(ic).replace(/\uFE0F/g,'')];return t?`<span class="evi${t==='成交'?' ok':['13D','降级','投行','债务'].includes(t)?' alert':''}">${t}</span>`:'';};
const evIcon={cfo:'<span class="evi">CFO</span>',auditor:'<span class="evi">审计</span>',activist:'<span class="evi alert">13D</span>',review:'<span class="evi">评估</span>',downgrade:'<span class="evi alert">降级</span>',addon:'<span class="evi">并购</span>',banker:'<span class="evi alert">投行</span>',deal:'<span class="evi ok">成交</span>',litigation:'<span class="evi">诉讼</span>'};
function evText(z){const e=z.e,c=z.co;
  switch(e.type){
    case 'cfo':return `新任 CFO ${esc(e.name)}（来自${esc(e.from)}）`;
    case 'auditor':return '审计机构由区域所升级为四大';
    case 'activist':return `${esc(e.fund)} 提交 13D，持股 ${e.stake}%`;
    case 'review':return `母公司 ${esc(c.parent)} 宣布对该业务进行战略评估`;
    case 'downgrade':return '信用评级下调';
    case 'addon':return '完成一笔补强并购';
    case 'banker':return `据报道聘请 ${esc(e.bank)} 启动出售流程`;
    case 'deal':return `被 ${esc(e.buyer)} 收购（${e.process==='auction'?'拍卖':'独家'}）`;
    case 'litigation':return '新增未决诉讼';
  }return '';}
function evBody(){
  const all=E.eventsAt(tm,12),Rr=R();
  const types=[['all','全部'],['cfo','新任 CFO'],['auditor','审计升级'],['activist','13D'],['review','战略评估'],['downgrade','评级下调'],['addon','补强并购'],['banker','聘请投行'],['deal','交易完成']];
  const rows=all.filter(z=>evFilter==='all'||z.e.type===evFilter);
  const leadTypes=['cfo','auditor','activist','review'];
  return `
   <div class="segbar">${types.map(([k,l])=>`<button class="seg ${evFilter===k?'on':''}" data-ef="${k}">${l} · ${all.filter(z=>k==='all'||z.e.type===k).length}</button>`).join('')}</div>
   <div class="kpis">
     <div class="kpi"><div class="k">近 12 个月先行事件</div><div class="v">${all.filter(z=>leadTypes.includes(z.e.type)).length}</div><div class="d n">新任 CFO / 审计升级 / 13D / 战略评估</div></div>
     <div class="kpi"><div class="k">进入拍卖</div><div class="v" style="color:var(--auction)">${all.filter(z=>z.e.type==='banker').length}</div><div class="d n">此时再进场已是竞标</div></div>
     <div class="kpi"><div class="k">完成交易</div><div class="v" style="color:var(--late)">${all.filter(z=>z.e.type==='deal').length}</div><div class="d n">其中独家 ${all.filter(z=>z.e.type==='deal'&&z.e.process==='proprietary').length} 笔</div></div>
     <div class="kpi"><div class="k">最常见的买方</div><div class="v" style="font-size:15px;margin-top:9px">${(()=>{const m={};all.filter(z=>z.e.type==='deal').forEach(z=>m[z.e.buyerType]=(m[z.e.buyerType]||0)+1);return `PE ${m.sponsor||0} · 产业 ${m.strategic||0}`;})()}</div><div class="d n">近 12 个月</div></div>
   </div>
   ${rows.slice(0,evPage).map(z=>{const x=Rr.byId.get(z.co.id);return `<div class="evrow"><span class="ic">${evIcon[z.e.type]}</span><span class="tp">${E.EVT[z.e.type]}</span>
     <span class="tx"><b data-open="${z.co.id}">${esc(z.co.name)}</b> <span class="faint">· ${esc(SZ[z.co.sector])} · ${esc(OZ[z.co.own])}</span><br><span class="muted">${evText(z)}</span></span>
     ${x?recTag(x.rec):''}<span class="ag">${agoTxt(z.ago)}</span></div>`;}).join('')||'<div class="empty">该时点之前 12 个月内没有此类事件</div>'}
   ${rows.length>evPage?`<button class="more" id="evmore">显示更多（还有 ${rows.length-evPage} 条）</button>`:''}
   <div class="hint">生产环境：人事变动来自授权人物数据，13D 来自 SEC EDGAR，评级来自评级机构，交易来自 PitchBook / Capital IQ。演示环境全部为合成数据。</div>`;
}
function evWire(){
  el('vbody').querySelectorAll('.seg').forEach(b=>b.onclick=()=>{evFilter=b.dataset.ef;evPage=60;renderBody();});
  const em=el('evmore');if(em)em.onclick=()=>{evPage+=60;renderBody();};
  el('vbody').querySelectorAll('[data-open]').forEach(a=>a.onclick=()=>openDrawer(+a.dataset.open));
}

// ================= 交易管道 =================
function plBody(){
  const Rr=R(NOW),cols={New:[],Watching:[],Contacted:[],Passed:[]};
  DATA.forEach(c=>{const x=Rr.byId.get(c.id);if(x&&x.r.state!=='done')cols[statusOf(c)].push(x);});
  const w=activeW(NOW),passes=fbLog.filter(l=>l.kind==='pass'),touched=Object.keys(statusMap).length;
  return `<div class="callout" style="border-left-color:var(--acc2);background:rgba(56,189,248,.06);border-color:rgba(56,189,248,.25)">管道从空开始：所有公司默认"覆盖中"，只有你的操作会改变状态（已操作 ${touched} 家）。
     <button class="btn ghost sm" id="prefill" style="margin-left:8px">按当前推荐预填（演示）</button> <span class="faint">把 Act now、仅独家成交可达标、建立关系的公司放入"重点跟踪"</span></div>
   <div class="pl4">${Object.entries(cols).map(([k,arr])=>`<div class="plcol">
      <div style="font-weight:650;margin-bottom:10px">${STATUS_ZH[k]} <span class="faint">· ${arr.length}</span></div>
      ${arr.sort((a,b)=>recScore(b)-recScore(a)).slice(0,k==='New'?12:30).map(x=>`<div class="row" data-id="${x.r.id}" style="padding:9px 11px;margin-bottom:7px">
        <div class="coname" style="font-size:13px">${esc(x.r.co.name)}</div>
        <div class="meta"><span class="pill">${esc(SZ[x.r.co.sector])}</span><span style="color:${REC[x.rec]}">${x.p!=null?pct(x.p):recLabel(x.rec)}</span><span>吸引力 ${Math.round(x.r.attr)}</span></div></div>`).join('')||'<div class="hint">暂无</div>'}
      ${arr.length>(k==='New'?12:30)?`<div class="hint">另有 ${arr.length-(k==='New'?12:30)} 家（完整列表见标的筛选）</div>`:''}</div>`).join('')}</div>
    <div class="btgrid" style="margin-top:14px">
      <div class="btcard"><h3>当前生效的权重（进入交易流程的概率）</h3><div class="cap">${esc(weightSource(NOW))}</div>
        <table class="bttable"><tr><th>因子</th><th>基础权重</th><th>你的反馈调整</th><th>生效权重</th></tr>
        ${FK.map(k=>`<tr><td>${FNAME[k].name}</td><td>${(baseW(NOW)[k]*100).toFixed(1)}%</td><td>${fbDelta[k]?((fbDelta[k]>0?'+':'')+(fbDelta[k]*100).toFixed(1)+' pt'):'—'}</td><td><b>${(w[k]*100).toFixed(1)}%</b></td></tr>`).join('')}</table>
        ${hasPref()?`<div class="hint">行业偏好（只影响匹配分）：${Object.entries(sectorPref).filter(([,v])=>v).map(([k,v])=>`${esc(SZ[k])} ${v>0?'+':''}${v}`).join('、')}</div>`:''}
        <button class="btn ghost sm" id="fbreset" style="margin-top:10px">重置反馈与权重</button></div>
      <div class="btcard"><h3>Pass 原因分布</h3><div class="cap">组织学习：我们为什么放弃？只有"近期不会卖"会反馈给时机模型</div>
        ${passes.length?`<table class="bttable"><tr><th>原因</th><th>次数</th><th>是否调整模型</th></tr>${PASS_REASONS.map(([k,l])=>`<tr><td>${l}</td><td>${passes.filter(p=>p.reason===k).length}</td><td class="faint">${k==='nosale'?'调整时机权重':k==='thesis'?'调整行业偏好':'只记录'}</td></tr>`).join('')}</table>`:'<span class="faint">还没有 Pass 记录。</span>'}</div>
      <div class="btcard"><h3>最近的判断记录</h3><div class="cap">每一次权重变化都可以追溯到具体的判断</div>
        <div class="fblog">${fbLog.slice().reverse().slice(0,10).map(l=>`<div><b style="color:var(--ink)">${esc(l.name)}</b> · ${l.kind==='act'?'推进接触':l.kind==='watch'?'重点跟踪':'Pass'}${l.reason?'（'+(PASS_REASONS.find(r=>r[0]===l.reason)||[,''])[1]+'）':''} — ${esc(l.msg)}</div>`).join('')||'<span class="faint">还没有反馈。打开任意公司，在底部给出判断。</span>'}</div></div>
    </div>`;
}
function plWire(){
  el('vbody').querySelectorAll('.row').forEach(r=>r.onclick=()=>openDrawer(+r.dataset.id,NOW));
  el('prefill').onclick=()=>{R(NOW).items.forEach(x=>{if(['Act now','Prop','Nurture'].includes(x.rec)&&!statusMap[x.r.id])statusMap[x.r.id]='Watching';});persist();renderBody();toast('已按当前推荐预填（演示数据）');};
  el('fbreset').onclick=()=>{fbDelta={};sectorPref={};fbLog=[];statusMap={};persist();renderBody();toast('已重置反馈、权重微调与管道状态');};
}

// ================= 案例回放 =================
function caseBody(){
  const cs=E.caseStudies();if(!cs.length)return '<div class="empty">暂无提前识别的案例</div>';
  caseIdx=Math.min(caseIdx,cs.length-1);const c=cs[caseIdx],tl=c.timeline;
  const W=1100,Hh=280,l=44,rr=14,tp=34,b=34,u0=tl[0].u,u1=tl[tl.length-1].u;
  const X=u=>l+(u-u0)/((u1-u0)||1)*(W-l-rr),Y=v=>tp+(1-v/100)*(Hh-tp-b);
  const pts=tl.filter(z=>z.topFrac!=null).map(z=>[X(z.u),Y((1-z.topFrac)*100)]);
  let svg=`<svg viewBox="0 0 ${W} ${Hh}" class="chart">`;
  [0,50,90,100].forEach(v=>{svg+=`<line x1="${l}" x2="${W-rr}" y1="${Y(v)}" y2="${Y(v)}" stroke="${v===90?'#059669':'#e5e7eb'}" ${v===90?'stroke-dasharray="4 3"':''}/><text x="${l-6}" y="${Y(v)}" text-anchor="end" dominant-baseline="middle" class="m">${v}</text>`;});
  svg+=`<text x="${W-rr}" y="${Y(90)-5}" text-anchor="end" class="m" style="fill:#059669">前 10% 阈值</text>`;
  svg+=`<line x1="${X(c.first)}" x2="${X(c.first)}" y1="${tp-6}" y2="${Hh-b}" stroke="#059669"/><text x="${X(c.first)+4}" y="${tp-10}" class="m" style="fill:#059669">首次识别</text>`;
  svg+=`<line x1="${X(c.o)}" x2="${X(c.o)}" y1="${tp-6}" y2="${Hh-b}" stroke="#ea580c"/><text x="${X(c.o)-4}" y="${tp-10}" text-anchor="end" class="m" style="fill:#ea580c">进入交易</text>`;
  svg+=`<polyline points="${pts.map(p=>p.join(',')).join(' ')}" fill="none" stroke="#0284c7" stroke-width="2"/>`+pts.map(p=>`<circle cx="${p[0]}" cy="${p[1]}" r="2.6" fill="#0284c7"/>`).join('');
  c.events.filter(e=>e.month>=u0&&e.month<=u1).forEach((e,i)=>{svg+=`<circle cx="${X(e.month)}" cy="${Hh-b+8}" r="3.5" fill="#d97706"/><text x="${X(e.month)}" y="${Hh-b+22}" text-anchor="middle" class="m">${esc(E.EVT[e.type]||'')}</text>`;});
  [u0,c.first,c.o].forEach(u=>{svg+=`<text x="${X(u)}" y="${tp-22}" text-anchor="middle" class="m">${u-c.o===0?'第 0 月':(u-c.o)+' 月'}</text>`;});
  svg+='</svg>';
  const firstRow=tl.find(z=>z.u===c.first)||{},sm=D.market.mult[c.co.sector];
  const steps=[];
  c.events.filter(e=>e.month<c.o&&!['deal','banker'].includes(e.type)).forEach(e=>steps.push({m:e.month,t:`${evIcon[e.type]} ${evText({e,co:c.co})}`}));
  steps.push({m:c.first,t:`系统首次把它排进前 10%${firstRow.p!=null?`（进入交易流程的概率 ${pct(firstRow.p)}）`:''}，建议：${recLabel(firstRow.rec||'')}`,hl:true});
  const bk=c.events.find(e=>e.type==='banker');
  if(bk)steps.push({m:bk.month,t:`据报道聘请 ${esc(bk.bank)} 启动出售 —— 此时再进场已是竞标`});
  if(c.deal)steps.push({m:c.deal.month,t:`${c.deal.process==='proprietary'?'独家':'拍卖'}成交：${esc(c.deal.buyer)} 以 ${c.deal.mult}× EBITDA 收购（行业当期 ${sm[Math.min(c.deal.month,NOW)]}×，${c.deal.mult<sm[Math.min(c.deal.month,NOW)]?'低于':'高于'}行业倍数）`,hl:true});
  steps.sort((a,b)=>a.m-b.m);
  return `
   <div class="segbar">${cs.map((z,i)=>`<button class="seg ${i===caseIdx?'on':''}" data-ci="${i}">${esc(z.co.name)} · ${z.process==='proprietary'?'独家':'拍卖'} · 提前 ${z.lead} 月</button>`).join('')}</div>
   <div class="btgrid">
     <div class="btcard full"><h3>${esc(c.co.name)} <span class="faint" style="font-weight:400">· ${esc(SZ[c.co.sector])} · ${esc(OZ[c.co.own])} · ${esc(RZ[c.co.region])}</span></h3>
       <div class="cap">纵轴：在所有未交易公司中的时机排名百分位（越高越靠前）；底部图标为当月出现的触发事件</div>
       ${svg}
       <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
         <button class="btn" id="caseOpen1">回到首次识别的月份 · 查看当月备忘录</button>
         <button class="btn ghost" id="caseOpen2">打开 · 进入交易前 1 个月</button></div></div>
     <div class="btcard"><h3>时间线</h3><div class="cap">相对"进入交易"的月份（第 0 月）</div>
       ${steps.map(z=>`<div class="ev"><div class="ic" style="width:54px;font-size:11.5px;color:${z.hl?'var(--acc2)':'var(--faint)'}">${z.m-c.o===0?'第 0 月':(z.m-c.o)+' 月'}</div><div style="${z.hl?'color:var(--ink);font-weight:600':''}">${z.t}</div></div>`).join('')}</div>
     <div class="btcard"><h3>案例说明</h3><div class="cap">30 秒版本</div>
       <ol style="font-size:12.5px;color:var(--muted);line-height:1.7;padding-left:18px;margin:0">
         <li>这家${({founder:'家族企业',sponsor:'PE 持有的公司',division:'集团分拆业务',public:'上市公司'})[c.co.own]}在进入交易前 ${c.lead} 个月，<b style="color:var(--ink)">只靠当时可见的数据</b>就被排进了前 10%${c.wasAct?'，并被评为 Act now':''}。</li>
         <li>${(()=>{const evs=[...new Set(c.events.filter(e=>e.month<c.o&&['cfo','auditor','activist','review'].includes(e.type)).map(e=>E.EVT[e.type]))];const own=({founder:`实控人 ${Math.floor(c.co.ownerAge0+c.first/12)} 岁${c.co.hasSuccessor?'':'、没有接班人'}`,sponsor:`${c.co.sponsor} 已持有 ${((c.first-c.co.acquired)/12).toFixed(1)} 年`,division:`母公司 ${c.co.parent} 的业务调整压力`,public:'估值折价'})[c.co.own];return `触发它的是股东压力（${own}）${evs.length?'，加上先行事件：'+evs.join('、'):''}。`;})()}</li>
         <li>${c.deal?`最终${c.deal.process==='proprietary'?'以独家方式':'通过拍卖'}以 ${c.deal.mult}× 成交。`:''}${c.process==='proprietary'?'如果我们提前建立了关系，就有机会坐上独家谈判桌，而不是在拍卖里比价。':'即使最终走了拍卖，提前识别也意味着我们在投行启动前就完成了行业研究和管理层接触。'}</li>
         <li>这个案例是从已被提前识别的交易中选出的展示案例，优先展示独家成交、曾被评为 Act now、有先行事件的交易。整体效果以回测为准：${pct(E.backtest().recall.rate,0)} 的交易都被提前识别（seed 42）。</li>
       </ol></div>
   </div>`;
}
function caseWire(){
  el('vbody').querySelectorAll('[data-ci]').forEach(b=>b.onclick=()=>{caseIdx=+b.dataset.ci;renderBody();});
  const cs=E.caseStudies(),c=cs[caseIdx];if(!c)return;
  el('caseOpen1').onclick=()=>{tm=c.first;goView('companies');openDrawer(c.co.id);};
  el('caseOpen2').onclick=()=>{tm=c.o-1;goView('companies');openDrawer(c.co.id);};
}

// ================= 回测 =================
function svgBars(items,o={}){
  const min=o.min??0,max=o.max??1,w=o.w??560,rowH=o.rowH??26,lw=o.lw??200,fmt=o.fmt||(v=>v.toFixed(3));
  const pw=w-lw-80,h=items.length*rowH+(o.ref!=null?22:8),X=v=>lw+(clamp(v,min,max)-min)/(max-min)*pw,org=min<0&&max>0?X(0):X(min);
  let s=`<svg viewBox="0 0 ${w} ${h}" class="chart">`;
  if(min<0&&max>0)s+=`<line x1="${org}" x2="${org}" y1="0" y2="${items.length*rowH+4}" stroke="#6b7280"/>`;
  items.forEach((it,i)=>{const y=4+i*rowH,xv=X(it.value),cy=y+rowH/2;
    s+=`<text x="${lw-8}" y="${cy}" text-anchor="end" dominant-baseline="middle">${esc(it.label)}</text><rect x="${Math.min(org,xv)}" y="${y+6}" width="${Math.max(1,Math.abs(xv-org))}" height="${rowH-12}" rx="3" fill="${it.color||'#3b82f6'}"/>`;
    let tx=Math.max(xv,org)+6;
    if(it.err){const a=X(it.value-it.err),b=X(it.value+it.err);s+=`<line x1="${a}" x2="${b}" y1="${cy}" y2="${cy}" stroke="#1f2937"/><line x1="${a}" x2="${a}" y1="${cy-4}" y2="${cy+4}" stroke="#1f2937"/><line x1="${b}" x2="${b}" y1="${cy-4}" y2="${cy+4}" stroke="#1f2937"/>`;tx=Math.max(tx,b+6);}
    s+=`<text x="${tx}" y="${cy}" dominant-baseline="middle" class="v">${fmt(it.value)}${it.suffix||''}</text>`;});
  if(o.ref!=null){const xr=X(o.ref);s+=`<line x1="${xr}" x2="${xr}" y1="0" y2="${h-16}" stroke="#6b7280" stroke-dasharray="3 3"/><text x="${xr}" y="${h-4}" text-anchor="middle" class="m">${esc(o.refLabel||'')}</text>`;}
  return s+'</svg>';
}
function svgLines(series,o){
  const w=560,h=222,l=40,r=12,tp=26,b=28,xs=series.flatMap(s=>s.pts.map(p=>p.x)),x0=Math.min(...xs),x1=Math.max(...xs);
  const X=x=>l+(x-x0)/((x1-x0)||1)*(w-l-r),Y=y=>tp+(1-(y-o.ymin)/(o.ymax-o.ymin))*(h-tp-b);
  let s=`<svg viewBox="0 0 ${w} ${h}" class="chart">`;
  o.ticks.forEach(v=>{s+=`<line x1="${l}" x2="${w-r}" y1="${Y(v)}" y2="${Y(v)}" stroke="#e5e7eb"/><text x="${l-6}" y="${Y(v)}" text-anchor="end" dominant-baseline="middle" class="m">${v.toFixed(1)}</text>`;});
  if(o.ref!=null)s+=`<line x1="${l}" x2="${w-r}" y1="${Y(o.ref)}" y2="${Y(o.ref)}" stroke="#6b7280" stroke-dasharray="3 3"/><text x="${w-r}" y="${Y(o.ref)-5}" text-anchor="end" class="m">随机 0.5</text>`;
  [x0,Math.round((x0+x1)/2),x1].forEach(x=>{s+=`<text x="${X(x)}" y="${h-8}" text-anchor="middle" class="m">${NOW-x} 月前</text>`;});
  series.forEach(se=>{s+=`<polyline points="${se.pts.map(p=>X(p.x)+','+Y(clamp(p.y,o.ymin,o.ymax))).join(' ')}" fill="none" stroke="${se.color}" stroke-width="1.8"/>`;se.pts.forEach(p=>{s+=`<circle cx="${X(p.x)}" cy="${Y(clamp(p.y,o.ymin,o.ymax))}" r="2.2" fill="${se.color}"/>`;});});
  series.forEach((se,i)=>{s+=`<rect x="${l+i*130}" y="7" width="12" height="3" fill="${se.color}"/><text x="${l+18+i*130}" y="9" dominant-baseline="middle" class="m">${esc(se.name)}</text>`;});
  return s+'</svg>';
}
function svgCal(bins){
  const S=290,pad=50,mx=Math.max(0.05,...bins.map(b=>Math.max(b.p,b.ci[1])))*1.08,X=v=>pad+v/mx*(S-pad-12),Y=v=>S-pad-v/mx*(S-pad-12);
  let s=`<svg viewBox="0 0 ${S} ${S}" class="chart" style="max-width:320px">`;
  [0,mx/2,mx].forEach(v=>{s+=`<line x1="${pad}" x2="${S-12}" y1="${Y(v)}" y2="${Y(v)}" stroke="#e5e7eb"/><text x="${pad-6}" y="${Y(v)}" text-anchor="end" dominant-baseline="middle" class="m">${pct(v,0)}</text><text x="${X(v)}" y="${S-pad+14}" text-anchor="middle" class="m">${pct(v,0)}</text>`;});
  s+=`<line x1="${X(0)}" y1="${Y(0)}" x2="${X(mx)}" y2="${Y(mx)}" stroke="#6b7280" stroke-dasharray="3 3"/>`;
  bins.forEach(b=>{s+=`<line x1="${X(b.p)}" x2="${X(b.p)}" y1="${Y(b.ci[0])}" y2="${Y(b.ci[1])}" stroke="#0284c7" opacity=".6"/><circle cx="${X(b.p)}" cy="${Y(b.y)}" r="4" fill="#0284c7"/>`;});
  s+=`<text x="${(S+pad)/2}" y="${S-6}" text-anchor="middle" class="m">预测概率</text><text x="10" y="${(S-pad)/2}" text-anchor="middle" class="m" transform="rotate(-90 10 ${(S-pad)/2})">实际进入交易流程的比例</text>`;
  return s+'</svg>';
}
function btHead(){return headHtml('回测 Backtest',`Walk-forward：在每个历史时点 t，只用 t 及之前的数据打分，再看未来 ${H} 个月谁真的进入了交易`,'<button class="btn ghost" id="robBtn">多种子稳健性检验</button>');}
function runRobust(){
  robust='running';renderBody();
  setTimeout(()=>{const res=[];
    for(const s of [42,1,2,3,4,5,6,7]){const d=DR.buildData(s,220),b=M.createEngine(d,null).backtest(),g=k=>b.models.find(m=>m.key===k).mean;
      res.push({adaptive:g('adaptive'),expert:g('expert'),ready:g('ready'),fin:g('fin'),lift:b.prec.adaptive.lift,recall:b.recall.rate,prop:b.recall.byProc.proprietary.rate,base:b.base});}
    robust=res;renderBody();},30);
}
function btBody(){
  const bt=E.backtest();btReady=true;
  const m0=bt.models.find(m=>m.key==='adaptive'),ready=bt.models.find(m=>m.key==='ready'),vc=bt.models.find(m=>m.key==='vc');
  const P=bt.prec.adaptive,cal=bt.calibration,rc=bt.recall,pd=bt.paired,diff=pd.learned-pd.expert;
  const icMax=Math.max(0.05,...bt.ic.map(x=>Math.abs(x.mean)))*1.15,ablMax=Math.max(0.02,...bt.ablation.map(x=>Math.abs(x.mean)+1.96*x.se))*1.1,L=bt.learnedNow;
  const grpTable=(g,labels)=>{const tot=Object.values(g).reduce((s,x)=>s+x.all,0),tt=Object.values(g).reduce((s,x)=>s+x.top,0);
    return `<table class="bttable"><tr><th>分组</th><th>占全体</th><th>占前 10%</th><th>前 10% 命中率</th><th>组内基准</th><th>倍数</th></tr>${Object.entries(labels).map(([k,l])=>{const x=g[k];return `<tr><td>${l}</td><td>${pct(x.all/tot,0)}</td><td>${pct(x.top/tt,0)}</td><td><b>${pct(x.prec,1)}</b> <span class="faint">[${pct(x.ci[0],0)}–${pct(x.ci[1],0)}]</span></td><td>${pct(x.base,1)}</td><td>${x.lift.toFixed(2)}×</td></tr>`;}).join('')}</table>`;};
  const robHtml=robust==='running'?'<div class="hint">正在用 8 个不同种子重新生成数据并回测…</div>':Array.isArray(robust)?(()=>{
    const st=k=>{const v=robust.map(r=>r[k]),m=meanA(v),s=Math.sqrt(meanA(v.map(x=>(x-m)**2)));return {m,s,min:Math.min(...v),max:Math.max(...v)};};
    const rows=[['adaptive','AUC · 自适应权重',v=>v.toFixed(3)],['expert','AUC · 专家权重',v=>v.toFixed(3)],['ready','AUC · 仅交易可得性',v=>v.toFixed(3)],['fin','AUC · 仅财务质量',v=>v.toFixed(3)],['lift','Precision@10% 倍数',v=>v.toFixed(2)+'×'],['recall','提前识别率',v=>pct(v,0)],['prop','其中独家交易',v=>pct(v,0)],['base','12 个月进入交易流程的基准',v=>pct(v,1)]];
    return `<table class="bttable"><tr><th>指标</th><th>均值</th><th>标准差</th><th>范围</th></tr>${rows.map(([k,l,f])=>{const s=st(k);return `<tr><td>${l}</td><td><b>${f(s.m)}</b></td><td>${f(s.s).replace('×','')}</td><td class="faint">${f(s.min)} – ${f(s.max)}</td></tr>`;}).join('')}</table>
      <div class="insight">8 个种子里，自适应权重有 <b>${robust.filter(r=>r.adaptive>r.expert).length}/8</b> 次优于专家权重。seed 42（界面所用）没有经过挑选。</div>`;})():'<div class="hint">点击右上角按钮：用 8 个不同随机种子重新生成整套数据并完整回测，检查结论是否依赖某一次随机。</div>';
  return `
   <div class="callout"><b>先说清楚这个回测能证明什么、不能证明什么。</b>
     <ul><li>数据是合成的：生成器里写明了"实控人年龄、PE 持有期、新任 CFO 等与出售有关"。这里证明的是<b>管线正确</b>（无泄漏、能从噪声中找回信号、指标可信），不证明真实世界有效。</li>
     <li>只评估"时机"（会不会在 12 个月内进入交易流程）。"吸引力"和回报门槛需要真实的交易回报数据才能回测，目前是专家权重。</li>
     <li>口径：本页数字来自界面所用的 <b>seed 42</b>；README 里的数字是 <b>8 个种子的均值</b>，可点右上角"多种子稳健性检验"现场复现。</li></ul></div>
   <div class="kpis">
     <div class="kpi"><div class="k">AUC（默认模型 · seed 42）</div><div class="v">${m0.mean.toFixed(3)}</div><div class="d n">±${(1.96*m0.se).toFixed(3)}（95%）· 随机 = 0.5</div></div>
     <div class="kpi"><div class="k">Precision@前 10%</div><div class="v">${pct(P.p,1)}</div><div class="d n">[${pct(P.ci[0],1)}, ${pct(P.ci[1],1)}] · 基准 ${pct(bt.base,1)} · ${P.lift.toFixed(2)}×</div></div>
     <div class="kpi"><div class="k">提前识别率</div><div class="v">${pct(rc.rate,0)}</div><div class="d n">${rc.caught}/${rc.eligible} 次进入交易流程 · 中位提前 ${rc.medianLead??'—'} 个月</div></div>
     <div class="kpi"><div class="k">其中：独家交易</div><div class="v">${pct(rc.byProc.proprietary.rate,0)}</div><div class="d n">${rc.byProc.proprietary.caught}/${rc.byProc.proprietary.n} · 拍卖 ${pct(rc.byProc.auction.rate,0)}（抢在投行之前）</div></div>
   </div>
   <div class="btgrid">
     <div class="btcard"><h3>模型 vs 基线（AUC）</h3><div class="cap">${bt.cursors.length} 个时点 × 每期约 ${Math.round(bt.totN/bt.cursors.length)} 家未交易公司 · 误差线为 95% 区间</div>
       ${svgBars(bt.models.map(m=>({label:m.name,value:m.mean,err:1.96*m.se,color:m.key==='adaptive'?'#0284c7':m.key==='expert'?'#3b82f6':'#475569'})),{min:0.3,max:0.95,ref:0.5,refLabel:'随机'})}
       <div class="insight">"交易可得性"单独就有 <b>${ready.mean.toFixed(3)}</b>：股东压力和先行事件决定了"会不会卖"。价值创造空间单独只有 <b>${vc.mean.toFixed(3)}</b>（低于 0.5）—— 利润率低、改善空间大的公司反而更少进入交易流程。所以本系统把<b>时机</b>和<b>吸引力</b>分开打分，而不是混成一个分数。</div>
       <div class="insight">学习权重 vs 专家权重（同一批 ${pd.n} 个时点配对）：${diff>=0?'+':''}${diff.toFixed(3)} ± ${(1.96*pd.diffSe).toFixed(3)}。${Math.abs(diff)<1.96*pd.diffSe?'差异在误差范围内。':diff>0?'学习权重更好。':'专家权重更好。'}</div></div>
     <div class="btcard"><h3>AUC 随时间</h3><div class="cap">早期时点学习样本不足，自适应权重等同于专家权重</div>
       ${svgLines([{name:'自适应权重',color:'#0284c7',pts:bt.perCursor.filter(c=>c.adaptive!=null).map(c=>({x:c.t,y:c.adaptive}))},{name:'专家权重',color:'#3b82f6',pts:bt.perCursor.filter(c=>c.expert!=null).map(c=>({x:c.t,y:c.expert}))}],{ymin:0.3,ymax:1,ticks:[0.4,0.6,0.8,1.0],ref:0.5})}</div>
     <div class="btcard"><h3>概率校准</h3><div class="cap">每期用 t−${H} 之前已揭晓的标签拟合 σ(a + b·分数)，斜率做收缩；等频分 ${cal.bins.length} 箱</div>
       <div style="display:flex;gap:14px;align-items:center;flex-wrap:wrap">${svgCal(cal.bins)}
       <div style="flex:1;min-width:180px;font-size:12px;color:var(--muted)">点越靠近对角线越准，竖线为 95% Wilson 区间。<br><br>Brier 技能分 <b style="color:var(--ink)">${cal.bss!=null?cal.bss.toFixed(3):'—'}</b><br><span class="faint">相对"永远报基准率"的改进；&gt; 0 表示有增益。</span></div></div></div>
     <div class="btcard"><h3>因子信息系数（IC）</h3><div class="cap">每期计算因子分位与"是否进入交易流程"的 Spearman 相关，再取均值</div>
       ${svgBars(bt.ic.map(x=>({label:FNAME[x.key].name,value:x.mean,color:FCOL[x.key],suffix:`  t=${x.t.toFixed(1)}`})),{min:-icMax,max:icMax,lw:150})}
       <div class="insight">相邻时点的预测窗口重叠，样本不独立，t 值<b>偏乐观</b>。负 IC 的因子不是"坏因子"：它们衡量的是值不值得买，而不是会不会卖。</div></div>
     <div class="btcard"><h3>消融：去掉一个因子后 AUC 下降多少</h3><div class="cap">基于专家权重，其余权重按比例放大；正数 = 对预测时机有贡献</div>
       ${svgBars(bt.ablation.map(x=>({label:'去掉 '+FNAME[x.key].short,value:x.mean,err:1.96*x.se,color:FCOL[x.key]})),{min:-ablMax,max:ablMax,lw:150})}</div>
     <div class="btcard"><h3>学习到的权重（截至现在）</h3><div class="cap">${L.ok?`L2 正则逻辑回归 · ${L.n} 个样本 / ${L.pos} 个正例 · 只用 ${NOW-L.through} 个月前已揭晓的标签`:'样本不足'}</div>
       ${L.ok?`<table class="bttable"><tr><th>因子</th><th>专家</th><th>学习</th><th>β ± SE（每 10 分位）</th><th>z</th></tr>${FK.map(k=>`<tr><td>${FNAME[k].name}</td><td>${Math.round(E.EXPERT_W[k]*100)}%</td><td><b>${Math.round(L.w[k]*100)}%</b></td><td>${L.beta[k].toFixed(3)} ± ${L.se[k].toFixed(3)}</td><td style="color:${Math.abs(L.beta[k]/L.se[k])>=2?'var(--good)':'var(--faint)'}">${(L.beta[k]/L.se[k]).toFixed(1)}</td></tr>`).join('')}</table><div class="insight">负系数的因子权重截断为 0。|z| ≥ 2 标绿。</div>`:''}</div>
     <div class="btcard"><h3>提前期分布</h3><div class="cap">被提前识别的公司，在进入交易前第几个月首次进入前 10%</div>
       ${svgBars(rc.leadHist.map((n,i)=>({label:`提前 ${i+1} 个月`,value:n,color:'#059669'})),{min:0,max:Math.max(1,...rc.leadHist),fmt:v=>v+' 家',lw:110,rowH:20})}
       <div class="insight">提前 ${H} 个月是窗口上限：部分公司在整个窗口期都排在前列（例如 PE 持有期已到、实控人高龄）。</div></div>
     <div class="btcard"><h3>按股东类型分组检验</h3><div class="cap">模型是不是只会抓"PE 持有到期"这种容易的？</div>
       ${grpTable(bt.owner,{founder:'创始人/家族控股',sponsor:'PE 持有',division:'集团分拆候选',public:'小市值上市公司'})}
       <div class="insight">判断标准是最后一列：${Object.values(bt.owner).every(g=>g.lift>=1.5)?'各组倍数都明显大于 1，说明不是只靠某一类股东撑起整体表现。':'有的组倍数接近 1，说明模型在这类股东上基本没有区分力，需要补充针对性的信号。'}</div></div>
     <div class="btcard"><h3>成交价格：独家交易（proprietary deal）vs 拍卖流程（auction process）</h3><div class="cap">截至现在的 ${bt.pricing.n} 笔已完成交易，成交倍数相对行业当期倍数的溢价</div>
       <table class="bttable"><tr><th>成交方式</th><th>笔数</th><th>平均溢价</th><th>系统提前识别率</th></tr>
       <tr><td>独家</td><td>${bt.pricing.avgPrem.proprietary.n}</td><td><b>${bt.pricing.avgPrem.proprietary.mean!=null?((Math.exp(bt.pricing.avgPrem.proprietary.mean)-1)*100).toFixed(1)+'%':'—'}</b></td><td>${pct(rc.byProc.proprietary.rate,0)}</td></tr>
       <tr><td>拍卖</td><td>${bt.pricing.avgPrem.auction.n}</td><td><b>${bt.pricing.avgPrem.auction.mean!=null?((Math.exp(bt.pricing.avgPrem.auction.mean)-1)*100).toFixed(1)+'%':'—'}</b></td><td>${pct(rc.byProc.auction.rate,0)}</td></tr></table>
       <div class="insight">商业逻辑：提前识别 + 有引荐路径 → 更可能坐上独家谈判桌 → 入场价更低。注意：独家折价是<b>生成器里写明的假设</b>（约 10%），真实数据中要用 PitchBook 成交倍数验证；系统的"合理入场倍数"回归会自动从历史成交中重新估计这个折价（当前系数 ${bt.pricing.beta[3].toFixed(3)}）。</div>
       <div class="insight">一个诚实的结论：约 10% 的独家折价只能让 IRR 多出约 3 个百分点，只救得回临界的项目。独家交易更大的价值在于<b>能买到</b>（不用在拍卖里和十家基金比价）和<b>信息优势</b>（更早、更深入地接触管理层），而不只是便宜。</div></div>
     <div class="btcard"><h3>覆盖度分组检验（偏差自查）</h3><div class="cap">没有利润率披露或招聘数据的私有公司，会不会被系统性低估？</div>
       ${grpTable(bt.coverage,{lo:'覆盖 < 70%',hi:'覆盖 ≥ 70%'})}
       <div class="insight">因子已按证据量向中位数收缩（√(可得子信号数 ÷ 适用子信号数)）。${bt.coverage.lo.lift<bt.coverage.hi.lift*0.85?'低覆盖组倍数明显偏低，说明缺失的利润率和招聘数据确实损失了信息 —— 接入真实数据时应优先补齐这一块。':'两组倍数接近，说明缺失数据没有造成明显偏差。'}</div></div>
     <div class="btcard"><h3>漏报 · 进入交易前从未进入前 10%</h3><div class="cap">点击可回到进入交易流程前 1 个月，看当时系统怎么看它</div>
       <table class="bttable"><tr><th>公司</th><th>进入交易流程</th><th>流程</th><th>最好排名</th><th>可能原因</th></tr>
       ${bt.misses.slice(0,8).map(e=>`<tr><td><a data-jump="${e.co.id}" data-t="${e.o-1}">${esc(e.co.name)}</a></td><td>${NOW-e.o} 月前</td><td>${e.process==='auction'?'拍卖':'独家'}</td><td>前 ${Math.round(e.best*100)}%</td><td class="faint">${esc(e.why)}</td></tr>`).join('')||'<tr><td colspan="5" class="faint">无</td></tr>'}</table></div>
     <div class="btcard"><h3>误报 · 频繁进入前 10% 但至今未进入交易流程</h3><div class="cap">注意右删失：其中一部分可能只是"还没到时候"</div>
       <table class="bttable"><tr><th>公司</th><th>进入前 10% 的期数</th><th>股东类型</th></tr>
       ${bt.falsePos.map(f=>`<tr><td><a data-jump="${f.co.id}" data-t="${NOW}">${esc(f.co.name)}</a></td><td>${f.n} / ${bt.cursors.length}</td><td class="faint">${esc(OZ[f.co.own])}</td></tr>`).join('')}</table></div>
     <div class="btcard full"><h3>多种子稳健性</h3><div class="cap">结论是否依赖某一次随机生成？</div>${robHtml}</div>
   </div>
   <div class="hint">回测共 ${bt.totN} 个公司-时点样本，${bt.totP} 个正例；计算耗时 ${bt.ms} ms。命令行复现：<code>node tests/leakage_test.js</code></div>`;
}
function btWire(){el('vbody').querySelectorAll('[data-jump]').forEach(a=>a.onclick=()=>{tm=clamp(+a.dataset.t,E.T_MIN,NOW);goView('companies');openDrawer(+a.dataset.jump);});}

// ================= 方法论 =================
function mdBody(){
  const L=E.learned(NOW),w=activeW(NOW);
  return `
   <div class="mcard"><h3>1 · 问题定义：PE 的超额收益在哪里</h3><p>中型市场里，好公司大家都知道，难的是<b>在投行组织拍卖之前</b>接触到它。所以系统回答两个问题，并且刻意分开：</p>
     <p>① <b>进入交易流程的概率（时机）</b>：未来 ${H} 个月内，公司进入交易流程（聘请投行，或直接完成独家交易）的校准概率。可回测。<br>② <b>投资吸引力（价值）</b>：财务质量 ${Math.round(E.ATTR_W.fin*100)}% + 价值创造空间 ${Math.round(E.ATTR_W.vc*100)}% + 杠杆承受力 ${Math.round(E.ATTR_W.lev*100)}% + 价格 ${Math.round(E.PRICE_W*100)}%。没有真实回报数据之前无法回测，如实标注为专家权重。</p>
     <p>建议档位：概率 ≥ 基准 ${E.ACT_LIFT} 倍、吸引力 ≥ ${E.ATTR_MIN}，再加上回报和基金规模两道门槛，四道都过才是 Act now（见下一节）。已进入拍卖或已交割的公司单列，不参与预测排序。</p></div>
   <div class="mcard"><h3>1.5 · 推荐逻辑：四道门槛</h3>
     <p>Act now 需要同时满足：① 时机：进入交易流程的概率 ≥ 基准 ${E.ACT_LIFT} 倍；② 吸引力 ≥ ${E.ATTR_MIN}；③ 默认假设下基准情景 IRR ≥ ${pct(FUND.hurdle,0)}；④ 股权投资额在 $${FUND.checkMin}–${FUND.checkMax}M 之间（基金参数可在标的筛选页调整）。不满足的拆开标注，各有对应动作：</p>
     <table><tr><th>分类</th><th>含义</th><th>下一步</th></tr>
       <tr><td>时机合适，仅独家成交可达标</td><td>按拍卖价回报不达标，但按独家价能过门槛，且同类公司独家比例 ≥ 40%、我们有引荐路径</td><td>尽快通过引荐路径接触，争取在聘请投行之前进入独家谈判</td></tr>
       <tr><td>时机好 · 价格不合适</td><td>可能要卖，但回报不达标或吸引力不足</td><td>给出"最高可接受入场倍数"，价格回落再推进</td></tr>
       <tr><td>时机好 · 规模不匹配</td><td>股权需求超出或低于基金区间</td><td>LP 联合投资 / 组团，或作为被投企业的补强标的</td></tr>
       <tr><td>建立关系</td><td>回报、规模、吸引力都合适，但近期不太会卖</td><td>合伙人季度触达，订阅触发事件</td></tr>
       <tr><td>Watch</td><td>时机中等，价值面都合适</td><td>概率到基准 2 倍时升级</td></tr></table></div>
   <div class="mcard"><h3>1.6 · 价格与独家机会</h3>
     <p><b>价格</b>：① 行业 EV/EBITDA 在自身历史中的分位（越贵吸引力越低，占吸引力 20%）；② 合理入场倍数 —— 用该时点之前的历史成交做岭回归：<code>ln(成交倍数 / 行业倍数) = b0 + b1·增速分位 + b2·利润率分位 + b3·独家</code>，LBO 默认就用这个价格。</p>
     <p><b>独家机会</b> = 进入交易流程的概率 × 同类公司（股东类型 × 规模）历史独家成交比例（向先验收缩）× 引荐路径强度。独家交易不只是公司属性，而是"时机 + 渠道"共同创造的。</p></div>
   <div class="mcard"><h3>2 · 时点一致（不使用未来信息）</h3>
     <p><code>snapshot(t)</code> 只读取 ≤ t 的观测；校准和权重学习只用 t−${H} 之前已揭晓的标签；证据链、风险、LBO 默认假设、股权情景、历史类比、触发事件流也都按 t 重新计算。</p>
     <p><code>tests/leakage_test.js</code> 在 8 个时点上把 t 之后的数据（含投行、交割事件和市场倍数）<b>截断</b>，或保留长度但<b>随机化并插入虚假的未来事件</b>，要求全部输出逐位不变；反向对照确认测试本身有检出能力。</p>
     <pre>$ node tests/leakage_test.js
t=12 … t=47   截断 ✓  扰动 ✓
反向对照 ✓ 能检出   确定性 ✓</pre></div>
   <div class="mcard"><h3>3 · 信号：先行事件 + 股东压力</h3>
     <p>每个子信号在同一时点、全体公司中转换为横截面分位。股东类型专属的信号（实控人年龄、PE 持有期、13D、母公司战略评估）只在适用的公司之间比较 ——"不适用"不等于"缺失"。缺失（如私有公司没有利润率披露）如实处理，并按证据量向中位数收缩：<code>50 + (均值 − 50) × √(可得数 ÷ 适用数)</code>。</p>
     <table><tr><th>子信号</th><th>所属因子</th><th>适用</th><th>来源</th><th>先行</th></tr>${E.SUBS.map(s=>`<tr><td>${s.k==='frag'?'行业碎片化 · 补强并购（add-on）空间':s.name}</td><td>${FNAME[s.f].short}</td><td class="faint">${s.ap==='debt'?'有负债':Array.isArray(s.ap)?s.ap.map(a=>OZ[a]).join('、'):'全部'}</td><td class="faint">${s.src}</td><td>${s.lead?'✓':''}</td></tr>`).join('')}</table></div>
   <div class="mcard"><h3>4 · 权重：专家先验 vs 数据学习</h3>
     <p>进入交易流程的概率 = σ(a + b × Σ 权重 × 因子分位)。自适应模式在每个时点用此前已揭晓的样本拟合 L2 正则逻辑回归，负系数截断为 0；样本不足时回退到专家权重。校准斜率做收缩，防止最高档概率外推过度。</p>
     <table><tr><th>因子</th><th>专家先验</th><th>学习（现在）</th><th>当前生效</th><th>吸引力权重</th></tr>${FK.map(k=>`<tr><td>${FNAME[k].name}</td><td>${Math.round(E.EXPERT_W[k]*100)}%</td><td>${L.ok?Math.round(L.w[k]*100)+'%':'—'}</td><td><b>${Math.round(w[k]*100)}%</b></td><td>${E.ATTR_W[k]?Math.round(E.ATTR_W[k]*100)+'%':'—'}</td></tr>`).join('')}</table></div>
   <div class="mcard"><h3>5 · 快速 LBO</h3>
     <p>年度模型：EBITDA 按收入增速和利润率改善（3 年内线性爬坡）滚动；FCF = EBITDA × 现金转换率 − 利息，全部用于还债。价值桥精确分解为 <code>EBITDA 增长 × 入场倍数</code> + <code>倍数变化 × 退出 EBITDA</code> + <code>去杠杆</code>。默认假设全部取自该时点可见的数据：入场与退出倍数 = 行业当期 EV/EBITDA，杠杆随杠杆承受力因子在 3–6× 之间，利润率改善 = 与行业中位数差距的一半（上限 5 个百分点）。这是筛选工具，不替代完整模型。</p></div>
   <div class="mcard"><h3>5.5 · 股权投资回报情景（少数股权）</h3>
     <p>AI 公司估值倍数高、利润率低，杠杆收购测算不一定是合适的框架。所以合成公司的详情里，在 LBO 旁边另算一组少数股权情景：入场买入 ${pct(E.EQ_DEMO.stake,0)} 股权，不加杠杆、不控股；入场倍数和收入增速与 LBO 相同，没有利润率改善计划；持有 ${E.EQ_DEMO.years} 年，经营现金流留在公司；退出倍数 = 入场倍数 × ${E.EQ_DEMO.scen.down.multX} / ${E.EQ_DEMO.scen.base.multX} / ${E.EQ_DEMO.scen.up.multX}，累计稀释 ${pct(E.EQ_DEMO.scen.down.dilution,0)} / ${pct(E.EQ_DEMO.scen.base.dilution,0)} / ${pct(E.EQ_DEMO.scen.up.dilution,0)}（下行 / 基准 / 上行），下行按上市后减持、折价 ${pct(E.EQ_DEMO.scen.down.discount,0)} 退出。以上都是<b>演示假设</b>，集中写在 <code>model.js</code> 的 <code>EQ_DEMO</code> 里。</p>
     <p>并排对比时用一个中间情景拆分差别：同一 LBO 去掉全部新增债务（仍控股）。LBO 减中间情景 = 杠杆的影响；中间情景减股权情景 = 控股与条款（利润率改善、稀释、费用）的影响；公司原有债务在股权情景里保留、在 LBO 里再融资，这部分单独列出。股权情景不进入推荐门槛，不改变任何推荐分类；"真实数据"入口不计算回报。</p></div>
   <div class="mcard"><h3>6 · 回测协议</h3>
     <p>Walk-forward：时点 ${E.T_MIN}–${NOW-H} 逐期打分。报告 AUC 与单因子基线、Precision@10%（Wilson 区间）、<b>提前识别率</b>（进入交易流程前 ${H} 个月内曾进入前 10%，分独家 / 拍卖）、提前期、校准曲线与 Brier 技能分、因子 IC、消融、按股东类型和覆盖度的分组检验、漏报与误报明细、多种子稳健性。</p>
     <p class="faint">已知偏差：相邻时点预测窗口重叠，标准误偏小；"至今未进入交易流程"存在右删失；校准斜率的收缩强度是在多种子回测上选的。</p></div>
   <div class="mcard"><h3>7 · 人在环路</h3>
     <p>反馈按它判断的是什么来使用：只有<b>时机层面</b>的判断会调整时机模型 ——"推进接触"（认为近期会卖）记为 y = 1，"Pass · 近期不会卖"记为 y = 0；权重更新 <code>Δw_k = 0.06 × (y − 0.5) × (g_k − ḡ) / 100</code>，零和，每次显示前后对比。"Pass · 价格/规模/管理层"不说明时机信号错了，只记录（进入 Pass 原因分布）；"Pass · 行业或论点不符"只调整论点匹配分。"重点跟踪"只改管道状态。全部可一键重置。</p></div>
   <div class="mcard"><h3>8 · 引荐路径</h3><p>关系图谱包含合伙人、运营合伙人、被投企业 CEO、投行董事总经理、律所与会计师、行业前高管。Dijkstra，边代价 −ln(亲密度)，找的是亲密度乘积最大的路径。经过投行的路径会被标注 —— 投行介入往往意味着最终会走拍卖。</p></div>
   <div class="mcard"><h3>8.5 · 接入真实数据</h3>
     <p><b>私有公司财务数据误差大怎么办？</b>收入和利润率用区间而不是点估计，多源交叉（Grata、SourceScrub、人数 × 行业人效）并按置信度降权；在拿到管理层报表和 QoE 之前，这些数字只用于<b>排序</b>，不用于<b>定价</b>。系统里的覆盖度和"估计值"标注就是为此设计的。</p>
     <p><b>"进入交易流程"这个标签怎么定义？</b>取最早可观测的进入交易信号：投行委托公告、CIM 在市场流传、交易公告，三者取最早；用 PitchBook 历史交易回填，包括撤回的流程（撤回本身也是信号）。</p>
     <p><b>上线后怎么验证？</b>先跑 6 个月影子模式：系统名单与团队实际项目流并行，不干预决策；记录每次 Pass 的原因；季度复盘错过清单（我们 Pass 掉、后来成交的公司）。看三个指标：团队覆盖的前 10% 中最终进入交易流程的比例、独家项目占比、平均提前期。</p></div>
   <div class="mcard"><h3>9 · 局限</h3>
     <p>① 数据是合成的：回测证明管线正确，不证明真实世界有效。② 吸引力分还没有用真实回报校准。③ 在这份数据上，"交易可得性"单独就接近完整模型，其他因子对时机的增量很小。④ 真实世界的私有公司数据（收入、利润率）误差大，需要尽调核实。⑤ 关系图谱是静态快照。⑥ 股权投资回报情景的持股比例、稀释、退出倍数和折价都是演示假设，没有真实融资条款支撑。</p></div>
   <div class="mcard"><h3>生产环境数据源与合规</h3><p>交易与股东结构：PitchBook / Capital IQ；私有公司画像：Grata / SourceScrub；人事变动：授权人物数据商（不爬取 LinkedIn）；13D 与公告：SEC EDGAR；信用：评级机构与贷款数据；招聘：职位聚合数据。演示环境中所有公司、人物、机构均为虚构，邮箱使用保留域名 .example。</p></div>`;
}

// ================= 详情抽屉 =================
function rawTxt(k,r){
  const v=r.sub[k];if(v==null)return '<span class="faint">缺失</span>';
  switch(k){
    case 'own_age':return Math.floor(r.co.ownerAge0+r.t/12)+' 岁'+(r.co.hasSuccessor?'':'（+6 无接班人）');
    case 'own_hold':return (v/12).toFixed(1)+' 年';
    case 'own_act':case 'own_rev':case 'cfo':case 'auditor':return v>0?'有（时间越近分越高）':'无';
    case 'fin_hire':return (v>=0?'+':'')+v+' 个岗位';
    case 'debt':return -v>=36?'36 个月以上':(-v)+' 个月后到期';
    case 'sec_deals':return (v*100).toFixed(0)+'% 的同行近 12 月成交';
    case 'sec_mult':return (v>=0?'+':'')+((Math.exp(v)-1)*100).toFixed(1)+'%';
    case 'rev_g':case 'hc_g':return (v>=0?'+':'')+((Math.exp(v*12)-1)*100).toFixed(1)+'%/年';
    case 'margin':return (v*100).toFixed(1)+'%';
    case 'gap':return (v>=0?'低于中位数 ':'高于中位数 ')+Math.abs(v*100).toFixed(1)+' pt';
    case 'frag':return Math.round(v*100)+' / 100';
    case 'stab':return '月波动 '+(-v*100).toFixed(1)+'%';
    case 'levroom':return (-v).toFixed(1)+'×';
  }return v;
}
let lboState=null;
// ---------- 投委会前筛选备忘录（pre-IC memo） ----------
function memoHtml(x,m){
  const P=m.price,sc=m.scen,richTxt=P.rich>=70?'偏贵':P.rich<=30?'偏便宜':'中性';
  const scRow=(l,o)=>`<tr><td>${l}</td><td style="color:${irrColor(o.irr)}"><b>${irrTxt(o.irr)}</b></td><td>${o.moic!=null?o.moic.toFixed(2)+'×':'—'}</td><td>${money(o.E1)}</td></tr>`;
  return `<div class="memo">
    <div class="memohead">${recTag(m.rec)}<span>${esc(m.headline)}</span><button class="btn ghost sm" id="memoCopy" style="margin-left:auto">复制备忘录</button></div>
    ${m.access?`<div class="access ${m.access.viable?'ok':''}"><b>接触方式：</b>${esc(m.access.text)}</div>`:''}
    <div class="memogrid">
      <div><h4>为什么是现在</h4><ul>${m.whyNow.map(t=>`<li>${esc(t)}</li>`).join('')}</ul></div>
      <div><h4>投资论点</h4><ul>${m.thesis.map(t=>`<li>${esc(t)}</li>`).join('')}</ul></div>
      <div><h4>价格</h4>
        <table class="mt"><tr><td>行业 EV/EBITDA</td><td>${P.sectorMult}×（4 年历史 ${Math.round(P.rich)} 分位，${richTxt}）</td></tr>
        <tr><td>合理入场倍数</td><td>拍卖 ${P.fairA.toFixed(1)}× · 独家 ${P.fairP.toFixed(1)}× <span class="faint">（${esc(P.model)}）</span></td></tr>
        <tr><td>默认入场</td><td>${P.entry.toFixed(2)}×（按拍卖价，偏保守）→ EV ${money(P.ev)}</td></tr>
        <tr><td>独家价情景</td><td>${P.propEntry.toFixed(2)}× → IRR <b style="color:${irrColor(P.propIrr)}">${irrTxt(P.propIrr)}</b> <span class="faint">（拍卖价 ${irrTxt(sc.base.irr)}）</span></td></tr>
        <tr><td>最高可接受</td><td><b>${P.maxEntry!=null?P.maxEntry.toFixed(1)+'×':'—'}</b> <span class="faint">（基准 IRR = ${pct(FUND.hurdle,0)}）</span></td></tr></table>
        <div class="mverdict">${esc(P.verdict)}</div></div>
      <div><h4>回报（默认假设）</h4>
        <table class="mt"><tr><th>情景</th><th>IRR</th><th>MOIC</th><th>退出 EBITDA</th></tr>${scRow('下行',sc.down)}${scRow('基准',sc.base)}${scRow('上行',sc.up)}</table>
        <div class="hint">股权 ${money(sc.base.Eq0)}（${sc.base.inFund?'在':'不在'} $${FUND.checkMin}–${FUND.checkMax}M 区间）· 入场杠杆 ${sc.base.entryLev.toFixed(1)}× · 首年利息覆盖 ${sc.base.cov1?sc.base.cov1.toFixed(1)+'×':'—'}</div></div>
    </div>
    <h4>持有期内能改善什么</h4>
    <table class="mt"><tr><th>抓手</th><th>退出年 EBITDA 影响</th><th>基准情景</th><th>说明</th></tr>
      ${m.levers.map(l=>`<tr><td><b>${esc(l.name)}</b></td><td style="color:${l.dE==null?'var(--muted)':l.dE>=0?'var(--good)':'#dc2626'}">${l.dE==null?'定性':(l.dE>=0?'+':'')+money(l.dE)}</td><td>${l.inBase?'已计入':'—'}</td><td class="faint">${esc(l.detail)}</td></tr>`).join('')}</table>
    <div class="memogrid">
      <div><h4>主要风险</h4><ul>${m.risks.length?m.risks.map(t=>`<li>${esc(t)}</li>`).join(''):'<li class="faint">暂无突出风险</li>'}</ul></div>
      <div><h4>下一步</h4><ol>${m.next.map(t=>`<li>${esc(t)}</li>`).join('')}</ol></div>
    </div></div>`;
}
function memoText(x,m){
  const c=x.r.co,P=m.price,sc=m.scen,L=[];
  L.push(`# ${c.name} · 投委会前筛选备忘录（pre-IC memo，${tm<NOW?(NOW-tm)+' 个月前视角':'截至现在'}）`,`${SZ[c.sector]}（${c.subsector}）${c.platform?' · 大型平台':''} · ${ownerPill(x.r)} · ${RZ[c.region]} · EBITDA ${money(x.r.ebitda)}`,'',`**结论：${recLabel(m.rec)}** —— ${m.headline}`,...(m.access?['',`**接触方式：**${m.access.text}`]:[]),'','## 为什么是现在',...m.whyNow.map(t=>'- '+t),'','## 投资论点',...m.thesis.map(t=>'- '+t),'','## 价格',
    `- 行业 EV/EBITDA ${P.sectorMult}×（4 年历史 ${Math.round(P.rich)} 分位）`,`- 合理入场倍数：拍卖 ${P.fairA.toFixed(1)}× / 独家 ${P.fairP.toFixed(1)}×`,`- 默认入场 ${P.entry.toFixed(2)}×（拍卖价）→ EV ${money(P.ev)}；独家价 ${P.propEntry.toFixed(2)}× 时 IRR ${irrTxt(P.propIrr)}；最高可接受 ${P.maxEntry!=null?P.maxEntry.toFixed(1)+'×':'—'}`,`- ${P.verdict}`,'',
    '## 回报（默认假设）',`- 下行 IRR ${irrTxt(sc.down.irr)} / 基准 ${irrTxt(sc.base.irr)} / 上行 ${irrTxt(sc.up.irr)}；基准 MOIC ${sc.base.moic!=null?sc.base.moic.toFixed(2)+'×':'—'}`,`- 股权 ${money(sc.base.Eq0)}，入场杠杆 ${sc.base.entryLev.toFixed(1)}×`,'',
    '## 价值创造',...m.levers.map(l=>`- ${l.name}：${l.dE==null?'定性':(l.dE>=0?'+':'')+money(l.dE)+' EBITDA'}${l.inBase?'（已计入基准）':''} —— ${l.detail}`),'','## 主要风险',...m.risks.map(t=>'- '+t),'','## 下一步',...m.next.map((t,i)=>`${i+1}. ${t}`),'','_合成演示数据，由 Deal Radar PE 规则生成_');
  return L.join('\n');
}
// ---------- 机构级 LBO 面板 ----------
function lboHtml(x){
  const d=E.lboDefaults(x.r);lboState={x,p:{...d},d};
  const f=(k,l,step,scale=1)=>`<label>${l}<input type="number" data-lbo="${k}" step="${step}" value="${+(d[k]*scale).toFixed(3)}" data-scale="${scale}"/></label>`;
  return `<div class="lbo">${f('entry','入场 EV/EBITDA（×）',0.25)}${f('exit','退出 EV/EBITDA（×）',0.25)}${f('levS','优先级债（× EBITDA）',0.25)}${f('levJ','次级债（× EBITDA）',0.25)}${f('cagr','收入年增速（%）',0.5,100)}${f('dMargin','利润率改善（pt）',0.25,100)}${f('years','持有期（年）',1)}${f('pool','管理层期权池（%）',1,100)}</div>
    <details class="subd"><summary>融资与现金流假设</summary><div class="lbo" style="margin-top:8px">${f('rS','优先级利率（%）',0.25,100)}${f('rJ','次级利率（%）',0.25,100)}${f('feeTx','交易费用（% EV）',0.25,100)}${f('feeFin','融资费用（% 债务）',0.25,100)}${f('tax','税率（%）',1,100)}${f('capex','资本开支（% 收入）',0.5,100)}${f('nwc','营运资本（% 收入增量）',1,100)}${f('da','折旧摊销（% 收入）',0.5,100)}</div></details>
    <div id="lboOut">${lboOut()}</div>
    <div class="hint">默认假设全部取自该时点：入场倍数 = 用历史成交估计的合理倍数（按拍卖价；独家价 ${lboState.d.propEntry.toFixed(2)}×，可直接改入场倍数测算）；杠杆随杠杆承受力在 3–5.5× 之间（优先级上限 4×）；利润率改善 = 与行业中位数差距的一半（上限 4 pt）。筛选用，不替代完整模型。</div>`;
}
function lboOut(){
  const p=lboState.p,o=E.lbo(p),sc=E.scenarios(p),mx=E.maxEntry(p);
  const br=o.bridge,parts=[['EBITDA 增长',br.growth,'#059669'],['倍数变化',br.multiple,'#7c3aed'],['去杠杆',br.delever,'#0284c7'],['交易与融资费用',br.fees,'#dc2626'],['管理层期权',br.mgmt,'#dc2626']],mxv=Math.max(1e-9,...parts.map(z=>Math.abs(z[1])));
  const ents=[-2,-1,0,1,2].map(d=>p.entry+d),exs=[-2,-1,0,1,2].map(d=>p.exit+d);
  const flag=(ok,t)=>`<span style="color:${ok?'var(--good)':'#dc2626'}">${ok?'✓':'✕'} ${t}</span>`;
  return `<div class="lboout">
      <div><div class="k">股权投资额</div><div class="v" style="color:${o.inFund?'var(--ink)':'#d97706'}">${money(o.Eq0)}</div><div class="k">${o.inFund?'在':'不在'}基金区间 · 含费用 ${money(o.fees)}</div></div>
      <div><div class="k">入场 EV / 债务</div><div class="v">${money(o.EV0)}</div><div class="k">债务 ${money(o.D0)}（${o.entryLev.toFixed(1)}×）</div></div>
      <div><div class="k">MOIC</div><div class="v">${o.moic!=null?o.moic.toFixed(2)+'×':'—'}</div><div class="k">退出股权 ${money(o.Eq1)}</div></div>
      <div><div class="k">IRR（门槛 ${pct(FUND.hurdle,0)}）</div><div class="v" style="color:${irrColor(o.irr)}">${irrTxt(o.irr)}</div><div class="k">最高可接受入场 ${mx!=null?mx.toFixed(1)+'×':'—'}</div></div></div>
    <div class="memogrid" style="margin-top:10px">
      <div><table class="mt"><tr><th>情景</th><th>增速</th><th>利润率</th><th>退出倍数</th><th>IRR</th><th>MOIC</th></tr>
        ${[['下行',sc.down,p.cagr-0.04,-0.01,p.exit-1.5],['基准',sc.base,p.cagr,p.dMargin,p.exit],['上行',sc.up,p.cagr+0.03,Math.max(p.dMargin,p.gapFull||0),p.exit+1]].map(([l,s2,g,dm,ex])=>`<tr><td>${l}</td><td>${pct(g,1)}</td><td>${dm>=0?'+':''}${(dm*100).toFixed(1)}pt</td><td>${ex.toFixed(1)}×</td><td style="color:${irrColor(s2.irr)}"><b>${irrTxt(s2.irr)}</b></td><td>${s2.moic!=null?s2.moic.toFixed(2)+'×':'—'}</td></tr>`).join('')}</table></div>
      <div style="font-size:12px;display:flex;flex-direction:column;gap:4px">${flag(o.entryLev<=6,'入场总杠杆 '+o.entryLev.toFixed(1)+'×（常见上限 6×）')}${flag(o.cov1==null||o.cov1>=2,'首年利息覆盖 '+(o.cov1?o.cov1.toFixed(1):'—')+'× · 债务契约（covenant）常见要求 ≥ 2.0×')}${flag(o.minCash>=0,'持有期现金'+(o.minCash>=0?'始终为正':'出现缺口 '+money(o.minCash)+'，需循环贷款'))}${flag(o.rows[o.rows.length-1].lev<=3.5,'退出时杠杆 '+o.rows[o.rows.length-1].lev.toFixed(1)+'×')}</div>
    </div>
    <div class="bridge"><div class="k faint" style="font-size:11px">价值桥（股权增值 ${money(o.Eq1-o.Eq0)}，精确对账）</div>
      ${parts.map(([l,v,c])=>`<div class="br"><span>${l}</span><i style="width:${Math.abs(v)/mxv*50}%;background:${v>=0?c:'#dc2626'}"></i><span>${(v>=0?'+':'')+money(v)}</span></div>`).join('')}</div>
    <table class="sens"><tr><th>入场 \\ 退出倍数</th>${exs.map(e=>`<th>${e.toFixed(1)}×</th>`).join('')}</tr>
      ${ents.map(en=>`<tr><th>${en.toFixed(1)}×</th>${exs.map(ex=>{const r=E.lbo({...p,entry:en,exit:ex}).irr;const base=Math.abs(en-p.entry)<1e-9&&Math.abs(ex-p.exit)<1e-9;return `<td class="${base?'base':''}" style="color:${irrColor(r)}">${irrTxt(r)}</td>`;}).join('')}</tr>`).join('')}</table>
    <details class="subd"><summary>年度现金流</summary><table class="subt"><tr><th>年</th><th>收入</th><th>EBITDA</th><th>利息</th><th>税</th><th>Capex</th><th>ΔNWC</th><th>FCF</th><th>优先级债</th><th>杠杆</th></tr>
      ${o.rows.map(r=>`<tr><td>${r.y}</td><td>${money(r.rev)}</td><td>${money(r.E)}</td><td>${money(r.interest)}</td><td>${money(r.tax)}</td><td>${money(r.capex)}</td><td>${money(r.dnwc)}</td><td style="color:${r.fcf>=0?'var(--ink)':'#dc2626'}">${money(r.fcf)}</td><td>${money(r.S)}</td><td>${r.lev.toFixed(1)}×</td></tr>`).join('')}</table></details>`;
}
// ---------- 股权投资回报情景（少数股权 · 不加杠杆）：与 LBO 并排，只用于合成公司，不进入推荐门槛 ----------
function equityHtml(x){
  const C=E.equityCompare(x.r),L=C.lbo,N=C.noDebt,b=C.eq.base,p=C.p,A=E.EQ_DEMO;
  if(!b.ok)return `<div class="hint">公司现有债务超过入场企业价值，股权价值为负，无法按少数股权测算。</div>`;
  const mo=v=>v!=null&&isFinite(v)?v.toFixed(2)+'×':'—',pp=v=>(v>=0?'+':'−')+Math.abs(v*100).toFixed(1)+' 个百分点';
  const irrPair=(o,lab,sub)=>`<div><div class="k">${lab}</div><div class="v"><span style="color:${irrColor(o.irr)}">${irrTxt(o.irr)}</span> <span style="font-size:14px;color:var(--muted);font-weight:500">· MOIC ${mo(o.moic)}</span></div><div class="d">${sub}</div></div>`;
  const sc=['down','base','up'].map(k=>C.eq[k]);
  return `<div class="twoscore" style="margin-top:4px">
      ${irrPair(L,'LBO 基准 IRR / MOIC（默认假设）',`控股 · 新增债务 ${C.lev.toFixed(2)}× EBITDA · 股权 ${money(L.Eq0)}`)}
      ${irrPair(b,'股权情景基准 IRR / MOIC（演示假设）',`${pct(A.stake,0)} 少数股权 · 不加杠杆 · 投资 ${money(b.inv)}`)}</div>
    <div class="probnote" style="margin-top:10px">两者差别来自是否加杠杆、是否控股：LBO 新增 ${C.lev.toFixed(2)}× EBITDA 债务（对 IRR 的影响 <b>${pp(L.irr-N.irr)}</b>）${C.dMargin>0?`，并以控股地位把利润率提高 ${(C.dMargin*100).toFixed(2)} pt`:'，控股带来的是退出时的整体出售权和管理层期权池安排（这家公司利润率不低于行业中位数，LBO 也没有计入利润率改善）'}；股权情景不加杠杆、不控股，没有利润率改善计划，另承担 ${pct(A.scen.base.dilution,0)} 稀释（控股与条款差异的影响 <b>${pp(N.irr-C.eqUnlev.irr)}</b>）${b.D>0?`；此外股权情景里公司保留现有 ${x.r.co.leverage}× 债务，LBO 则在交易中整体再融资（影响 <b>${pp(C.eqUnlev.irr-b.irr)}</b>）`:''}。</div>
    <div class="hint">拆分方法：中间情景 = 同一 LBO 去掉全部新增债务（仍控股、仍有利润率改善和管理层期权池），IRR ${irrTxt(N.irr)}。LBO 减中间情景 = 杠杆的影响；中间情景减股权情景${b.D>0?`（先假设公司无现有债务，IRR ${irrTxt(C.eqUnlev.irr)}）`:''} = 控股与条款的影响${b.D>0?'；最后一步 = 公司现有债务的影响':''}。</div>
    <table class="mt" style="margin-top:10px"><tr style="white-space:nowrap"><th>情景</th><th>增速</th><th>利润率</th><th>退出倍数</th><th>稀释</th><th>退出方式</th><th>IRR</th><th>MOIC</th></tr>
      ${sc.map(o=>`<tr><td style="white-space:nowrap">${o.label}</td><td>${pct(o.cagr,1)}</td><td style="white-space:nowrap">${o.dMargin?((o.dMargin>0?'+':'')+(o.dMargin*100).toFixed(1)+'pt'):'不变'}</td><td>${o.exitMult.toFixed(1)}×</td><td>${pct(o.dilution,0)}</td><td class="faint">${esc(o.exitRoute)}</td><td style="color:${irrColor(o.irr)};white-space:nowrap"><b>${irrTxt(o.irr)}</b></td><td>${mo(o.moic)}</td></tr>`).join('')}</table>
    <h4 style="font-size:11.5px;color:var(--faint);margin:12px 0 6px;font-weight:600">默认假设 <span class="pill warn" style="font-size:10.5px">演示假设</span></h4>
    <table class="mt">
      <tr><td style="white-space:nowrap">投资金额<br>持股比例</td><td>入场买入 ${pct(A.stake,0)} 股权，投资 ${money(b.inv)}（含 ${pct(A.feeTx,0)} 交易费用）；入场股权价值 ${money(b.EqV0)} = EV ${money(b.EV0)}（${p.entry.toFixed(2)}×，与 LBO 入场倍数相同）${b.D>0?` − 现有债务 ${money(b.D)}（${x.r.co.leverage}×，维持不变，利率 ${pct(A.rDebt,1)}）`:'，公司无负债'}。<span class="faint">${b.inFund?'在':'不在'}基金单笔区间 $${FUND.checkMin}–${FUND.checkMax}M 内，仅供参考，不参与推荐分类。</span></td></tr>
      <tr><td>持有期</td><td>${A.years} 年（与 LBO 一致）；持有期内不分红，经营现金流留在公司，退出时计入股权价值</td></tr>
      <tr><td>退出方式</td><td>基准：${esc(A.scen.base.exitRoute)}；下行：${esc(A.scen.down.exitRoute)}；上行：${esc(A.scen.up.exitRoute)}</td></tr>
      <tr><td>退出估值</td><td>退出倍数 = 入场倍数 × ${A.scen.down.multX} / ${A.scen.base.multX} / ${A.scen.up.multX}（下行 / 基准 / 上行）；基准情景退出股权价值 ${money(b.EqV1)}，为入场的 ${b.valueX.toFixed(2)} 倍</td></tr>
      <tr><td>稀释</td><td>期权池扩充与后续融资，累计 ${pct(A.scen.down.dilution,0)} / ${pct(A.scen.base.dilution,0)} / ${pct(A.scen.up.dilution,0)}；按不带来新增资金保守处理。基准情景退出时持股 ${pct(b.stake1,0)}</td></tr>
      <tr><td>经营</td><td>收入增速沿用 LBO（${pct(p.cagr,1)}/年）；不控股，没有利润率改善计划</td></tr>
    </table>
    <div class="hint">演示假设，不是任何真实公司的融资条款。只用当前查看月份及之前的数据；不改变推荐分类（Act now 等四道门槛仍按 LBO 判断）。</div>`;
}
function openDrawer(id,t=tm){
  const Rr=R(t),x=Rr.byId.get(id),c=E.byId.get(id);
  const {ev,risks}=E.explain(x),an=E.analog(x),path=E.introPath(c),fit=fitScore(x),r=x.r,S=c.series,w=Rr.w,m=E.memo(x);
  const cfoEv=c.events.filter(e=>e.type==='cfo'&&e.month<=t).pop();
  const value=FACTORS.filter(F=>F.group==='value');
  const fbar=(k,wt,contrib)=>`<div class="factorbar"><div class="fn">${FNAME[k].name}</div><div class="track"><div class="fill" style="width:${r.fac[k]}%;background:${FCOL[k]}"></div></div><div class="fv">${Math.round(r.fac[k])}</div><div class="fw">×${Math.round(wt*100)}%</div>${contrib!=null?`<div class="fc" style="color:${contrib>=0?'var(--good)':'#dc2626'}">${contrib>=0?'+':''}${contrib.toFixed(1)}</div>`:''}</div>`;
  const email=n=>(n.split(' ')[0]+'.'+n.split(' ').slice(-1)[0]).toLowerCase().replace(/[^a-z.]/g,'')+'@'+c.domain;
  el('drawer').innerHTML=`
   <div class="dx" data-close>✕</div>
   <div class="dhead">
     ${probBadge(x,true)}
     <div style="min-width:0"><div class="dtitle">${esc(c.name)}</div>
       <div class="meta"><span class="pill">${esc(SZ[c.sector])} · ${esc(c.subsector)}</span>${c.platform?`<span class="pill plat">大型平台 · 也覆盖 ${esc(c.alsoIn.map(z=>SZ[z]).join('、'))}</span>`:''}<span class="pill">${esc(ownerPill(r))}</span><span class="pill">${esc(RZ[c.region])}</span><span class="pill">EBITDA ${money(r.ebitda)}${r.marginEst?'*':''}</span>${fit!=null?`<span class="pill fit">匹配 ${fit}</span>`:''}</div></div>
   </div>
   <div class="twoscore">
     <div><div class="k">进入交易流程的概率（12 个月）· 时机</div><div class="v" style="color:${REC[x.rec]}">${x.p!=null?pct(x.p,1):recLabel(x.rec)}</div><div class="d">${x.p!=null?`同期基准 ${pct(Rr.cal.base,1)} · ${x.lift.toFixed(2)}×${x.propChance!=null?` · 独家可能 ${pct(x.propChance,0)}`:''}`:x.rec==='Auction'||x.rec==='Done'?'不再给出概率':'校准样本不足，按排名分档'}</div></div>
     <div><div class="k">投资吸引力 · 价值（含价格）</div><div class="v" style="color:#6d28d9">${Math.round(r.attr)}</div><div class="d">财务 35% · 价值创造 25% · 杠杆 20% · 价格 20%</div></div>
   </div>
   ${t<NOW?`<div class="probnote"><span style="color:var(--acc2)">你在看 ${NOW-t} 个月前的视角，备忘录与所有数字只用当时可见的数据。</span></div>`:''}

   <div class="sec"><h3>投委会前筛选备忘录（<span class="term">pre-IC memo</span>）</h3>${memoHtml(x,m)}</div>

   ${r.state!=='done'?`<div class="sec"><h3>LBO 回报测算</h3>${lboHtml(x)}</div>`:''}

   ${r.state!=='done'?`<div class="sec" id="eqcase"><h3>股权投资回报情景 · 少数股权、不加杠杆</h3>${equityHtml(x)}</div>`:''}

   <div class="sec"><h3>公司概况（截至所选时点）</h3>
     <div class="prof">
       <div>估计收入<b>${money(r.revenue)}</b></div><div>EBITDA${r.marginEst?'（估）':''}<b>${money(r.ebitda)}</b></div>
       <div>EBITDA 利润率<b>${pct(r.margin,1)}</b></div><div>员工数<b>${S.hc[t].toLocaleString()}</b></div>
       <div>现有杠杆<b>${c.hasDebt?c.leverage+'×':'无负债'}</b></div><div>行业 EV/EBITDA<b>${r.sectorMult}×</b></div>
       <div>股东<b style="font-size:12px">${esc(c.own==='sponsor'?c.sponsor:c.own==='division'?c.parent:c.own==='public'?'公众股东 · '+c.ticker:'创始人家族')}</b></div>
       <div>规模段<b style="font-size:12px">${esc(SIZE_ZH[sizeBand(r.ebitda)].split('（')[0])}</b></div>
     </div></div>

   <div class="sec"><h3>得分拆解 · ${esc(weightSource(t))}</h3>
     <div style="display:flex;gap:16px;align-items:center;flex-wrap:wrap">
       <div style="flex:0 0 auto">${radarChart([{vals:FK.map(k=>r.fac[k]),color:'#0284c7'}],190)}</div>
       <div style="flex:1;min-width:250px">
         <div class="hint" style="margin:0 0 4px">进入交易流程的概率所用因子（最右列 = 相对中位数的贡献）</div>
         ${FK.map(k=>fbar(k,w[k],x.contrib[k])).join('')}
         <div class="hint" style="margin:8px 0 4px">吸引力构成（另含价格 20%：行业倍数历史分位 ${Math.round(r.rich)}，价格分 ${Math.round(r.priceScore)}）</div>
         ${value.map(F=>fbar(F.key,E.ATTR_W[F.key],null)).join('')}
       </div>
     </div>
     <details class="subd"><summary>子信号明细（数据覆盖 ${Math.round(r.coverage*100)}%）</summary>
       <table class="subt"><tr><th>子信号</th><th>原始值</th><th>分位</th><th>来源</th></tr>
       ${E.SUBS.filter(s=>E.applies(s,c)).map(s=>`<tr><td>${s.lead?'<span class="leading" style="margin:0 4px 0 0">先行</span>':''}${s.name}</td><td>${rawTxt(s.k,r)}</td><td>${r.pct[s.k]!=null?Math.round(r.pct[s.k]):'<span class="faint">—</span>'}</td><td class="faint">${s.src}</td></tr>`).join('')}</table></details>
   </div>

   <div class="sec"><h3>证据链 · 带时间戳、可溯源</h3>
     ${ev.length?ev.map(e=>`<div class="ev"><div class="ic">${evBadge(e.icon)}</div><div><div>${esc(e.label)}${e.lead?'<span class="leading">先行</span>':''}</div><div class="src">${esc(e.src)} · 置信 ${Math.round(e.conf*100)}% · ${agoTxt(e.ago)}</div></div></div>`).join(''):'<div class="hint">没有突出的先行事件。</div>'}
   </div>

   <div class="sec"><h3>关键人物</h3>
     <div class="founder"><div class="fh"><div class="avatar">${esc(c.people.ceo.name.split(' ').map(s=>s[0]).join(''))}</div>
       <div><div><b>${esc(c.people.ceo.name)}</b> <span class="faint">· ${esc(c.people.ceo.title)} · ${Math.floor(c.people.ceo.age0+t/12)} 岁</span></div>
       <div style="font-size:11.5px;color:var(--muted);margin-top:2px">✉️ <span style="color:var(--acc2)">${esc(email(c.people.ceo.name))}</span> <span class="faint" style="font-size:10.5px">· 合成邮箱（.example）</span></div></div>
       <button class="li" data-li="1">in · 领英</button></div></div>
     <div class="founder"><div class="fh"><div class="avatar">${esc((cfoEv?cfoEv.name:c.people.cfo.name).split(' ').map(s=>s[0]).join(''))}</div>
       <div><div><b>${esc(cfoEv?cfoEv.name:c.people.cfo.name)}</b> <span class="faint">· CFO${cfoEv?` · ${agoTxt(t-cfoEv.month)}上任（来自${esc(cfoEv.from)}）`:''}</span></div></div>
       <button class="li" data-li="1">in · 领英</button></div></div>
   </div>

   <div class="sec"><h3>Warm intro 路径 ${path?`<span class="faint" style="font-weight:400">· ${path.level}（路径强度 ${pct(path.total,0)}）</span>`:''}</h3>
     ${path?`<div class="path">${path.nodes.map((n,i)=>`<span class="node ${n.type==='you'?'you':n.type==='target'?'target':''}">${esc(n.label)}</span>${i<path.strengths.length?`<span class="arrow">→ <span class="edge">${path.strengths[i].toFixed(2)}</span> →</span>`:''}`).join('')}</div>
       <div class="hint">Dijkstra，边代价 −ln(亲密度)。${path.viaBanker?'注意：路径经过投行：这类接触往往会把交易推向拍卖，优先考虑其他路径。':''}</div>`:'<div class="hint">图谱中暂无可达路径 —— 建议通过行业活动或运营合伙人冷启动。</div>'}
   </div>

   <div class="sec"><h3>时间序列 · 截至所选时点${r.banker||r.deal?' <span class="faint" style="font-weight:400">· 橙点 = 进入交易</span>':''}</h3>
     <div class="sp-grid">
       ${[['估计收入（$M）','rev','#3b82f6'],['员工数','hc','#059669'],['财务岗位招聘（个/月）','fin','#d97706'],['EBITDA 利润率','margin','#7c3aed']].map(([lb,k,col])=>{const a=S[k];const mk=(r.banker||r.deal)?Math.min(r.banker?r.banker.month:99,r.deal?r.deal.month:99):null;return `<div class="sp-card"><div class="t"><span>${lb}</span><span>${a?(k==='margin'?pct(a[t],1):a[t].toLocaleString()):''}</span></div>${sparkline(a,t,{color:col,mark:mk})}</div>`;}).join('')}
     </div>
   </div>

   <div class="sec"><h3>历史类比 · 竞争格局</h3>
     <p style="color:var(--muted);font-size:12.5px;margin:4px 0">${an?`最相似的历史案例：<b>${esc(an.co.name)}</b>（${esc(OZ[an.co.own])}）—— 它<b>进入交易前 6 个月</b>的因子画像与这家公司当前相似度 ${pct(an.sim,0)}，${agoTxt(an.ago)}进入交易${an.deal?`，最终被 ${esc(an.deal.buyer)} 以 ${an.deal.mult}× 收购（${an.deal.process==='auction'?'拍卖':'独家'}）`:''}。`:'该时点之前还没有足够的交易案例可供类比。'}<br>
     同行业目前有 <b>${r.sponsorPeers}</b> 家 PE 持有的企业${r.sponsorPeers>=8?'，买方竞争激烈':''}。</p>
   </div>

   <div class="sec"><h3>你的判断 · 只有时机层面的判断会调整时机模型</h3>
     ${t===NOW&&r.state!=='done'?`<div style="display:flex;gap:8px;flex-wrap:wrap">
       <button class="btn" style="background:var(--act);color:#fff" data-fb="act">推进接触</button>
       <button class="btn" style="background:var(--watch);color:#fff" data-fb="watch">重点跟踪</button>
       <button class="btn ghost" id="passBtn">Pass…</button></div>
       <div id="passReasons" style="display:none;margin-top:8px"><div class="hint" style="margin-bottom:6px">Pass 的原因？只有"近期不会卖"会调整时机模型。</div>
         <div style="display:flex;gap:6px;flex-wrap:wrap">${PASS_REASONS.map(([k,l])=>`<button class="seg" data-pr="${k}">${l}</button>`).join('')}</div></div>
       <div class="hint" id="fbmsg">当前状态：${STATUS_ZH[statusOf(c)]}</div>`
     :t!==NOW?`<div class="hint">判断只能基于"现在"的信息给出。<a id="tonow" style="cursor:pointer">回到现在 →</a></div>`:'<div class="hint">该公司已完成交易。</div>'}
   </div>`;
  el('drawer').querySelectorAll('[data-fb]').forEach(b=>b.onclick=()=>feedback(id,b.dataset.fb));
  const pb2=el('passBtn');if(pb2)pb2.onclick=()=>{el('passReasons').style.display='block';};
  el('drawer').querySelectorAll('[data-pr]').forEach(b=>b.onclick=()=>feedback(id,'pass',b.dataset.pr));
  el('drawer').querySelectorAll('[data-lbo]').forEach(inp=>inp.oninput=()=>{const v=parseFloat(inp.value);if(!isFinite(v))return;const k=inp.dataset.lbo;lboState.p[k]=k==='years'?Math.max(1,Math.min(10,Math.round(v))):v/(+inp.dataset.scale);el('lboOut').innerHTML=lboOut();});
  const mc=el('memoCopy');if(mc)mc.onclick=()=>{const txt=memoText(x,m),done=()=>{mc.textContent='✓ 已复制';setTimeout(()=>mc.textContent='复制备忘录',1500);};
    if(navigator.clipboard&&navigator.clipboard.writeText)navigator.clipboard.writeText(txt).then(done).catch(()=>{fallbackCopy(txt);done();});else{fallbackCopy(txt);done();}};
  const tn=el('tonow');if(tn)tn.onclick=()=>{tm=NOW;if(VIEWS[view].tm)render();openDrawer(id,NOW);};
  el('scrim').classList.add('on');el('drawer').classList.add('on');el('drawer').scrollTop=0;
}
function fallbackCopy(txt){const ta=document.createElement('textarea');ta.value=txt;document.body.appendChild(ta);ta.select();try{document.execCommand('copy');}catch(e){}document.body.removeChild(ta);}
function closeDrawer(){el('scrim').classList.remove('on');el('drawer').classList.remove('on');}
el('scrim').onclick=()=>{closeDrawer();closeCompare();};

// ---------- 人在环路 ----------
// 只有"时机"层面的判断才调整时机模型：推进接触（认为近期会卖）→ 正向；Pass 且原因是"近期不会卖"→ 负向。
// 价格、规模、管理层原因的 Pass 不说明时机信号错了，只记录；"行业/论点不符"只调整行业偏好（匹配分）。
const PASS_REASONS=[['nosale','近期不会卖'],['price','价格 / 回报不合适'],['size','规模不合适'],['thesis','行业或论点不符'],['mgmt','管理层或风险问题']];
function feedback(id,kind,reason){
  const Rr=R(NOW),x=Rr.byId.get(id);if(!x)return;
  const c=x.r.co,before=activeW(NOW);let msg='';
  const timingY=kind==='act'?1:(kind==='pass'&&reason==='nosale')?0:null;
  const gaps=FK.map(k=>x.r.fac[k]-meanA(Rr.live.map(z=>z.r.fac[k]))),gm=meanA(gaps),why=FK.map((k,i)=>({k,gap:gaps[i],rel:gaps[i]-gm}));
  if(timingY!=null){
    why.forEach(q=>{fbDelta[q.k]=clamp((fbDelta[q.k]||0)+0.06*(timingY-0.5)*q.rel/100,-0.25,0.25);});
    const after=activeW(NOW),ch=FK.map(k=>({k,d:after[k]-before[k]})).sort((a,b)=>Math.abs(b.d)-Math.abs(a.d)).filter(z=>Math.abs(z.d)>=0.0005).slice(0,2);
    msg=ch.length?'时机权重：'+ch.map(z=>{const q=why.find(v=>v.k===z.k);return `${FNAME[z.k].short} ${(before[z.k]*100).toFixed(1)}% → ${(after[z.k]*100).toFixed(1)}%（该因子在这家公司相对${q.rel>=0?'突出':'偏弱'}，你判断它近期${timingY?'会':'不会'}卖 → ${z.d>0?'上调':'下调'}）`;}).join('；')
      :(()=>{const b=baseW(NOW),zero=why.filter(q=>(timingY?q.rel<0:q.rel>0)&&b[q.k]<0.005).map(q=>FNAME[q.k].short);return zero.length?`时机权重几乎不变：需要下调的因子（${zero.join('、')}）权重已经是 0`:'时机权重几乎不变';})();
  }else if(kind==='watch')msg='只更新管道状态，不调整模型';
  else msg=({price:'这类 Pass 说明价格或回报不合适，不说明时机信号错了，所以不调整时机模型；价格回到最高可接受倍数以下时值得再看',size:'规模不合适与时机无关，不调整模型；可考虑联合投资或转介',mgmt:'管理层或风险问题与时机无关，只记录，进入尽调要点库'})[reason]||'';
  if(kind==='act')sectorPref[c.sector]=clamp((sectorPref[c.sector]||0)+4,-20,20);
  if(kind==='pass'&&reason==='thesis'){sectorPref[c.sector]=clamp((sectorPref[c.sector]||0)-4,-20,20);msg=`行业偏好：${SZ[c.sector]}匹配分 ${sectorPref[c.sector]}（只影响论点匹配排序，不改时机模型和吸引力）`;}
  statusMap[id]=kind==='act'?'Contacted':kind==='watch'?'Watching':'Passed';
  fbLog.push({ts:Date.now(),id,name:c.name,kind,reason:reason||null,sector:c.sector,rec:x.rec,msg});persist();
  const m=el('fbmsg');if(m)m.innerHTML=`<span style="color:var(--good)">✓ 已移入「${STATUS_ZH[statusMap[id]]}」${reason?`（原因：${PASS_REASONS.find(r=>r[0]===reason)[1]}）`:''}。</span>${esc(msg)}。`;
  const pr=el('passReasons');if(pr)pr.style.display='none';
  renderBody();
}

// ---------- 对比 ----------
const CMP_COLORS=["#0284c7","#7c3aed","#059669","#d97706"];
function openCompare(){
  const Rr=R(),xs=[...compare].map(id=>Rr.byId.get(id)).filter(Boolean);if(xs.length<2)return;
  const rows=[
    ['进入交易流程的概率',x=>x.p!=null?`<b style="color:${REC[x.rec]}">${pct(x.p,1)}</b> <span class="faint">×${x.lift.toFixed(1)}</span>`:recLabel(x.rec)],
    ['投资吸引力',x=>`<b style="color:#6d28d9">${Math.round(x.r.attr)}</b>`],['建议',x=>recTag(x.rec)],
    ['行业',x=>esc(SZ[x.r.co.sector])],['股东',x=>esc(ownerPill(x.r))],['EBITDA',x=>money(x.r.ebitda)+(x.r.marginEst?'*':'')],['利润率',x=>pct(x.r.margin,1)],
    ['基准 IRR · MOIC',x=>{const o=lboOf(x);return `<span style="color:${irrColor(o.irr)}">${irrTxt(o.irr)}</span>`+(o.moic!=null?` · ${o.moic.toFixed(2)}×`:'');}],
    ['下行 IRR',x=>{const o=E.scenarios(E.lboDefaults(x.r)).down;return `<span style="color:${irrColor(o.irr)}">${irrTxt(o.irr)}</span>`;}],
    ['最高可接受入场',x=>{const m=E.maxEntry(E.lboDefaults(x.r));return m!=null?m.toFixed(1)+'×':'—';}],
    ['股权投资额',x=>{const o=lboOf(x);return money(o.Eq0)+(o.inFund?'':'（超出基金区间）');}],['接触方式',x=>x.propChance!=null?(x.access==='proprietary'?'有独家机会':'预计拍卖')+` · ${pct(x.propChance,0)}`:'—'],['独家价 IRR',x=>x.lboProp?`<span style="color:${irrColor(x.lboProp.irr)}">${irrTxt(x.lboProp.irr)}</span>`:'—'],
    ['数据覆盖',x=>Math.round(x.r.coverage*100)+'%'],['引荐路径',x=>{const p=E.introPath(x.r.co);return p?`${p.level} · ${pct(p.total,0)}`:'—';}],
  ];
  const best=k=>Math.max(...xs.map(x=>x.r.fac[k]));
  el('cmpmodal').innerHTML=`<div class="cmpcard">
    <div class="cmphead"><h2>并排对比 · ${tm<NOW?NOW-tm+' 个月前视角':'现在'}</h2><div class="dx" data-close>✕</div></div>
    <div class="cmplegends">${xs.map((x,i)=>`<span class="cmplegend"><i style="background:${CMP_COLORS[i]}"></i>${esc(x.r.co.name)}</span>`).join('')}</div>
    <div class="cmpgrid"><div class="cmpradar">${radarChart(xs.map((x,i)=>({vals:FK.map(k=>x.r.fac[k]),color:CMP_COLORS[i]})),260)}</div>
      <table class="cmptable"><tbody>
        ${rows.map(([k,fn])=>`<tr><td class="cmpk">${k}</td>${xs.map(x=>`<td>${fn(x)}</td>`).join('')}</tr>`).join('')}
        <tr class="cmpsep"><td class="cmpk">五因子（分位）</td>${xs.map((x,i)=>`<td style="color:${CMP_COLORS[i]}">●</td>`).join('')}</tr>
        ${FK.map(k=>`<tr><td class="cmpk">${FNAME[k].name}</td>${xs.map((x,i)=>{const v=Math.round(x.r.fac[k]),b=Math.round(best(k));return `<td style="color:${CMP_COLORS[i]};${v===b?'font-weight:700':''}">${v}${v===b?' ▲':''}</td>`;}).join('')}</tr>`).join('')}
      </tbody></table></div>
    <h3 class="cmpsub">时间序列（截至所选时点）</h3>
    <div class="cmpsignals">${[['估计收入','rev'],['员工数','hc'],['财务岗位招聘','fin'],['EBITDA 利润率','margin']].map(([t,k])=>`<div class="cmpsigcol"><div class="cmpsigt">${t}</div>
      ${xs.map((x,i)=>`<div class="cmpsigrow"><span style="color:${CMP_COLORS[i]};font-size:11px;width:110px;flex-shrink:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap">${esc(x.r.co.name)}</span><div style="flex:1">${sparkline(x.r.co.series[k],tm,{w:150,h:30,color:CMP_COLORS[i]})}</div></div>`).join('')}</div>`).join('')}</div>
  </div>`;
  el('scrim').classList.add('on');el('cmpmodal').classList.add('on');
}
function closeCompare(){el('scrim').classList.remove('on');el('cmpmodal').classList.remove('on');}

// ---------- 全局事件委托 ----------
document.addEventListener('click',e=>{
  if(e.target.closest('[data-li]')){e.stopPropagation();toast('演示环境的人物是合成的，不链接真实领英档案；生产环境通过授权人物数据商匹配');return;}
  if(e.target.closest('[data-close]')){closeDrawer();closeCompare();}
});

// ---------- 命令面板 ⌘K ----------
function buildCommands(){
  const cmds=[];
  // 每个原页面一条命令：单页入口显示入口名，合并入口显示"入口 › 页内切换"，执行时打开对应入口并选中该切换
  NAV_GROUPS.forEach(g=>g.views.forEach(([v,l])=>cmds.push({icon:'页',label:'前往 · '+(g.views.length>1?g.label+' › '+l:g.label),hint:'视图',run:()=>goView(v)})));
  cmds.push({icon:'时',label:'历史时点 · 回到现在',hint:'操作',run:()=>{tm=NOW;render();}});
  cmds.push({icon:'时',label:'历史时点 · 回到 18 个月前',hint:'操作',run:()=>{tm=NOW-18;if(!VIEWS[view].tm)goView('companies');else render();}});
  cmds.push({icon:'时',label:'历史时点 · 从最早月份按月回看',hint:'操作',run:()=>{if(!VIEWS[view].tm)goView('overview');tm=E.T_MIN;render();togglePlay();}});
  cmds.push({icon:'权',label:'权重 · 自适应（walk-forward 学习）',hint:'操作',run:()=>{weightMode='adaptive';persist();render();}});
  cmds.push({icon:'权',label:'权重 · 专家权重',hint:'操作',run:()=>{weightMode='expert';persist();render();}});
  cmds.push({icon:'重',label:'重置反馈与权重微调',hint:'操作',run:()=>{fbDelta={};sectorPref={};fbLog=[];statusMap={};persist();render();toast('已重置');}});
  cmds.push({icon:'筛',label:'只看 Act now',hint:'操作',run:()=>{recFilter='Act now';goView('companies');}});
  [['大型并购基金（股权 $300M–1.5B，IRR 门槛 18%）',300,1500,0.18],['上中型市场基金（$40–200M，20%）',40,200,0.20],['中型市场基金（$15–75M，22%）',15,75,0.22]].forEach(([l,a,b,h])=>cmds.push({icon:'基',label:'基金设置 · '+l,hint:'设置',run:()=>{setFundUI({checkMin:a,checkMax:b,hurdle:h});if(view==='companies')render();else goView('companies');toast('已切换：'+l);}}));
  cmds.push({icon:'事',label:'交易信号 · 新任 CFO',hint:'操作',run:()=>{evFilter='cfo';goView('events');}});
  cmds.push({icon:'事',label:'交易信号 · 激进投资者 13D',hint:'操作',run:()=>{evFilter='activist';goView('events');}});
  SEC.forEach(s=>cmds.push({icon:'域',label:`AI 领域筛选 · ${SZ[s]} ${s}`,hint:'AI 领域',run:()=>{filterSector=s;goView('companies');}}));
  DR.REGIONS.forEach(r=>cmds.push({icon:'区',label:`地区筛选 · ${RZ[r]} ${r}`,hint:'地区',run:()=>{filterRegion=r;goView('companies');}}));
  GHD.repos.forEach(r=>cmds.push({icon:'码',label:r.co+'（GitHub '+r.repo+'）',hint:'GitHub 开发活跃度',run:()=>{if(view!=='gh')goView('gh');openGhDrawer(r.repo);}}));
  RL.cos.forEach(c=>cmds.push({icon:'实',label:c.name+'（真实公司）',hint:`${SZ[c.s]} · ${RL_STS[c.st]}`,run:()=>{if(view!=='real')goView('real');openRealDrawer(c.id);}}));
  R().items.slice().sort((a,b)=>evScore(b)-evScore(a)).forEach(x=>cmds.push({icon:'司',label:x.r.co.name,hint:`${SZ[x.r.co.sector]} · ${x.p!=null?pct(x.p):recLabel(x.rec)}`,run:()=>openDrawer(x.r.id)}));
  return cmds;
}
let _cmds=[],_cmdSel=0,_cmdFiltered=[];
function openPalette(){_cmds=buildCommands();_cmdSel=0;el('palette').classList.add('on');el('scrim2').classList.add('on');const i=el('cmdinput');i.value='';renderCmdList('');i.focus();}
function closePalette(){el('palette').classList.remove('on');el('scrim2').classList.remove('on');}
function renderCmdList(q){
  const ql=q.trim().toLowerCase();
  _cmdFiltered=(ql?_cmds.filter(c=>(c.label+c.hint).toLowerCase().includes(ql)):_cmds).slice(0,40);if(_cmdSel>=_cmdFiltered.length)_cmdSel=0;
  el('cmdlist').innerHTML=_cmdFiltered.length?_cmdFiltered.map((c,i)=>`<div class="cmditem ${i===_cmdSel?'sel':''}" data-i="${i}"><span class="ci">${c.icon}</span><span class="cl">${esc(c.label)}</span><span class="ch">${esc(c.hint)}</span></div>`).join(''):'<div class="cmdempty">无匹配命令</div>';
  el('cmdlist').querySelectorAll('.cmditem').forEach(d=>d.onclick=()=>runCmd(+d.dataset.i));
  const s=el('cmdlist').querySelector('.sel');if(s)s.scrollIntoView({block:'nearest'});
}
function runCmd(i){const c=_cmdFiltered[i];if(!c)return;closePalette();c.run();}
document.addEventListener('keydown',e=>{
  if((e.metaKey||e.ctrlKey)&&e.key.toLowerCase()==='k'){e.preventDefault();el('palette').classList.contains('on')?closePalette():openPalette();return;}
  if(el('palette').classList.contains('on')){
    if(e.key==='Escape')closePalette();
    else if(e.key==='ArrowDown'){e.preventDefault();_cmdSel=Math.min(_cmdFiltered.length-1,_cmdSel+1);renderCmdList(el('cmdinput').value);}
    else if(e.key==='ArrowUp'){e.preventDefault();_cmdSel=Math.max(0,_cmdSel-1);renderCmdList(el('cmdinput').value);}
    else if(e.key==='Enter'){e.preventDefault();runCmd(_cmdSel);}
    return;
  }
  if(e.key==='Escape'){closeDrawer();closeCompare();}
});
el('scrim2').onclick=closePalette;
el('cmdinput').addEventListener('input',e=>{_cmdSel=0;renderCmdList(e.target.value);});
el('cmdkbtn').onclick=openPalette;

render();
setTimeout(()=>{E.backtest();btReady=true;renderObs();},40);
window.__dealradar={E,DATA,R,setTm,goView,openDrawer};
})();
