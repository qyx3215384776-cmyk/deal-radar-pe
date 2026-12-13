// ============================================================================
// Deal Radar PE · 评分引擎
// ----------------------------------------------------------------------------
// PE 的超额收益来自两件事：比别人更早知道谁要卖（时机），以及买进来能改善什么（价值）。
// 所以引擎输出两个分数，刻意分开：
//   · 上市场概率：未来 H=12 个月内公司进入交易流程（聘请投行或完成独家交易）的校准概率。
//                 由五因子 + 学习权重得出，可回测。
//   · 投资吸引力：财务质量 × 价值创造空间 × 杠杆承受力 的加权分位，专家权重。
//                 没有真实回报数据之前无法回测，界面上如实标注。
// 设计原则（与 VC 版一致）
//  1. 时点一致：snapshot(t) 只读取 ≤ t 的观测；校准与权重学习只用 t-H 之前已揭晓的标签。
//     tests/leakage_test.js 截断或打乱 t 之后的数据，验证全部输出逐位不变。
//  2. 横截面分位：子信号转成同一时点的分位；股东类型专属信号（实控人年龄、PE 持有期等）
//     只在适用的公司之间比较；"不适用"不等于"缺失"。
//  3. 缺失如实处理并按证据量向中位数收缩；给出覆盖度。
//  4. 已进入拍卖或已交割的公司单列，不参与预测排序 —— 目标是抢在投行之前。
// ============================================================================
(function(){
'use strict';

const H=12, W=12, T_MIN=12, TOP=0.10;
const ACT_LIFT=2.0, WATCH_LIFT=1.2, ATTR_MIN=50, NURTURE_ATTR=60, PROP_MIN=0.40;
const FACTORS=[
  {key:'ready',name:'交易可得性',short:'可得性',group:'timing'},
  {key:'heat', name:'行业与退出环境',short:'行业热度',group:'timing'},
  {key:'fin',  name:'财务质量',short:'财务',group:'value'},
  {key:'vc',   name:'价值创造空间',short:'价值创造',group:'value'},
  {key:'lev',  name:'杠杆承受力',short:'杠杆',group:'value'},
];
const FK=FACTORS.map(f=>f.key);
const EXPERT_W={ready:.50,heat:.20,fin:.15,vc:.05,lev:.10}; // 上市场概率的专家先验
const ATTR_W={fin:.35,vc:.25,lev:.20};  // 投资吸引力 = 这三项 + 价格 20%（行业倍数在自身历史中越便宜越高）
const PRICE_W=.20;
const FUND={name:'Fund IV（示例）',checkMin:40,checkMax:200,hurdle:0.20}; // 单笔股权投资额区间（$M）与基准情景 IRR 门槛
const PROP_PRIOR={founder:.65,sponsor:.30,division:.35,public:.10};   // 独家成交比例的先验（样本不足时使用）

// 子信号：ap = 适用的股东类型（'debt' 表示有负债的公司）；data = 计入数据覆盖度
const SUBS=[
  {k:'own_age', f:'ready',name:'实控人年龄（无已知接班人 +6）',src:'人物数据',ap:['founder'],lead:true},
  {k:'own_hold',f:'ready',name:'PE 持有月数',src:'PitchBook / Capital IQ',ap:['sponsor'],lead:true},
  {k:'own_act', f:'ready',name:'激进投资者 13D（近 18 个月）',src:'SEC EDGAR',ap:['public'],lead:true},
  {k:'own_rev', f:'ready',name:'母公司战略评估（近 12 个月）',src:'公告 / 新闻',ap:['division'],lead:true},
  {k:'cfo',     f:'ready',name:'新任 CFO（近 18 个月）',src:'人物数据',lead:true},
  {k:'auditor', f:'ready',name:'审计机构升级为四大（近 24 个月）',src:'审计 / 尽调数据',ap:['founder','division'],lead:true},
  {k:'fin_hire',f:'ready',name:'财务岗位招聘（近 6 月 − 前 6 月）',src:'招聘数据',data:true,lead:true},
  {k:'debt',    f:'ready',name:'债务到期临近程度',src:'信贷数据',ap:'debt',lead:true},
  {k:'sec_deals',f:'heat',name:'同行业近 12 个月交易密度',src:'PitchBook'},
  {k:'sec_mult', f:'heat',name:'行业 EV/EBITDA 12 个月变化',src:'Capital IQ'},
  {k:'rev_g',   f:'fin',name:'收入增速（估计，12 个月斜率）',src:'Grata / SourceScrub',data:true},
  {k:'margin',  f:'fin',name:'EBITDA 利润率',src:'财务数据',data:true},
  {k:'hc_g',    f:'fin',name:'员工数增速（12 个月）',src:'人物数据',data:true},
  {k:'gap',     f:'vc', name:'利润率低于行业中位数的幅度',src:'派生',data:true},
  {k:'frag',    f:'vc', name:'行业碎片化（补强并购空间）',src:'行业研究'},
  {k:'stab',    f:'lev',name:'收入稳定性',src:'派生',data:true},
  {k:'levroom', f:'lev',name:'现有杠杆空间（杠杆越低越高）',src:'信贷数据'},
];
const KEYS=SUBS.map(s=>s.k);
const applies=(s,c)=>s.ap==='debt'?c.hasDebt:Array.isArray(s.ap)?s.ap.includes(c.own):true;

// ---------- 数学工具 ----------
const sig=x=>1/(1+Math.exp(-x));
const mean=a=>a.length?a.reduce((s,x)=>s+x,0)/a.length:null;
const sd=a=>{if(a.length<2)return 0;const m=mean(a);return Math.sqrt(a.reduce((s,x)=>s+(x-m)**2,0)/(a.length-1));};
const median=a=>{const b=a.slice().sort((x,y)=>x-y),n=b.length;return n?(n%2?b[(n-1)/2]:(b[n/2-1]+b[n/2])/2):null;};
function olsSlope(ys){const n=ys.length,mx=(n-1)/2;let num=0,den=0;for(let i=0;i<n;i++){num+=(i-mx)*ys[i];den+=(i-mx)**2;}return num/den;}
function rankAvg(vals){const idx=vals.map((_,i)=>i).sort((a,b)=>vals[a]-vals[b]),out=new Array(vals.length);let i=0;while(i<idx.length){let j=i;while(j+1<idx.length&&vals[idx[j+1]]===vals[idx[i]])j++;const r=(i+j)/2;for(let q=i;q<=j;q++)out[idx[q]]=r;i=j+1;}return out;}
function pctRanks(vals){const keep=[];vals.forEach((v,i)=>{if(v!=null&&isFinite(v))keep.push(i);});const out=new Array(vals.length).fill(null);if(!keep.length)return out;const r=rankAvg(keep.map(i=>vals[i])),n=keep.length;keep.forEach((i,j)=>{out[i]=n===1?50:(r[j]+0.5)/n*100;});return out;}
function auc(scores,ys){const P=ys.filter(y=>y).length,N=ys.length-P;if(!P||!N)return null;const r=rankAvg(scores);let s=0;ys.forEach((y,i)=>{if(y)s+=r[i]+1;});return (s-P*(P+1)/2)/(P*N);}
function pearson(a,b){const ma=mean(a),mb=mean(b);let n=0,da=0,db=0;for(let i=0;i<a.length;i++){n+=(a[i]-ma)*(b[i]-mb);da+=(a[i]-ma)**2;db+=(b[i]-mb)**2;}return da&&db?n/Math.sqrt(da*db):null;}
const spearman=(a,b)=>pearson(rankAvg(a),rankAvg(b));
function wilson(k,n,z=1.96){if(!n)return [0,0];const p=k/n,d=1+z*z/n,c=p+z*z/(2*n),m=z*Math.sqrt(p*(1-p)/n+z*z/(4*n*n));return [(c-m)/d,(c+m)/d];}
function solve(A,b){const n=b.length,M=A.map((r,i)=>[...r,b[i]]);for(let c=0;c<n;c++){let p=c;for(let r=c+1;r<n;r++)if(Math.abs(M[r][c])>Math.abs(M[p][c]))p=r;[M[c],M[p]]=[M[p],M[c]];const v=M[c][c]||1e-12;for(let r=c+1;r<n;r++){const f=M[r][c]/v;for(let k=c;k<=n;k++)M[r][k]-=f*M[c][k];}}const x=new Array(n).fill(0);for(let r=n-1;r>=0;r--){let s=M[r][n];for(let k=r+1;k<n;k++)s-=M[r][k]*x[k];x[r]=s/(M[r][r]||1e-12);}return x;}
function logit1d(xs,ys,l2){let a=0,b=0;for(let it=0;it<30;it++){let ga=0,gb=-l2*b,haa=1e-6,hab=0,hbb=l2;for(let i=0;i<xs.length;i++){const p=sig(a+b*xs[i]),r=ys[i]-p,w=p*(1-p);ga+=r;gb+=r*xs[i];haa+=w;hab+=w*xs[i];hbb+=w*xs[i]*xs[i];}const det=haa*hbb-hab*hab;if(!det)break;const da=(hbb*ga-hab*gb)/det,db=(haa*gb-hab*ga)/det;a+=da;b+=db;if(Math.abs(da)+Math.abs(db)<1e-9)break;}return [a,b];}
function logitND(X,y,l2){const d=X[0].length;let beta=new Array(d).fill(0),Hm;const build=()=>{const g=new Array(d).fill(0);Hm=Array.from({length:d},()=>new Array(d).fill(0));for(let i=0;i<X.length;i++){const x=X[i];let z=0;for(let j=0;j<d;j++)z+=beta[j]*x[j];const p=sig(z),r=y[i]-p,w=p*(1-p);for(let j=0;j<d;j++){g[j]+=r*x[j];for(let k=j;k<d;k++)Hm[j][k]+=w*x[j]*x[k];}}for(let j=0;j<d;j++){for(let k=0;k<j;k++)Hm[j][k]=Hm[k][j];if(j>0){Hm[j][j]+=l2;g[j]-=l2*beta[j];}}return g;};for(let it=0;it<30;it++){const g=build(),step=solve(Hm,g);let mx=0;for(let j=0;j<d;j++){beta[j]+=step[j];mx=Math.max(mx,Math.abs(step[j]));}if(mx<1e-8)break;}build();const se=[];for(let j=0;j<d;j++){const e=new Array(d).fill(0);e[j]=1;se.push(Math.sqrt(Math.max(0,solve(Hm,e)[j])));}return {beta,se};}
const wkey=w=>FK.map(k=>(w[k]||0).toFixed(4)).join(',');
function normW(w){const o={};let s=0;FK.forEach(k=>{o[k]=Math.max(0,w[k]||0);s+=o[k];});FK.forEach(k=>o[k]=s?o[k]/s:EXPERT_W[k]);return o;}

// ---------- 机构级 LBO（年度） ----------
// 资金来源：优先级定期贷款（1% 强制摊还 + 现金扫荡）+ 次级债（到期一次还本）+ 股权
// 资金用途：企业价值 + 交易费用（EV 的 2.5%）+ 融资费用（债务的 2%）
// FCF = EBITDA − 利息 − 税（(EBIT − 利息) × 25%）− 资本开支 − 营运资本增加
// 退出：EV = 退出 EBITDA × 退出倍数；管理层期权池分享股权增值的 10%
// 价值桥精确对账：股权增值 = EBITDA 增长 × 入场倍数 + 倍数变化 × 退出 EBITDA + 去杠杆 − 费用 − 管理层期权
function lbo(p){
  const E0=p.revenue*p.margin,EV0=E0*p.entry,S0=E0*p.levS,J0=E0*p.levJ,D0=S0+J0;
  const fees=EV0*p.feeTx+D0*p.feeFin,Eq0=EV0+fees-D0;
  let S=S0,J=J0,cash=0,rev=p.revenue,prevRev=p.revenue;const rows=[];
  for(let y=1;y<=p.years;y++){
    rev=rev*(1+p.cagr);const m=p.margin+p.dMargin*Math.min(1,y/Math.min(3,p.years)),E=rev*m;
    const da=rev*p.da,interest=S*p.rS+J*p.rJ,tax=Math.max(0,E-da-interest)*p.tax,capex=rev*p.capex,dnwc=(rev-prevRev)*p.nwc;
    const fcf=E-interest-tax-capex-dnwc;
    let pay=Math.min(S,S0*p.amort);S-=pay;let left=fcf-pay;
    if(left>0){const sw=Math.min(S,left);S-=sw;left-=sw;}
    cash+=left;prevRev=rev;
    rows.push({y,rev,margin:m,E,interest,tax,capex,dnwc,fcf,S,J,cash,lev:(S+J-Math.max(0,cash))/E,cov:interest>0?E/interest:null});
  }
  const last=rows[rows.length-1],E1=last.E,EV1=E1*p.exit,netDebt=S+J-cash,gross=EV1-netDebt;
  const mgmt=Math.max(0,gross-Eq0)*p.pool,Eq1=gross-mgmt;
  const moic=Eq0>0?Eq1/Eq0:null,irr=moic!=null&&moic>0?Math.pow(moic,1/p.years)-1:-1;
  return {E0,EV0,S0,J0,D0,fees,Eq0,E1,EV1,netDebt,mgmt,Eq1,moic,irr,rows,
    entryLev:D0/E0,cov1:rows[0].cov,minCash:Math.min(...rows.map(r=>r.cash)),
    bridge:{growth:(E1-E0)*p.entry,multiple:(p.exit-p.entry)*E1,delever:D0-netDebt,fees:-fees,mgmt:-mgmt},
    inFund:Eq0>=FUND.checkMin&&Eq0<=FUND.checkMax};
}
function scenarios(p){
  return {base:lbo(p),
    down:lbo({...p,cagr:p.cagr-0.04,dMargin:-0.01,exit:p.exit-1.5}),
    up:lbo({...p,cagr:p.cagr+0.03,dMargin:Math.max(p.dMargin,p.gapFull||0),exit:p.exit+1})};
}
// 最高可接受入场倍数：基准情景 IRR 恰好等于门槛时的入场倍数（退出倍数不变）
function maxEntry(p,hurdle=FUND.hurdle){
  let lo=p.levS+p.levJ+1,hi=30;if(lbo({...p,entry:lo}).irr<hurdle)return null; // 下界高于杠杆倍数，保证股权为正
  for(let i=0;i<40;i++){const mid=(lo+hi)/2;if(lbo({...p,entry:mid}).irr>=hurdle)lo=mid;else hi=mid;}
  return lo;
}

// ---------- 股权投资回报情景（少数股权 · 不加杠杆 · 不控股） ----------
// 用途：AI 公司估值倍数高（13–28×）、利润率低，杠杆收购测算不是合适的框架；这里按少数股权投资给出回报情景，
//       与 LBO 并排展示。它不进入推荐门槛，不改变任何推荐分类（Act now 等四道门槛仍只看 LBO）。
// 只对合成公司计算；真实公司页、GitHub 开发活跃度页不调用。
// 时点一致：经营与价格输入全部来自 lboDefaults(r)（只用游标及之前的数据），现有杠杆是公司静态属性；泄漏测试覆盖。
//
// ===== 默认假设：全部是演示假设，不是任何真实公司的融资条款 =====
//  · 持股比例：入场买入 20% 股权（少数股权，不控股），按入场股权价值计价；投资金额 = 20% × 入场股权价值 × (1 + 交易费用)
//  · 入场估值：与 LBO 相同的入场倍数（合理入场倍数，按拍卖价）× 当期 EBITDA − 公司现有债务
//  · 交易费用：投资金额的 1%（法律、尽调）；不新增任何债务，公司现有债务维持不变，利率 8.5%
//  · 经营：沿用 LBO 的收入增速；不控股 → 没有利润率改善计划（基准情景利润率维持入场水平）
//  · 持有期：5 年（与 LBO 一致，便于对比）；持有期内不分红，经营现金流留在公司，退出时计入股权价值
//  · 稀释：期权池扩充与后续融资，按"不带来新增资金"保守处理 —— 基准累计 10%、下行 20%、上行 5%
//  · 退出估值：退出倍数 = 入场倍数 × 系数 —— 基准 1.0（估值倍数不变）、下行 0.8（回落 20%）、上行 1.1（上升 10%）
//  · 退出方式：基准 —— 随大股东整体出售（随售权），与其他股东同价；
//             下行 —— 上市后分批减持或老股转让，少数股权与流动性折价 15%；
//             上行 —— 公司被战略买方整体收购，与其他股东同价
//  · 增速与利润率的情景偏移与 LBO 下行 / 上行一致：下行增速 −4pt、利润率 −1pt；上行增速 +3pt（不控股，没有额外利润率改善）
const EQ_DEMO={
  stake:0.20, feeTx:0.01, years:5, rDebt:0.085,
  scen:{
    base:{label:'基准',multX:1.00,dilution:0.10,discount:0.00,dCagr:0,    dMargin:0,    exitRoute:'随大股东整体出售（随售权），与其他股东同价'},
    down:{label:'下行',multX:0.80,dilution:0.20,discount:0.15,dCagr:-0.04,dMargin:-0.01,exitRoute:'上市后分批减持或老股转让，折价 15%'},
    up:  {label:'上行',multX:1.10,dilution:0.05,discount:0.00,dCagr:0.03, dMargin:0,    exitRoute:'被战略买方整体收购，与其他股东同价'},
  },
};
function equityCase(p,s){
  const E0=p.revenue*p.margin,EV0=E0*p.entry,D=p.debt,EqV0=EV0-D;
  if(!(EqV0>0))return {ok:false,E0,EV0,D,EqV0};
  const inv=p.stake*EqV0*(1+p.feeTx),cagr=p.cagr+s.dCagr,exitMult=p.entry*s.multX;
  let rev=p.revenue,prevRev=p.revenue,cash=0;const rows=[];
  for(let y=1;y<=p.years;y++){
    rev=rev*(1+cagr);const m=p.margin+s.dMargin*Math.min(1,y/Math.min(3,p.years)),E=rev*m;
    const da=rev*p.da,interest=D*p.rDebt,tax=Math.max(0,E-da-interest)*p.tax,capex=rev*p.capex,dnwc=(rev-prevRev)*p.nwc;
    const fcf=E-interest-tax-capex-dnwc;cash+=fcf;prevRev=rev;
    rows.push({y,rev,margin:m,E,interest,tax,capex,dnwc,fcf,cash});
  }
  const E1=rows[rows.length-1].E,EV1=E1*exitMult,EqV1=Math.max(0,EV1-D+cash);
  const stake1=p.stake*(1-s.dilution),proceeds=EqV1*stake1*(1-s.discount);
  const moic=proceeds/inv,irr=moic>0?Math.pow(moic,1/p.years)-1:-1;
  return {ok:true,E0,EV0,D,EqV0,inv,cagr,margin1:rows[rows.length-1].margin,exitMult,E1,EV1,cash,EqV1,stake1,proceeds,moic,irr,rows,
    valueX:EqV1/EqV0,inFund:inv>=FUND.checkMin&&inv<=FUND.checkMax,...s};
}
function equityScenarios(p){const o={};for(const k in EQ_DEMO.scen)o[k]=equityCase(p,EQ_DEMO.scen[k]);return o;}

// ============================================================================
function createEngine(data,graph){
  const companies=data.companies,market=data.market;
  const NOW=market.mult[Object.keys(market.mult)[0]].length-1;
  const byId=new Map(companies.map(c=>[c.id,c]));
  const lastEv=(c,type,t,win)=>{let e=null;for(const x of c.events)if(x.type===type&&x.month<=t&&(win==null||t-x.month<win))e=x;return e;};
  const evAt=(c,type,t)=>c.events.find(x=>x.type===type&&x.month<=t)||null;
  // 公司被市场"看到"进入交易的月份：聘请投行的消息，或（独家交易）交割公告
  const entryMonth=c=>{let o=null;for(const e of c.events)if((e.type==='banker'||e.type==='deal')&&(o==null||e.month<o))o=e.month;return o;};
  const label=(c,t)=>{const o=entryMonth(c);return o!=null&&o>t&&o<=t+H;};
  const nextMaturity=(c,t)=>{let mt=c.maturity;while(mt<t)mt+=60;return mt;};

  // ---------- 时点快照 ----------
  const snapCache=new Map();
  function snapshot(t){
    if(snapCache.has(t))return snapCache.get(t);
    const cos=companies;
    const state=c=>{const d=evAt(c,'deal',t);if(d)return 'done';if(evAt(c,'banker',t))return 'auction';return 'live';};
    // 行业层面（全部公司，时点一致）
    const secSize={},secDeals={},secMargins={};
    cos.forEach(c=>{secSize[c.sector]=(secSize[c.sector]||0)+1;const d=c.events.find(e=>e.type==='deal'&&e.month<=t&&t-e.month<12);if(d)secDeals[c.sector]=(secDeals[c.sector]||0)+1;if(c.series.margin)(secMargins[c.sector]=secMargins[c.sector]||[]).push(c.series.margin[t]);});
    const secMed={};for(const s in secMargins)secMed[s]=median(secMargins[s]);
    const raw=cos.map(c=>{
      const S=c.series,r={};
      const lnSlope=a=>a?olsSlope(a.slice(t-W+1,t+1).map(v=>Math.log(Math.max(1e-6,v)))):null;
      r.own_age=c.own==='founder'?c.ownerAge0+t/12+(c.hasSuccessor?0:6):null;
      r.own_hold=c.own==='sponsor'?t-c.acquired:null;
      if(c.own==='public'){const e=lastEv(c,'activist',t,18);r.own_act=e?18-(t-e.month):0;}else r.own_act=null;
      if(c.own==='division'){const e=lastEv(c,'review',t,12);r.own_rev=e?12-(t-e.month):0;}else r.own_rev=null;
      {const e=lastEv(c,'cfo',t,18);r.cfo=e?18-(t-e.month):0;}
      if(c.own==='founder'||c.own==='division'){const e=lastEv(c,'auditor',t,24);r.auditor=e?24-(t-e.month):0;}else r.auditor=null;
      r.fin_hire=S.fin?S.fin.slice(t-5,t+1).reduce((a,b)=>a+b,0)-S.fin.slice(t-11,t-5).reduce((a,b)=>a+b,0):null;
      r.debt=c.hasDebt?-Math.min(36,nextMaturity(c,t)-t):null;
      r.sec_deals=(secDeals[c.sector]||0)/secSize[c.sector];
      r.sec_mult=Math.log(market.mult[c.sector][t]/market.mult[c.sector][t-12]);
      r.rev_g=lnSlope(S.rev);
      r.margin=S.margin?S.margin[t]:null;
      r.hc_g=lnSlope(S.hc);
      r.gap=S.margin&&secMed[c.sector]!=null?secMed[c.sector]-S.margin[t]:null;
      r.frag=market.meta[c.sector].frag;
      {const a=S.rev.slice(t-W,t+1).map(v=>Math.log(v)),d=[];for(let i=1;i<a.length;i++)d.push(a[i]-a[i-1]);r.stab=-sd(d);}
      r.levroom=-c.leverage;
      return r;
    });
    const P={};KEYS.forEach(k=>P[k]=pctRanks(raw.map(r=>r[k])));
    const rows=cos.map((c,i)=>{
      const sub={},pct={};KEYS.forEach(k=>{sub[k]=raw[i][k];pct[k]=P[k][i];});
      const fac={};
      FK.forEach(F=>{const ap=SUBS.filter(s=>s.f===F&&applies(s,c)),ps=ap.map(s=>pct[s.k]).filter(v=>v!=null);fac[F]=ps.length?50+(mean(ps)-50)*Math.sqrt(ps.length/ap.length):50;});
      const dataAp=SUBS.filter(s=>s.data&&applies(s,c));
      const coverage=dataAp.filter(s=>pct[s.k]!=null).length/dataAp.length;
      const hist=market.mult[c.sector].slice(0,t+1),cur=hist[t];
      const rich=hist.filter(v=>v<cur).length/Math.max(1,hist.length-1)*100; // 行业倍数在自身历史中的分位（越高越贵）
      const priceScore=100-rich;
      const attr=FK.reduce((s,k)=>s+(ATTR_W[k]||0)*fac[k],0)+PRICE_W*priceScore;
      const st=state(c),deal=evAt(c,'deal',t),banker=evAt(c,'banker',t);
      const rev=c.series.rev[t],mEst=c.series.margin?c.series.margin[t]:(secMed[c.sector]??market.meta[c.sector].margin);
      return {id:c.id,co:c,t,sub,pct,fac,coverage,attr,rich,priceScore,state:st,deal,banker,
        doneAgo:deal?t-deal.month:null,auctionAgo:banker?t-banker.month:null,
        revenue:rev,margin:mEst,marginEst:!c.series.margin,ebitda:rev*mEst,
        sectorMult:market.mult[c.sector][t],sectorMedMargin:secMed[c.sector],
        age:c.own==='founder'?Math.floor(c.ownerAge0+t/12):null,hold:c.own==='sponsor'?t-c.acquired:null,
        sponsorPeers:cos.filter(d=>d.sector===c.sector&&d.own==='sponsor'&&d.id!==c.id&&!evAt(d,'deal',t)).length};
    });
    const snap={t,rows,byId:new Map(rows.map(r=>[r.id,r]))};
    snapCache.set(t,snap);return snap;
  }
  const score=(r,w)=>FK.reduce((s,k)=>s+w[k]*r.fac[k],0);

  // ---------- 校准与学习（只用 t-H 之前已揭晓的标签） ----------
  const calCache=new Map();
  function calibrate(t,w){
    const key=t+'|'+wkey(w);if(calCache.has(key))return calCache.get(key);
    const xs=[],ys=[];
    for(let u=T_MIN;u<=t-H;u++)for(const r of snapshot(u).rows){if(r.state!=='live')continue;xs.push((score(r,w)-50)/10);ys.push(label(r.co,u)?1:0);}
    const n=xs.length,pos=ys.reduce((a,b)=>a+b,0);
    const res={n,pos,base:n?pos/n:null,ok:n>=300&&pos>=20,a:0,b:0,through:t-H};
    if(res.ok)[res.a,res.b]=logit1d(xs,ys,20);
    calCache.set(key,res);return res;
  }
  const lrnCache=new Map();
  function learned(t){
    if(lrnCache.has(t))return lrnCache.get(t);
    const X=[],y=[];
    for(let u=T_MIN;u<=t-H;u++)for(const r of snapshot(u).rows){if(r.state!=='live')continue;X.push([1,...FK.map(k=>(r.fac[k]-50)/10)]);y.push(label(r.co,u)?1:0);}
    const pos=y.reduce((a,b)=>a+b,0);let res={ok:false,n:X.length,pos,through:t-H};
    if(X.length>=400&&pos>=25){
      const {beta,se}=logitND(X,y,2),raw={};FK.forEach((k,i)=>raw[k]=beta[i+1]);
      const s=FK.reduce((a,k)=>a+Math.max(0,raw[k]),0);
      res={ok:s>0,n:X.length,pos,through:t-H,beta:raw,se:Object.fromEntries(FK.map((k,i)=>[k,se[i+1]])),w:s>0?normW(raw):null};
    }
    lrnCache.set(t,res);return res;
  }
  function adaptiveW(t){const L=learned(t);return L.ok?L.w:EXPERT_W;}

  // ---------- 排名 + 概率 + 建议 ----------
  const rankCache=new Map();
  function ranked(t,w){
    const key=t+'|'+wkey(w);if(rankCache.has(key))return rankCache.get(key);
    const S=snapshot(t),cal=calibrate(t,w);
    const items=S.rows.map(r=>({r,score:score(r,w)}));
    const live=items.filter(x=>x.r.state==='live').sort((a,b)=>b.score-a.score);
    live.forEach((x,i)=>{x.rank=i+1;x.topFrac=(i+1)/live.length;});
    for(const x of items){
      x.contrib={};FK.forEach(k=>x.contrib[k]=w[k]*(x.r.fac[k]-50));
      const a=x.r.attr;
      if(x.r.state==='done'){x.p=null;x.lift=null;x.rec='Done';x.topFrac=null;}
      else if(x.r.state==='auction'){x.p=null;x.lift=null;x.rec='Auction';x.topFrac=null;x.lbo=lbo(lboDefaults(x.r));}
      else{
        if(cal.ok){x.p=sig(cal.a+cal.b*(x.score-50)/10);x.lift=x.p/cal.base;}else{x.p=null;x.lift=null;}
        const tGood=cal.ok?x.lift>=ACT_LIFT:x.topFrac<=TOP,tMid=cal.ok?x.lift>=WATCH_LIFT:x.topFrac<=0.35;
        const L=lbo(lboDefaults(x.r));x.lbo=L;
        // 独家机会 = 上市场概率 × 同类公司历史独家比例 × 是否有引荐路径
        const pr=pricing(x.r),path=introPath(x.r.co);
        x.propChance=pr.propChance;x.path=path;
        x.propOpp=(x.p!=null?x.p:Math.max(0,1-x.topFrac)*0.3)*pr.propChance*(path?(path.total>=0.2?1:0.7):0.4);
        const d0=lboDefaults(x.r),LP=lbo({...d0,entry:d0.propEntry});x.lboProp=LP;
        const propViable=pr.propChance>=PROP_MIN&&!!path; // 有现实的独家可能：同类独家比例够高，且我们有引荐路径
        const g={attr:a>=ATTR_MIN,ret:L.irr>=FUND.hurdle,size:L.inFund,propRet:LP.irr>=FUND.hurdle&&LP.inFund,propViable};
        x.gates={timing:tGood?'good':tMid?'mid':'weak',...g};
        if(tGood){
          if(!g.size)x.rec='Size';
          else if(!g.attr)x.rec='Price';
          else if(g.ret)x.rec='Act now';
          else if(g.propRet&&propViable)x.rec='Prop';   // 拍卖价不划算，但独家价能过门槛：核心观点所在
          else x.rec='Price';
        }
        else if(tMid)x.rec=g.attr&&g.size&&(g.ret||(g.propRet&&propViable))?'Watch':'Pass';
        else x.rec=g.attr&&g.ret&&g.size&&a>=NURTURE_ATTR?'Nurture':'Pass';
        x.access=propViable?'proprietary':'auction';
      }
      x.reason=reason(x);
    }
    const res={t,w,cal,items,live,byId:new Map(items.map(x=>[x.r.id,x]))};
    rankCache.set(key,res);return res;
  }
  function reason(x){
    const r=x.r,pc=v=>Math.round(v*100)+'%';
    if(x.rec==='Done')return `${r.doneAgo} 个月前已完成交易（${r.deal.process==='auction'?'拍卖':'独家'}，买方 ${r.deal.buyer}${r.deal.mult?`，${r.deal.mult}× EBITDA`:''}）`;
    if(x.rec==='Auction')return `${r.auctionAgo} 个月前已聘请 ${r.banker.bank} 启动出售 —— 已进入拍卖，不再是独家机会`;
    const liftTxt=x.lift!=null?`进入交易流程的概率为基准的 ${x.lift.toFixed(1)} 倍`:`排名前 ${Math.round(x.topFrac*100)}%`;
    const irrTxt=`基准 IRR ${x.lbo.irr>-1?pc(x.lbo.irr):'为负'}`;
    switch(x.rec){
      case 'Act now':return `${liftTxt}，吸引力 ${Math.round(r.attr)}，${irrTxt}，股权 $${Math.round(x.lbo.Eq0)}M 在基金区间内`;
      case 'Prop':return `${liftTxt}，吸引力 ${Math.round(r.attr)}；按拍卖价 ${irrTxt}，但若独家成交（${''}约 ${lboDefaults(r).propEntry.toFixed(2)}×）IRR ${pc(x.lboProp.irr)} 过门槛 —— 关键是坐上独家谈判桌`;
      case 'Size':return `可能要卖，但股权需求约 $${Math.round(x.lbo.Eq0)}M，${x.lbo.Eq0>FUND.checkMax?'超过':'低于'}基金单笔区间 —— 考虑联合投资或转介`;
      case 'Price':return `可能要卖，但${!x.gates.ret?`${irrTxt}，低于 ${pc(FUND.hurdle)} 门槛 —— 价格或回报不合适`:`吸引力只有 ${Math.round(r.attr)} —— 未必值得买`}`;
      case 'Watch':return `${liftTxt}，时机还不够强；吸引力和回报都过门槛，持续跟踪`;
      case 'Nurture':return `值得买（吸引力 ${Math.round(r.attr)}，${irrTxt}），但近期不太会卖 —— 现在开始建立关系`;
      default:return `${liftTxt}；吸引力 ${Math.round(r.attr)}；${irrTxt}`;
    }
  }

  // ---------- 证据链 / 风险 / 类比（全部时点一致） ----------
  function explain(x){
    const r=x.r,c=r.co,t=r.t,S=c.series,ev=[],risks=[];
    const recent=(type,win)=>c.events.filter(e=>e.type===type&&e.month<=t&&t-e.month<win);
    recent('cfo',18).forEach(e=>ev.push({icon:'👔',label:`新任 CFO：${e.name}（来自${e.from}）`,src:'人物数据',ago:t-e.month,conf:.9,lead:true}));
    recent('auditor',24).forEach(e=>ev.push({icon:'🧾',label:'审计机构由区域所升级为四大',src:'审计 / 尽调数据',ago:t-e.month,conf:.8,lead:true}));
    if(S.fin&&(r.pct.fin_hire??0)>=80){const a=S.fin.slice(t-5,t+1).reduce((p,q)=>p+q,0),b=S.fin.slice(t-11,t-5).reduce((p,q)=>p+q,0);ev.push({icon:'📋',label:`财务岗位招聘：近 6 个月 ${a} 个 vs 之前 6 个月 ${b} 个（Controller / FP&A / 并购整合）`,src:'招聘数据',ago:0,conf:.75,lead:true});}
    recent('activist',18).forEach(e=>ev.push({icon:'📣',label:`${e.fund} 提交 13D，持股 ${e.stake}%，要求评估战略选项`,src:'SEC EDGAR',ago:t-e.month,conf:.95,lead:true}));
    recent('review',12).forEach(e=>ev.push({icon:'🏛️',label:`母公司 ${c.parent} 宣布对该业务进行战略评估`,src:'公告 / 新闻',ago:t-e.month,conf:.9,lead:true}));
    if(r.age!=null&&r.age>=63)ev.push({icon:'⏳',label:`实控人 ${c.people.ceo.name} ${r.age} 岁，${c.hasSuccessor?'已有家族接班人':'没有已知的家族接班人'}`,src:'人物数据',ago:0,conf:.8,lead:!c.hasSuccessor});
    if(r.hold!=null&&r.hold>=42)ev.push({icon:'⌛',label:`${c.sponsor} 已持有 ${(r.hold/12).toFixed(1)} 年（典型退出期 4–6 年）`,src:'PitchBook',ago:0,conf:.95,lead:true});
    if(c.hasDebt){const mt=nextMaturity(c,t)-t;if(mt<=18)ev.push({icon:'🏦',label:`${mt===0?'本月':mt+' 个月后'}有债务到期，杠杆 ${c.leverage}×`,src:'信贷数据',ago:0,conf:.85,lead:true});}
    recent('downgrade',12).forEach(e=>ev.push({icon:'📉',label:'信用评级下调',src:'评级机构',ago:t-e.month,conf:.9}));
    const ad=recent('addon',12);if(ad.length)ev.push({icon:'🧩',label:`近 12 个月完成 ${ad.length} 笔补强并购`,src:'PitchBook',ago:t-ad[ad.length-1].month,conf:.9});
    if((r.pct.rev_g??0)>=80)ev.push({icon:'📈',label:`估计收入 12 个月增速约 ${Math.round((Math.exp(r.sub.rev_g*12)-1)*100)}%`,src:'Grata / SourceScrub',ago:0,conf:.6});
    if(r.banker)ev.push({icon:'🔔',label:`据报道已聘请 ${r.banker.bank} 启动出售流程`,src:'新闻',ago:t-r.banker.month,conf:.85});
    if(r.deal)ev.push({icon:'✅',label:`交易完成：${r.deal.buyer} 收购（${r.deal.process==='auction'?'拍卖':'独家'}）`,src:'PitchBook',ago:t-r.deal.month,conf:.95});
    ev.sort((a,b)=>(b.lead?1:0)-(a.lead?1:0)||a.ago-b.ago);

    if(S.margin){const d=S.margin[t]-S.margin[t-12];if(d<-0.02)risks.push(`EBITDA 利润率 12 个月下降 ${(Math.abs(d)*100).toFixed(1)} 个百分点`);}
    if(r.sub.hc_g!=null&&r.sub.hc_g<-0.005)risks.push(`员工数在减少（月均 ${(r.sub.hc_g*100).toFixed(1)}%）`);
    if(c.leverage>=5.5)risks.push(`现有杠杆 ${c.leverage}×，再加杠杆空间有限`);
    if(r.coverage<0.7)risks.push(`数据覆盖 ${Math.round(r.coverage*100)}%（${!S.margin?'无利润率披露':''}${!S.margin&&!S.fin?'、':''}${!S.fin?'无招聘数据':''}），估计不确定性更高`);
    if(c.events.some(e=>e.type==='litigation'&&e.month<=t&&t-e.month<18))risks.push('近 18 个月有未决诉讼');
    if(c.own==='founder'&&c.hasSuccessor)risks.push('已有家族接班人，出售意愿可能较低');
    if(r.sponsorPeers>=8)risks.push(`同行业已有 ${r.sponsorPeers} 家 PE 持有企业，买方竞争激烈`);
    if(r.marginEst)risks.push('利润率为行业中位数估计值，需尽调核实');
    return {ev,risks};
  }
  function analog(x){
    const r=x.r,t=r.t;let best=null;
    for(const d of companies){
      if(d.id===r.id)continue;const o=entryMonth(d);if(o==null||o>t)continue;
      const u=o-6;if(u<W)continue;const dr=snapshot(u).byId.get(d.id);if(!dr||dr.state!=='live')continue;
      const dist=Math.sqrt(FK.reduce((s,k)=>s+(dr.fac[k]-r.fac[k])**2,0));
      if(!best||dist<best.dist)best={co:d,dist,ago:t-o,deal:d.events.find(e=>e.type==='deal'&&e.month<=t)||null};
    }
    if(best)best.sim=Math.max(0,1-best.dist/120);
    return best;
  }

  // ---------- 触发事件流 ----------
  const EVT={cfo:'新任 CFO',auditor:'审计升级',activist:'激进投资者 13D',review:'母公司战略评估',downgrade:'评级下调',addon:'补强并购',banker:'聘请投行',deal:'交易完成',litigation:'诉讼'};
  function eventsAt(t,win=12){
    const out=[];
    companies.forEach(c=>c.events.forEach(e=>{if(e.month<=t&&t-e.month<win)out.push({e,co:c,ago:t-e.month});}));
    return out.sort((a,b)=>a.ago-b.ago);
  }

  // ---------- 关系图谱：最强引荐路径（Dijkstra，边代价 −ln s） ----------
  const adj=new Map(),nodeOf=new Map();
  if(graph){graph.nodes.forEach(n=>{adj.set(n.id,[]);nodeOf.set(n.id,n);});graph.edges.forEach(([a,b,s])=>{adj.get(a).push([b,s]);adj.get(b).push([a,s]);});}
  let dj=null;
  function introPath(c){
    if(!graph)return null;
    if(!dj){const dist=new Map([['you',0]]),prev=new Map(),done=new Set();
      for(;;){let u=null,b=Infinity;for(const [k,v] of dist)if(!done.has(k)&&v<b){b=v;u=k;}if(u==null)break;done.add(u);
        for(const [v,s] of adj.get(u)||[]){const nd=b-Math.log(s);if(nd<(dist.get(v)??Infinity)){dist.set(v,nd);prev.set(v,[u,s]);}}}
      dj={dist,prev};}
    const id='k'+c.id,d=dj.dist.get(id);if(d==null)return null;
    const nodes=[],strengths=[];let cur=id;
    while(cur!=='you'){nodes.unshift(nodeOf.get(cur));const [p,s]=dj.prev.get(cur);strengths.unshift(s);cur=p;}
    nodes.unshift(nodeOf.get('you'));
    const total=Math.exp(-d);
    return {nodes,strengths,total,level:total>=0.4?'强':total>=0.2?'中':'弱',viaBanker:nodes.some(n=>n.type==='banker')};
  }

  // ---------- 价格：用游标之前的历史成交估计"合理入场倍数" ----------
  // ln(成交倍数 / 行业当期倍数) = b0 + b1·增速分位 + b2·利润率分位 + b3·独家  （岭回归，只用 ≤ t 的成交）
  const dmCache=new Map();
  function dealModel(t){
    if(dmCache.has(t))return dmCache.get(t);
    const X=[],y=[],deals=[];
    for(const c of companies)for(const e of c.events){
      if(e.type!=='deal'||e.month>t||e.mult==null||e.month-1<W)continue;
      const r=snapshot(e.month-1).byId.get(c.id);if(!r)continue;
      const zg=r.pct.rev_g!=null?(r.pct.rev_g-50)/25:0,zm=r.pct.margin!=null?(r.pct.margin-50)/25:0,pr=e.process==='proprietary'?1:0;
      X.push([1,zg,zm,pr]);y.push(Math.log(e.mult/market.mult[c.sector][e.month]));
      deals.push({c,e,own:c.own,small:r.ebitda<15,prop:pr,prem:y[y.length-1]});
    }
    let res={ok:false,n:X.length,beta:[0,0,0,-0.08],deals};
    if(X.length>=12){
      const d=4,A=Array.from({length:d},()=>new Array(d).fill(0)),b=new Array(d).fill(0);
      X.forEach((x,i)=>{for(let j=0;j<d;j++){b[j]+=x[j]*y[i];for(let k=0;k<d;k++)A[j][k]+=x[j]*x[k];}});
      for(let j=1;j<d;j++)A[j][j]+=1;
      const beta=solve(A,b),resid=X.map((x,i)=>y[i]-x.reduce((s,v,j)=>s+v*beta[j],0));
      res={ok:true,n:X.length,beta,sigma:sd(resid),deals};
    }
    // 独家成交比例：按股东类型 × 规模，向股东类型先验收缩（m = 4）
    res.propRate=(own,small)=>{
      const g=deals.filter(z=>z.own===own),gs=g.filter(z=>z.small===small),prior=PROP_PRIOR[own];
      const ownRate=(g.reduce((s,z)=>s+z.prop,0)+prior*4)/(g.length+4);
      return (gs.reduce((s,z)=>s+z.prop,0)+ownRate*4)/(gs.length+4);
    };
    const avg=k=>{const a=deals.filter(z=>z.prop===k).map(z=>z.prem);return {n:a.length,mean:mean(a)};};
    res.avgPrem={proprietary:avg(1),auction:avg(0)};
    dmCache.set(t,res);return res;
  }
  function pricing(r){
    const dm=dealModel(r.t),[b0,b1,b2,b3]=dm.beta;
    const zg=r.pct.rev_g!=null?(r.pct.rev_g-50)/25:0,zm=r.pct.margin!=null?(r.pct.margin-50)/25:0;
    const pa=b0+b1*zg+b2*zm,fairA=r.sectorMult*Math.exp(pa),fairP=r.sectorMult*Math.exp(pa+b3);
    const propChance=dm.propRate(r.co.own,r.ebitda<15);
    return {fairA,fairP,propChance,ok:dm.ok,n:dm.n,sigma:dm.sigma,rich:r.rich};
  }
  // ---------- LBO 默认假设（全部来自游标时点可见的数据） ----------
  const round2=(v,q)=>Math.round(v/q)*q;
  function lboDefaults(r){
    const pr=pricing(r),expectProp=pr.propChance>=0.5;
    const entry=round2(pr.fairA,0.25),propEntry=round2(pr.fairP,0.25); // 默认按拍卖价（市场价，偏保守）；独家价单独测算
    const total=Math.max(3,Math.min(5.5,4.0+(r.fac.lev-50)/50)),levS=Math.min(total,4.0);
    const gap=r.sub.gap!=null?r.sub.gap:0;
    return {revenue:r.revenue,margin:r.margin,entry,exit:entry,levS:round2(levS,0.25),levJ:round2(total-levS,0.25),
      cagr:round2(Math.max(-0.03,Math.min(0.15,Math.exp((r.sub.rev_g||0)*12)-1)),0.005),
      dMargin:round2(Math.max(0,Math.min(0.04,gap*0.5)),0.0025),gapFull:Math.max(0,Math.min(0.06,gap)),
      years:5,rS:0.085,rJ:0.115,amort:0.01,feeTx:0.025,feeFin:0.02,tax:0.25,da:0.03,capex:0.03,nwc:0.10,pool:0.10,
      expectProp,propEntry};
  }
  // 股权情景的默认输入：经营与价格直接沿用 lboDefaults（时点一致），只替换资本结构与条款
  function equityDefaults(r){
    const d=lboDefaults(r),c=r.co;
    return {revenue:d.revenue,margin:d.margin,entry:d.entry,cagr:d.cagr,years:EQ_DEMO.years,
      tax:d.tax,da:d.da,capex:d.capex,nwc:d.nwc,
      debt:c.hasDebt?c.leverage*d.revenue*d.margin:0,rDebt:EQ_DEMO.rDebt,stake:EQ_DEMO.stake,feeTx:EQ_DEMO.feeTx};
  }
  // 并排对比：用两个中间情景拆分 LBO 与股权情景的差别
  //   LBO 基准 → 同一 LBO 去掉新增债务（仍控股）            = 新增杠杆的影响
  //   去杠杆 LBO → 股权情景、但假设公司没有现有债务          = 控股与条款（利润率改善、稀释、费用、期权池）的影响
  //   上一步 → 股权情景基准（公司保留现有债务）              = 公司现有债务的影响（无负债的公司为 0）
  function equityCompare(r){
    const d=lboDefaults(r),lb=lbo(d),noDebt=lbo({...d,levS:0,levJ:0}),p=equityDefaults(r),eq=equityScenarios(p);
    const eqUnlev=p.debt>0?equityCase({...p,debt:0},EQ_DEMO.scen.base):eq.base;
    return {lbo:lb,noDebt,eqUnlev,eq,p,lev:d.levS+d.levJ,dMargin:d.dMargin};
  }

  // ---------- 投委会前筛选备忘录（pre-IC memo）：把证据链、价格、价值创造、回报、风险串成结论 ----------
  // 有定价权的领域（演示用假设）：提价抓手按 2% 估算，其余领域按 1%
  const POWER=new Set(['Compute & Hardware','Foundation Models','Coding & Software Engineering','AI Security & Governance','Enterprise Applications']);
  const pc=v=>v==null?'—':(v*100).toFixed(Math.abs(v)<0.1?1:0)+'%',mo=v=>'$'+(Math.abs(v)<10?v.toFixed(1):Math.round(v))+'M';
  function memo(x){
    const r=x.r,c=r.co,{ev,risks}=explain(x),pr=pricing(r),d=lboDefaults(r),sc=scenarios(d),base=sc.base,mx=maxEntry(d);
    const path=x.path!==undefined?x.path:introPath(c);
    // 为什么是现在
    const whyNow=[];
    if(x.p!=null)whyNow.push(`未来 12 个月进入交易流程的概率 ${pc(x.p)}，是同期基准的 ${x.lift.toFixed(1)} 倍`);
    else if(x.topFrac!=null)whyNow.push(`时机排名前 ${Math.round(x.topFrac*100)}%（校准样本不足，按排名）`);
    {const seen=new Set();ev.filter(e=>e.lead&&!seen.has(e.icon)&&seen.add(e.icon)).slice(0,3).forEach(e=>whyNow.push(`${e.label}（${e.ago?e.ago+' 个月前':'本月'}）`));}
    if(r.state==='live')whyNow.push(`同类公司（${({founder:'家族企业',sponsor:'PE 持有',division:'集团分拆',public:'上市公司'})[c.own]}、${r.ebitda<15?'EBITDA < $15M':'EBITDA ≥ $15M'}）历史上约 ${pc(pr.propChance)} 以独家方式成交${path?`；我们有${path.level}引荐路径`:'；目前没有引荐路径'}`);
    if(!whyNow.length)whyNow.push('暂无明确的时机信号');
    // 投资论点
    const th=[];
    if((r.pct.rev_g??0)>=65)th.push(`增长快于同业：估计收入 +${Math.round((Math.exp(r.sub.rev_g*12)-1)*100)}%/年（${Math.round(r.pct.rev_g)} 分位）`);
    if((r.pct.margin??0)>=65)th.push(`盈利能力强：EBITDA 利润率 ${pc(r.margin)}，高于行业中位数`);
    if((r.pct.stab??0)>=65)th.push('收入波动小、现金流可预期，适合承载杠杆');
    if(r.sub.frag>=0.7)th.push('行业高度碎片化：可作为补强并购平台，赚取倍数套利');
    if(r.sub.gap!=null&&r.sub.gap>0.02)th.push(`利润率低于行业中位数 ${(r.sub.gap*100).toFixed(1)} 个百分点：有经营改善空间`);
    if(c.own==='founder'&&!c.hasSuccessor)th.push('家族企业交接：卖方在意传承与员工安置，能提供完整方案的买方更可能拿到独家谈判');
    if(c.own==='division')th.push('集团分拆：母公司处置非核心资产，往往更看重成交确定性和速度');
    if(c.own==='sponsor'&&r.hold>=48)th.push(`${c.sponsor} 已持有 ${(r.hold/12).toFixed(1)} 年，有明确的退出需求`);
    if(c.own==='public'&&c.events.some(e=>e.type==='activist'&&e.month<=r.t))th.push('估值折价叠加激进投资者压力：私有化窗口');
    if(r.rich<=35)th.push(`行业估值处于自身历史 ${Math.round(r.rich)} 分位，买入时点有利`);
    if(!th.length)th.push('暂无突出的投资亮点，需要进一步研究');
    // 价格
    const entry=d.entry,priceVerdict=mx==null?'在任何合理价格下都难以达到回报门槛':entry<=mx?`合理：默认入场 ${entry.toFixed(2)}× 低于最高可接受的 ${mx.toFixed(1)}×`:`偏贵：需要低于 ${mx.toFixed(1)}× 才能达到 ${pc(FUND.hurdle)} 门槛（默认 ${entry.toFixed(2)}×）`;
    const propL=lbo({...d,entry:d.propEntry});
    const price={sectorMult:r.sectorMult,rich:r.rich,fairA:pr.fairA,fairP:pr.fairP,entry,ev:base.EV0,maxEntry:mx,verdict:priceVerdict,model:pr.ok?`基于该时点之前 ${pr.n} 笔成交回归`:'历史成交不足，用行业倍数近似',expectProp:d.expectProp,propEntry:d.propEntry,propIrr:propL.irr,propEq:propL.Eq0};
    const access=r.state!=='live'?null:{propChance:pr.propChance,path,viable:pr.propChance>=PROP_MIN&&!!path,
      text:pr.propChance>=PROP_MIN&&path?`有独家机会：同类公司约 ${pc(pr.propChance)} 独家成交，且有${path.level}引荐路径（经 ${path.nodes[1].label}）。独家价约 ${d.propEntry.toFixed(2)}×，IRR ${pc(propL.irr)}`
        :pr.propChance>=PROP_MIN?`同类公司约 ${pc(pr.propChance)} 独家成交，但我们还没有引荐路径 —— 先找到接触渠道`
        :`预计走拍卖（同类公司仅约 ${pc(pr.propChance)} 独家成交）：需要在投行启动前完成研究和管理层接触`};
    // 价值创造（按退出年 EBITDA 量化）
    const last=base.rows[base.rows.length-1],revN=last.rev,levers=[];
    const pp=POWER.has(c.sector)?0.02:0.01;
    levers.push({name:'提价',dE:revN*pp*0.7,inBase:false,detail:`假设比基准多提价 ${pp*100}%（${POWER.has(c.sector)?'行业有定价权':'行业定价权有限'}），70% 落到利润 —— 需客户访谈验证价格弹性`});
    if(r.sub.gap!=null&&r.sub.gap>0)levers.push({name:'降本 / 经营改善',dE:revN*d.dMargin,inBase:true,detail:`缩小与行业中位数利润率差距的一半（+${(d.dMargin*100).toFixed(1)} pt），已计入基准情景`});
    if(r.sub.frag>=0.6){const addE=Math.max(1.5,base.E0*0.15),gain=3*addE*(d.exit-6.5);levers.push({name:'补强并购',dE:3*addE,inBase:false,detail:`收购 3 家、每家 EBITDA 约 ${mo(addE)}，按 6.5× 买入、按平台 ${d.exit.toFixed(1)}× 退出 → 倍数套利约 ${mo(gain)}（未计入基准）`});}
    if(c.own==='founder')levers.push({name:'职业化管理',dE:null,inBase:false,detail:'引入职业 CFO、ERP、定价与采购体系；建立月度经营看板'});
    if(c.own==='division')levers.push({name:'独立运营成本',dE:-base.E0*0.03,inBase:false,detail:'分拆后需自建 IT、财务、人力等职能，过渡服务协议期间约占 EBITDA 3%（负面，需纳入报价）'});
    if(c.own==='public')levers.push({name:'退市成本节省',dE:3,inBase:false,detail:'审计、董事会、合规、IR 等上市成本每年约 $2–4M'});
    if(c.own==='sponsor')levers.push({name:'低垂果实有限',dE:null,inBase:false,detail:'上一任 PE 已完成主要改善，需要找新的增长或整合逻辑'});
    // 风险
    const rk=risks.slice(0,5);
    if(sc.down.irr<0.10)rk.push(`下行情景（增速 −4pt、利润率 −1pt、退出倍数 −1.5×）IRR 仅 ${sc.down.irr>-1?pc(sc.down.irr):'为负'}`);
    if(base.cov1!=null&&base.cov1<2)rk.push(`首年利息覆盖倍数 ${base.cov1.toFixed(1)}×，低于常见契约要求的 2.0×`);
    if(base.minCash<0)rk.push('持有期内现金为负，需要循环贷款支持');
    // 下一步
    const ceo=c.people.ceo.name,nx=[];
    const via=path&&path.nodes.length>2?path.nodes[1].label:null;
    switch(x.rec){
      case 'Act now':
        nx.push(via?`通过 ${via} 引荐，约见 ${ceo}`:`没有现成路径：由运营合伙人或行业活动冷启动接触 ${ceo}`);
        nx.push('运营合伙人做 3–5 个行业专家访谈，验证提价和降本空间');
        nx.push(`准备非约束性报价区间：EV ${mo(base.E0*(entry-1))}–${mo(base.E0*Math.min(mx||entry,entry+1))}`);
        nx.push('申请管理层报表，启动初步 QoE（盈利质量）尽调');break;
      case 'Prop':
        nx.push(via?`尽快通过 ${via} 引荐，约见 ${ceo}，争取在聘请投行之前进入独家谈判`:`先建立接触渠道，争取独家谈判`);
        nx.push(`价格纪律：独家报价不超过 ${mx?mx.toFixed(1):d.propEntry.toFixed(2)}×；一旦对方聘请投行进入拍卖，回报将不达标`);
        nx.push('提出卖方在意的非价格条件：交割确定性、管理层安排、员工保留');break;
      case 'Price':nx.push(mx?`保持季度联系；价格回到 ${mx.toFixed(1)}× 以下，或找到额外价值创造来源再推进`:'回报不达标，除非找到新的价值创造逻辑，否则不投入团队时间');break;
      case 'Prop':return `${liftTxt}，吸引力 ${Math.round(r.attr)}；按拍卖价 ${irrTxt}，但若独家成交（${''}约 ${lboDefaults(r).propEntry.toFixed(2)}×）IRR ${pc(x.lboProp.irr)} 过门槛 —— 关键是坐上独家谈判桌`;
      case 'Size':nx.push(base.Eq0>FUND.checkMax?'评估 LP 联合投资（co-invest）或与合作基金组团':'低于单笔下限：作为现有被投企业的补强并购标的推荐给投后团队');break;
      case 'Nurture':nx.push(via?`通过 ${via} 建立关系，合伙人每季度触达 ${ceo}`:`合伙人每季度触达 ${ceo}，先建立关系`);nx.push('订阅触发事件提醒：新任 CFO、审计升级、债务到期');break;
      case 'Watch':nx.push('持续跟踪先行事件，进入交易流程的概率达到基准 2 倍时升级为 Act now');break;
      case 'Auction':nx.push(mx?`如参与竞标，价格纪律：EV/EBITDA 不超过 ${mx.toFixed(1)}×（基准 IRR ${pc(FUND.hurdle)}）`:'回报不达标，不建议参与竞标');break;
      case 'Done':nx.push('已交易：加入可比交易库，用于校准合理倍数');break;
      default:nx.push('暂不投入团队时间');
    }
    return {rec:x.rec,headline:x.reason,whyNow,thesis:th,price,access,levers,scen:sc,risks:rk,next:nx,path};
  }

  // ---------- 案例回放：提前识别的上市场事件，按月展示排名与触发事件 ----------
  function caseStudies(){
    if(caseCache)return caseCache;
    const bt=backtest(),entry=c=>{let o=null;for(const e of c.events)if((e.type==='banker'||e.type==='deal')&&(o==null||e.month<o))o=e.month;return o;};
    const all=bt.recallEvents.filter(e=>e.caught).map(e=>{
      const c=e.co,o=entry(c),tl=[];
      for(let u=Math.max(T_MIN,o-15);u<=Math.min(NOW,o+1);u++){const x=ranked(u,adaptiveW(u)).byId.get(c.id);tl.push({u,topFrac:x&&x.r.state==='live'?x.topFrac:null,p:x?x.p:null,rec:x?x.rec:null});}
      const first=o-e.lead,held=tl.filter(z=>z.u>=first&&z.u<o&&z.topFrac!=null),avgPct=held.length?mean(held.map(z=>1-z.topFrac)):0;
      const leadEv=c.events.filter(v=>v.month<o&&v.month>=o-18&&['cfo','auditor','activist','review'].includes(v.type)).length;
      const wasAct=held.some(z=>z.rec==='Act now');
      // 展示价值：独家 > 曾被评为 Act now > 有可见的先行事件 > 排名稳定 > 提前期
      const showcase=(e.process==='proprietary'?4:0)+(wasAct?2:0)+(leadEv?1.5:0)+avgPct*2+e.lead/12;
      return {co:c,o,process:e.process,lead:e.lead,first,timeline:tl,avgPct,wasAct,leadEv,showcase,
        events:c.events.filter(v=>v.month>=o-18&&v.month<=o+6&&v.type!=='addon'),deal:c.events.find(v=>v.type==='deal')||null};
    });
    caseCache=all.sort((a,b)=>b.showcase-a.showcase).slice(0,8);
    return caseCache;
  }
  let caseCache=null;

  // ---------- 回测 ----------
  let btCache=null;
  function backtest(){
    if(btCache)return btCache;
    const now=()=>(typeof performance!=='undefined'?performance:Date).now(),t0=now();
    const C=[];for(let t=T_MIN;t<=NOW-H;t++)C.push(t);
    const only=k=>Object.fromEntries(FK.map(q=>[q,q===k?1:0]));
    const scorers=[
      {key:'adaptive',name:'五因子 · 自适应权重（默认）',w:adaptiveW},
      {key:'expert',name:'五因子 · 专家权重',w:()=>EXPERT_W},
      ...FACTORS.map(F=>({key:F.key,name:'仅'+F.name,w:()=>only(F.key)})),
    ];
    const aucs={};scorers.forEach(s=>aucs[s.key]=[]);
    const prec={adaptive:{k:0,hit:0},expert:{k:0,hit:0}};let totN=0,totP=0;
    const ic={},abl={};FK.forEach(k=>{ic[k]=[];abl[k]=[];});
    const lrnAuc=[],calPts=[],perCursor=[];let brier=0,brierRef=0,brierN=0;
    for(const t of C){
      const rows=snapshot(t).rows.filter(r=>r.state==='live'),y=rows.map(r=>label(r.co,t)?1:0),P=y.reduce((a,b)=>a+b,0);
      totN+=rows.length;totP+=P;const rec={t,n:rows.length,pos:P};
      for(const s of scorers){const w=s.w(t),sc=rows.map(r=>score(r,w)),a=auc(sc,y);if(a!=null){aucs[s.key].push({t,v:a});rec[s.key]=a;}
        if(prec[s.key]){const k=Math.ceil(TOP*rows.length),ord=sc.map((v,i)=>i).sort((i,j)=>sc[j]-sc[i]).slice(0,k);prec[s.key].k+=k;prec[s.key].hit+=ord.filter(i=>y[i]).length;}}
      if(P&&P<rows.length){
        FK.forEach(k=>{const v=spearman(rows.map(r=>r.fac[k]),y);if(v!=null)ic[k].push(v);});
        FK.forEach(k=>{const a=auc(rows.map(r=>score(r,normW({...EXPERT_W,[k]:0}))),y);if(a!=null&&rec.expert!=null)abl[k].push(rec.expert-a);});
        const L=learned(t);if(L.ok){const a=auc(rows.map(r=>score(r,L.w)),y);if(a!=null&&rec.expert!=null)lrnAuc.push({e:rec.expert,l:a});}
      }
      const R=ranked(t,adaptiveW(t));
      if(R.cal.ok)rows.forEach((r,i)=>{const p=R.byId.get(r.id).p;calPts.push({p,y:y[i]});brier+=(p-y[i])**2;brierRef+=(R.cal.base-y[i])**2;brierN++;});
      perCursor.push(rec);
    }
    const summ=arr=>{const v=arr.map(a=>a.v??a);return {mean:mean(v),se:v.length>1?sd(v)/Math.sqrt(v.length):0,n:v.length};};
    const base=totP/totN;
    const precOut={};for(const k in prec){const {k:n,hit}=prec[k];precOut[k]={n,hit,p:n?hit/n:0,ci:wilson(hit,n),lift:n?hit/n/base:0};}
    // 抢先捕获：每次上市场之前 H 个月内，是否进入过前 10%
    const events=[];
    for(const c of companies){
      const o=entryMonth(c);if(o==null||o<=T_MIN||o>NOW)continue;
      let eligible=false,first=null,best=1,last=null;
      for(let u=Math.max(T_MIN,o-H);u<=o-1;u++){const x=ranked(u,adaptiveW(u)).byId.get(c.id);if(!x||x.r.state!=='live')continue;eligible=true;last=x;best=Math.min(best,x.topFrac);if(x.topFrac<=TOP&&first==null)first=u;}
      if(!eligible)continue;
      const dl=c.events.find(e=>e.type==='deal'&&e.month<=NOW),process=dl?dl.process:c.events.some(e=>e.type==='banker')?'auction':'proprietary'; // 以交割记录的实际成交方式为准
      let why='';
      if(first==null){
        if(last.r.coverage<0.7)why='数据覆盖不足';
        else if(last.r.fac.ready<55)why='没有明显的先行事件';
        else if(best<=0.2)why='接近阈值（前 20%）';
        else why='行业热度等因子拖累';
      }
      events.push({co:c,o,process,caught:first!=null,lead:first!=null?o-first:null,best,why});
    }
    const caught=events.filter(e=>e.caught),leads=caught.map(e=>e.lead).sort((a,b)=>a-b);
    const byProc={};['proprietary','auction'].forEach(p=>{const es=events.filter(e=>e.process===p),cs=es.filter(e=>e.caught),ls=cs.map(e=>e.lead).sort((a,b)=>a-b);byProc[p]={n:es.length,caught:cs.length,rate:es.length?cs.length/es.length:0,ci:wilson(cs.length,es.length),medianLead:ls.length?ls[Math.floor(ls.length/2)]:null};});
    calPts.sort((a,b)=>a.p-b.p);const bins=[];
    for(let b=0;b<8;b++){const s=calPts.slice(Math.floor(b*calPts.length/8),Math.floor((b+1)*calPts.length/8));if(!s.length)continue;const k=s.filter(z=>z.y).length;bins.push({p:mean(s.map(z=>z.p)),y:k/s.length,n:s.length,ci:wilson(k,s.length)});}
    const fp=new Map();
    for(const t of C){ranked(t,adaptiveW(t)).live.filter(x=>x.topFrac<=TOP&&entryMonth(x.r.co)==null).forEach(x=>fp.set(x.r.id,(fp.get(x.r.id)||0)+1));}
    const grp=(keyFn,keys)=>{const g={};keys.forEach(k=>g[k]={all:0,pos:0,top:0,hit:0});
      for(const t of C){const R=ranked(t,adaptiveW(t));for(const x of R.live){const G=g[keyFn(x)],y=label(x.r.co,t);G.all++;if(y)G.pos++;if(x.topFrac<=TOP){G.top++;if(y)G.hit++;}}}
      for(const k in g){const G=g[k];G.base=G.all?G.pos/G.all:0;G.prec=G.top?G.hit/G.top:0;G.ci=wilson(G.hit,G.top);G.lift=G.base?G.prec/G.base:0;}return g;};
    btCache={
      cursors:C,H,top:TOP,base,totN,totP,perCursor,prec:precOut,
      models:scorers.map(s=>({key:s.key,name:s.name,...summ(aucs[s.key])})),
      paired:{n:lrnAuc.length,expert:mean(lrnAuc.map(p=>p.e)),learned:mean(lrnAuc.map(p=>p.l)),diffSe:lrnAuc.length>1?sd(lrnAuc.map(p=>p.l-p.e))/Math.sqrt(lrnAuc.length):0},
      recall:{eligible:events.length,caught:caught.length,rate:events.length?caught.length/events.length:0,ci:wilson(caught.length,events.length),medianLead:leads.length?leads[Math.floor(leads.length/2)]:null,leadHist:Array.from({length:H},(_,i)=>leads.filter(l=>l===i+1).length),byProc},
      misses:events.filter(e=>!e.caught).sort((a,b)=>b.o-a.o),recallEvents:events,
      pricing:(()=>{const dm=dealModel(NOW);return {n:dm.n,ok:dm.ok,beta:dm.beta,avgPrem:dm.avgPrem};})(),
      calibration:{bins,brier:brierN?brier/brierN:null,bss:brierN?1-brier/brierRef:null,n:brierN},
      ic:FK.map(k=>{const v=ic[k],m=mean(v)||0,s=sd(v);return {key:k,mean:m,t:s?m/(s/Math.sqrt(v.length)):0,n:v.length};}),
      ablation:FK.map(k=>({key:k,...summ(abl[k])})),
      falsePos:[...fp.entries()].sort((a,b)=>b[1]-a[1]).slice(0,8).map(([id,n])=>({co:byId.get(id),n})),
      owner:grp(x=>x.r.co.own,['founder','sponsor','division','public']),
      coverage:grp(x=>x.r.coverage<0.7?'lo':'hi',['lo','hi']),
      learnedNow:learned(NOW),ms:Math.round(now()-t0),
    };
    return btCache;
  }

  // 基金参数可调（单笔区间、IRR 门槛）：只影响推荐分类，不影响时机模型与回测
  function setFund(f){Object.assign(FUND,f);rankCache.clear();}
  return {setFund,H,W,T_MIN,TOP,NOW,FACTORS,FK,EXPERT_W,ATTR_W,PRICE_W,SUBS,FUND,EVT,ACT_LIFT,WATCH_LIFT,ATTR_MIN,NURTURE_ATTR,PROP_MIN,
    snapshot,score,calibrate,learned,adaptiveW,ranked,explain,analog,eventsAt,introPath,lboDefaults,lbo,scenarios,maxEntry,pricing,dealModel,memo,caseStudies,backtest,normW,wkey,byId,applies,
    EQ_DEMO,equityDefaults,equityCase,equityScenarios,equityCompare};
}

const API={createEngine,lbo,scenarios,maxEntry,EQ_DEMO,equityCase,equityScenarios,FACTORS,FK,EXPERT_W,ATTR_W,SUBS,FUND,H,W,T_MIN,TOP,normW,wilson};
if(typeof window!=='undefined')window.DRModel=API;
if(typeof module!=='undefined')module.exports=API;
})();
