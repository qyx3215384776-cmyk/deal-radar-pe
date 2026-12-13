// ============================================================================
// Deal Radar PE · 合成数据生成器（演示环境的"采集层"）
// ----------------------------------------------------------------------------
// 场景：美元基金，全球 AI 行业（13 个一级领域、9 个地区）中型市场控股并购。
// 生成过程是一个带隐变量的结构化模型，让"先行事件 → 公司上市场"之间存在
// 真实但不完美的统计关系，这样评分才能被诚实地回测：
//
//   q ~ N(0,1)               经营质量（引擎不可见）：影响利润率、增速、被收购概率
//   h_s ~ N(0,0.4)           行业热度（引擎不可见）：影响交易频率与估值倍数走势
//   w ~ N(0,1)               不可观测的出售意愿（引擎不可见；让问题不至于过于容易）
//   月度上市场风险率          logit = -4.9 + 0.35q + h_s + 0.8w + 股东压力 + 债务压力
//     · 创始人控股：实控人年龄越大、没有接班人，越可能出售
//     · PE 持有：持有期越接近 4–6 年，退出压力越大
//     · 集团分拆：母公司业务调整压力
//     · 小市值上市：估值折价 → 私有化
//     · 债务 12 个月内到期 → 出售或再融资压力
//   上市场前的先行事件（各自带概率与提前期，也会随机出现"假信号"）：
//     新任 CFO（提前 6–14 月）、审计升级为四大（9–18 月）、财务岗位招聘激增（5–10 月）、
//     激进投资者 13D（6–15 月）、母公司宣布战略评估（3–9 月）
//   成交方式：PE 卖方、上市公司、规模大的更常走投行拍卖，家族企业和小公司更常独家
//   （聘请投行的消息 85% 会被观测到）；成交倍数里独家平均比拍卖便宜约 10%（写明的假设）
//
// 引擎只能读取带时间戳的观测值；_latent 仅供调试，泄漏测试会删掉它。
// 所有公司、人物、机构均为虚构；邮箱使用 RFC 2606 保留域名 .example。
// ============================================================================
(function(){
'use strict';

function mulberry32(a){return function(){a|=0;a=a+0x6D2B79F5|0;let t=Math.imul(a^a>>>15,1|a);t=t+Math.imul(t^t>>>7,61|t)^t;return((t^t>>>14)>>>0)/4294967296;};}
function makeRng(seed){
  const r=mulberry32(seed),R={rand:r};
  R.randint=(a,b)=>Math.floor(r()*(b-a+1))+a;
  R.pick=arr=>arr[Math.floor(r()*arr.length)];
  R.chance=p=>r()<p;
  R.normal=()=>{let u=0;while(u===0)u=r();const v=r();return Math.sqrt(-2*Math.log(u))*Math.cos(2*Math.PI*v);};
  R.poisson=l=>{const L=Math.exp(-l);let k=0,p=1;do{k++;p*=r();}while(p>L);return k-1;};
  return R;
}
const sigmoid=x=>1/(1+Math.exp(-x));
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));

// ---------- 词表 ----------
const MONTHS=48, FUTURE=18; // 观测窗口 48 个月（第 47 月 = 现在）；向后多模拟 18 个月只用于生成，不会被保存
// 全球 AI 行业：13 个一级领域，分四层（算力与数据 → 模型 → 开发工具与安全 → 应用与前沿方向）
const SECTORS=["Compute & Hardware","Data & Training","Foundation Models","LLMOps","Agent Infrastructure","Coding & Software Engineering","AI Security & Governance","Enterprise Applications","Industry Applications","Generative Media & Voice","Consumer AI","Physical AI & Robotics","AI for Science & Bio"];
const SECTOR_ZH={"Compute & Hardware":"算力与硬件","Data & Training":"数据与训练","Foundation Models":"基础模型","LLMOps":"模型运维（LLMOps）","Agent Infrastructure":"智能体基础设施","Coding & Software Engineering":"编程与软件工程","AI Security & Governance":"AI 安全与治理","Enterprise Applications":"企业应用","Industry Applications":"行业应用","Generative Media & Voice":"生成式媒体与语音","Consumer AI":"消费级 AI","Physical AI & Robotics":"物理 AI 与机器人","AI for Science & Bio":"AI for Science 与生物"};
const LAYERS=[
  {name:"第一层：算力与数据",sectors:["Compute & Hardware","Data & Training"]},
  {name:"第二层：模型",sectors:["Foundation Models","LLMOps"]},
  {name:"第三层：开发工具与安全",sectors:["Agent Infrastructure","Coding & Software Engineering","AI Security & Governance"]},
  {name:"第四层：应用与前沿方向",sectors:["Enterprise Applications","Industry Applications","Generative Media & Voice","Consumer AI","Physical AI & Robotics","AI for Science & Bio"]},
];
// 细分方向（每家公司有一个主领域 + 一个细分方向）
const SUBSECTORS={
  "Compute & Hardware":["AI 芯片","网络互联","边缘 AI 芯片","GPU 云","推理平台","数据中心供电"],
  "Data & Training":["训练数据","数据标注","合成数据","强化学习和后训练","数据平台","向量数据库"],
  "Foundation Models":["前沿模型实验室","开源模型","世界模型","专用模型"],
  "LLMOps":["机器学习开发平台","模型评估","监控","模型网关"],
  "Agent Infrastructure":["智能体框架与搭建工具","工具调用与集成","沙箱和浏览器操作","记忆","网络信息获取","智能体支付"],
  "Coding & Software Engineering":["编程智能体和 AI 编辑器","用提示词生成应用的工具","代码审查与测试"],
  "AI Security & Governance":["模型和智能体安全","智能体身份","治理风险与合规","AI 安全运营"],
  "Enterprise Applications":["客服","销售","营销","财务","人力资源","办公助手","分析","流程自动化","IT"],
  "Industry Applications":["医疗","金融","保险","法律","政府","制造","房地产","零售","物流","教育"],
  "Generative Media & Voice":["图像、视频与数字人","语音与声音","音乐、3D 与创意工具"],
  "Consumer AI":["助手、陪伴与搜索","学习与个人效率工具"],
  "Physical AI & Robotics":["机器人基础模型与软件","人形机器人","工业与仓储机器人","自动驾驶与出行","国防、无人机与航天","AI 设备和神经技术"],
  "AI for Science & Bio":["药物发现","蛋白质与结构生物学","基因组与细胞生物学","生物研发与临床试验","材料科学","数学与气象"],
};
// 各领域参数 —— 以下全部是演示用的假设值，不是市场数据：
//   mult   = 基准 EV/EBITDA 倍数（AI 公司普遍高于传统行业；基础模型、智能体等高增长领域更高）
//   margin = 行业平均 EBITDA 利润率（基础模型、机器人、AI for Science 研发投入大，利润率低）
//   frag   = 行业碎片化程度 0–1（越高越适合补强并购；算力、基础模型集中度高）
const SECTOR_META={
  "Compute & Hardware":{mult:16,margin:.22,frag:.45},"Data & Training":{mult:14,margin:.18,frag:.70},
  "Foundation Models":{mult:28,margin:.08,frag:.30},"LLMOps":{mult:20,margin:.14,frag:.75},
  "Agent Infrastructure":{mult:24,margin:.10,frag:.85},"Coding & Software Engineering":{mult:24,margin:.14,frag:.70},
  "AI Security & Governance":{mult:20,margin:.16,frag:.80},"Enterprise Applications":{mult:15,margin:.18,frag:.85},
  "Industry Applications":{mult:13,margin:.17,frag:.85},"Generative Media & Voice":{mult:16,margin:.12,frag:.75},
  "Consumer AI":{mult:14,margin:.10,frag:.65},"Physical AI & Robotics":{mult:13,margin:.08,frag:.60},
  "AI for Science & Bio":{mult:16,margin:.06,frag:.70},
};
const REGIONS=["North America","Europe","China","Israel","India","Japan & Korea","Southeast Asia","Middle East","Other"];
const REGION_ZH={"North America":"北美","Europe":"欧洲","China":"中国","Israel":"以色列","India":"印度","Japan & Korea":"日韩","Southeast Asia":"东南亚","Middle East":"中东","Other":"其他"};
const OWNER_ZH={founder:"创始人/家族控股",sponsor:"PE 持有",division:"集团分拆候选",public:"小市值上市公司"};
// 以下机构名全部虚构
const SPONSORS=["Granite Peak Capital","Harborview Partners","Ironbridge Equity","Kestrel Point Capital","Lakemont Partners","Northfield Equity","Ridgecrest Capital","Silverpine Partners","Stonegate Equity","Westbrook Capital"];
const PARENTS=["Allied Continental Holdings","Brightline Technology Group","Crown & Mercer Corp","Dunmore Diversified","Eastfield Global","Fairhaven Holdings"];
const BANKS=["Halden & Co","Stonebridge Advisors","Marlowe Partners","Ashby Capital Markets","Corbel Securities","Redfern & Lyle"];
const ACTIVISTS=["Tamarack Value Partners","Osprey Activist Fund","Bellwether Opportunity"];
const STRATEGICS=["Vantage Systems Group","Meridian Platforms Corp","Apex Holdings","Continental Digital","Summit Technologies"]; // 虚构的产业买方
const FIRST=["James","Robert","Michael","William","David","Richard","Thomas","Mark","Steven","Paul","Linda","Susan","Karen","Nancy","Laura","Sarah","Jennifer","Lisa","Emily","Rachel","Daniel","Brian","Kevin","Jason","Andrew","Megan","Priya","Wei","Carlos","Ana"];
const LAST=["Anderson","Bennett","Carter","Donovan","Ellison","Fletcher","Garrison","Hughes","Irving","Jensen","Kowalski","Lawson","Mitchell","Nolan","O'Brien","Patterson","Quinn","Reynolds","Sullivan","Thornton","Underwood","Vasquez","Whitaker","Young","Zimmerman","Chen","Patel","Morales","Novak","Fischer"];
const PREF=["Summit","Keystone","Ridgeline","Harbor","Pinnacle","Atlas","Cardinal","Granite","Liberty","Northstar","Blue Ridge","Evergreen","Crescent","Lakeshore","Prairie","Redwood","Silverline","Copperleaf","Ironwood","Bluewater","Westfield","Oakmont","Sterling","Beacon","Frontier","Heritage","Cornerstone","Riverbend","Highpoint","Clearview","Bayside","Canyon","Driftwood","Foxhall","Glenmoor","Hawthorne","Juniper","Kingsley","Larkspur","Millbrook"];
// 公司名后缀只体现主领域，不暗示具体细分方向（避免名字与细分方向矛盾）
const SUFFIX={
  "Compute & Hardware":["Silicon","Compute","Semi","Systems"],
  "Data & Training":["Data","Datasets","Corpus","DataWorks"],
  "Foundation Models":["AI","Labs","Intelligence","Models"],
  "LLMOps":["MLOps","Ops","Stack","Platform"],
  "Agent Infrastructure":["Agents","Agentic","Toolkit","Runtime"],
  "Coding & Software Engineering":["Code","Devtools","Builder","Dev"],
  "AI Security & Governance":["Shield","Guard","Trust","Sentinel"],
  "Enterprise Applications":["Copilot","Workflows","Assist","Automation"],
  "Industry Applications":["Applied AI","Vertical AI","Domain AI","Sector AI"],
  "Generative Media & Voice":["Studio","Media","Creative","Canvas"],
  "Consumer AI":["Companion","Personal AI","Everyday AI","Pal"],
  "Physical AI & Robotics":["Robotics","Autonomy","Machines","Embodied"],
  "AI for Science & Bio":["Bio AI","Science","Discovery","Research"],
};

function person(R,used){let n;do{n=R.pick(FIRST)+" "+R.pick(LAST);}while(used.has(n));used.add(n);return n;}

function makeCompany(R,i,heat,used,people,mult){
  const sector=R.pick(SECTORS),meta=SECTOR_META[sector],region=R.pick(REGIONS);
  let name;do{name=R.pick(PREF)+" "+R.pick(SUFFIX[sector]);}while(used.has(name));used.add(name);
  const domain=name.toLowerCase().replace(/[^a-z]+/g,"")+".example";
  // 细分方向与"大型平台"标签用独立随机源，不改变主随机序列的消耗
  const R2=makeRng(90001+i),subsector=R2.pick(SUBSECTORS[sector]);
  const u=R.rand(),own=u<.45?'founder':u<.75?'sponsor':u<.90?'division':'public';
  const q=R.normal(),h=heat[sector],will=R.normal(); // will：不可观测的出售意愿（家庭、健康、个人规划等）
  const revenue0=clamp(Math.round(Math.exp(Math.log(110)+0.75*R.normal())),20,900); // $M
  const margin0=clamp(meta.margin+0.035*q+0.02*R.normal(),0.03,0.40);
  // 可选标签"大型平台"：横跨多个领域的大型科技公司（不是独立领域）
  const platform=revenue0>=380&&R2.chance(0.6);
  const alsoIn=platform?SECTORS.filter(x=>x!==sector).sort(()=>R2.rand()-0.5).slice(0,2+R2.randint(0,1)):[];

  // 股东结构
  let ownerAge0=null,hasSuccessor=null,acquired=null,sponsor=null,parent=null,pressure=0,discount=0,ticker=null;
  if(own==='founder'){ownerAge0=R.randint(46,74);hasSuccessor=R.chance(0.35);}
  if(own==='sponsor'){acquired=-R.randint(0,66);sponsor=R.pick(SPONSORS);}
  if(own==='division'){parent=R.pick(PARENTS);pressure=R.rand();}
  if(own==='public'){discount=R.rand();ticker=name.replace(/[^A-Z]/g,'').slice(0,3)+String.fromCharCode(65+R.randint(0,25));}
  const hasDebt=own==='sponsor'||(own==='public'&&R.chance(.7))||(own==='founder'&&R.chance(.3));
  const leverage=!hasDebt?0:own==='sponsor'?3.5+R.rand()*3:own==='public'?1+R.rand()*3:0.5+R.rand()*2.5;
  const maturity=hasDebt?R.randint(4,70):null;
  const nextMaturity=m=>{let mt=maturity;while(mt<m)mt+=60;return mt;};

  // 月度风险率模拟：E = 公司"上市场"的月份（聘请投行或启动独家谈判）
  let E=null;
  for(let m=0;m<MONTHS+FUTURE;m++){
    let d=0;
    if(own==='founder'){const age=ownerAge0+m/12;d+=Math.max(0,age-60)*0.09+(hasSuccessor?-0.4:0.4);}
    if(own==='sponsor')d+=clamp(0.04*((m-acquired)-42),-1.6,1.3);
    if(own==='division')d+=pressure*1.3-0.3;
    if(own==='public')d+=discount*1.1-0.3;
    if(hasDebt&&nextMaturity(m)-m<=12)d+=0.5*(leverage/4);
    if(R.rand()<sigmoid(-4.9+0.35*q+h+0.8*will+d)){E=m;break;}
  }
  // 成交方式：PE 卖方和上市公司几乎都走投行拍卖；家族企业、规模小的更常独家（写明的假设）
  const aBase={sponsor:1.4,public:1.2,division:0.6,founder:-0.5}[own]+0.5*Math.log(Math.max(2,revenue0*margin0)/20);
  const auction=R.chance(sigmoid(aBase));
  const T=E==null?null:E+(auction?R.randint(4,7):R.randint(2,4)); // 交割月
  const pstr=0.5+R.rand()*0.8;

  // 事件（先行 + 假信号 + 其他）
  const ev=[];
  const add=(type,month,extra)=>ev.push(Object.assign({type,month},extra||{}));
  const ceo={name:person(R,people),age0:own==='founder'?ownerAge0:R.randint(44,62),title:own==='founder'?'创始人兼 CEO':'CEO'};
  const cfoOld=person(R,people);
  let newCfo=null;
  if(E!=null){
    if(R.chance(own==='public'?0.3:0.55)){newCfo=person(R,people);add('cfo',E-R.randint(6,14),{name:newCfo,from:R.pick(["一家 PE 被投企业","四大会计师事务所","一家上市公司"])});}
    if((own==='founder'||own==='division')&&R.chance(0.5))add('auditor',E-R.randint(9,18));
    if(own==='public'&&R.chance(0.65))add('activist',E-R.randint(6,15),{fund:R.pick(ACTIVISTS),stake:Math.round((5+R.rand()*6)*10)/10});
    if(own==='division'&&R.chance(0.7))add('review',E-R.randint(3,9));
  }
  if(R.chance(0.22)){const nm=person(R,people);add('cfo',R.randint(-12,MONTHS+FUTURE),{name:nm,from:R.pick(["一家同行业公司","一家上市公司","四大会计师事务所"])});}
  if((own==='founder'||own==='division')&&R.chance(0.08))add('auditor',R.randint(-12,MONTHS+FUTURE));
  if(own==='public'&&R.chance(0.2))add('activist',R.randint(-12,MONTHS+FUTURE),{fund:R.pick(ACTIVISTS),stake:Math.round((5+R.rand()*4)*10)/10});
  if(own==='division'&&R.chance(0.15))add('review',R.randint(-6,MONTHS+FUTURE));
  if(hasDebt&&R.chance(0.15))add('downgrade',R.randint(0,MONTHS+FUTURE));
  if(R.chance(0.08))add('litigation',R.randint(0,MONTHS+FUTURE));
  if(own==='sponsor')for(let m=Math.max(acquired,-24);m<MONTHS;m++)if(R.chance(0.035))add('addon',m);
  let bank=null;
  if(E!=null&&auction){bank=R.pick(BANKS);if(R.chance(0.85))add('banker',E,{bank});}
  if(T!=null){
    const toSponsor=R.chance(0.6);
    // 成交倍数 = 行业当期倍数 × 质量溢价 × 成交方式（独家平均约便宜 10%，写明的假设）× 噪声
    const base=mult[sector][Math.min(T,MONTHS-1)],dm=Math.round(base*Math.exp(0.05*q+(auction?0.03:-0.08)+0.06*R.normal())*10)/10;
    add('deal',T,{process:auction?'auction':'proprietary',buyer:toSponsor?R.pick(SPONSORS.filter(s=>s!==sponsor)):R.pick(STRATEGICS),buyerType:toSponsor?'sponsor':'strategic',mult:dm});
  }

  // 月度序列
  const fbStart=E!=null?E-R.randint(5,10):null,fsStart=R.chance(0.25)?R.randint(0,MONTHS):null;
  const marginKnown=own!=='founder'||R.chance(0.5), jobsKnown=R.chance(0.88);
  const rev=[],hc=[],mar=[],jobs=[],fin=[];
  let lr=Math.log(revenue0),lh=Math.log(revenue0*1e6/(180000+R.rand()*80000)),mt=margin0;
  const g0=0.006+0.005*q+0.008*h; // 月均对数增速：典型中型市场 PE 标的年增长约 5–10%
  for(let m=0;m<MONTHS;m++){
    if(m>0){const g=g0+0.012*R.normal();lr+=g;lh+=0.7*g+0.008*R.normal();mt=clamp(mt+0.0004*q+0.002*R.normal(),0.02,0.45);}
    rev.push(Math.round(Math.exp(lr+0.03*R.normal())*10)/10);
    hc.push(Math.round(Math.exp(lh)));
    mar.push(marginKnown?Math.round(clamp(mt+0.008*R.normal(),0.01,0.5)*1000)/1000:null);
    const employees=Math.exp(lh);
    let lf=0.15+employees/2500;
    if(fbStart!=null&&m>=fbStart&&m<=E)lf+=0.9*pstr;
    if(fsStart!=null&&m>=fsStart&&m<fsStart+5)lf+=0.7;
    const j=R.poisson(employees*0.02*(1+20*Math.max(-0.02,g0))),f=R.poisson(lf);
    jobs.push(jobsKnown?j:null);fin.push(jobsKnown?f:null);
  }

  const events=ev.filter(e=>e.month>=-24&&e.month<=MONTHS-1).sort((a,b)=>a.month-b.month);
  return {
    id:i,name,domain,sector,subsector,platform,alsoIn,region,own,ownerAge0,hasSuccessor,acquired,sponsor,parent,ticker,
    hasDebt,leverage:Math.round(leverage*10)/10,maturity,marginKnown,jobsKnown,
    people:{ceo,cfo:{name:cfoOld}},
    events,series:{rev,hc,margin:marginKnown?mar:null,jobs:jobsKnown?jobs:null,fin:jobsKnown?fin:null},
    // 管道状态不再随机生成（从空管道开始）；保留这次随机数调用，使数据集与 v4 完全一致
    _rngKeep:R.rand(),
    _latent:{q,heat:h,will,E,T,auction,bank},
  };
}

function buildData(seed=42,n=220){
  const R=makeRng(seed);
  const heat={};SECTORS.forEach(s=>heat[s]=R.normal()*0.4);
  // 行业 EV/EBITDA 倍数序列（市场数据，按月可观测）
  const mult={};
  SECTORS.forEach(s=>{let l=Math.log(SECTOR_META[s].mult);const a=[];for(let m=0;m<MONTHS;m++){l+=0.004*heat[s]+0.018*R.normal();a.push(Math.round(Math.exp(l)*10)/10);}mult[s]=a;});
  const used=new Set(),people=new Set(),companies=[];
  for(let i=0;i<n;i++)companies.push(makeCompany(R,i,heat,used,people,mult));
  return {companies,market:{mult,meta:SECTOR_META}};
}

// ---------- 关系图谱（静态快照，独立随机源）：含投行、律所、会计师等中介 ----------
function buildGraph(companies,seed=7){
  const R=makeRng(seed),nodes=[],edges=[],used=new Set();
  const add=(id,label,type)=>{nodes.push({id,label,type});return id;};
  const link=(a,b,s)=>edges.push([a,b,Math.min(0.95,Math.round(s*100)/100)]);
  add('you','你','you');
  const inner=[...['合伙人 · Laura Mitchell','合伙人 · Daniel Reynolds'].map((l,i)=>add('p'+i,l,'partner')),
               ...['运营合伙人 · Mark Thornton','运营合伙人 · Ana Morales'].map((l,i)=>add('o'+i,l,'partner'))];
  inner.forEach(p=>link('you',p,0.9));
  const ceos=[];for(let i=0;i<10;i++){const id=add('c'+i,`被投 CEO · ${person(R,used)}`,'ceo');ceos.push(id);link(R.pick(['you',...inner]),id,0.55+R.rand()*0.35);}
  const bankers=BANKS.map((b,i)=>{const id=add('b'+i,`${person(R,used)}（${b} 董事总经理）`,'banker');link(R.chance(.5)?'you':R.pick(inner),id,0.45+R.rand()*0.4);return {id,b};});
  const pros=["律所合伙人","会计师事务所合伙人","QoE 尽调合伙人","贷款方 MD"].map((r,i)=>{const id=add('s'+i,`${person(R,used)}（${r}）`,'pro');link('you',id,0.5+R.rand()*0.35);return id;});
  const execs=[];
  for(let i=0;i<60;i++){
    const sec=R.pick(SECTORS),id=add('m'+i,`${person(R,used)}（前 ${SECTOR_ZH[sec]}行业高管）`,'mutual');execs.push({id,sec});
    const k=R.randint(1,2);for(let j=0;j<k;j++)link(R.pick([...ceos,...ceos,...inner,...pros]),id,0.3+R.rand()*0.55);
  }
  companies.forEach(c=>{
    const id=add('k'+c.id,`${c.people.ceo.name}（${c.name} ${c.people.ceo.title}）`,'target');
    const peers=execs.filter(x=>x.sec===c.sector);
    const k=R.chance(0.15)?0:R.randint(1,3);
    for(let j=0;j<k;j++){const m=R.chance(0.7)&&peers.length?R.pick(peers):R.pick(execs);link(m.id,id,0.25+R.rand()*0.55+(m.sec===c.sector?0.1:0));}
    if(R.chance(0.2))link(R.pick(bankers).id,id,0.35+R.rand()*0.35);
    if(R.chance(0.06))link(R.pick(ceos),id,0.5+R.rand()*0.3);
  });
  return {nodes,edges};
}

const API={buildData,buildGraph,makeRng,MONTHS,SECTORS,SECTOR_ZH,SECTOR_META,SUBSECTORS,LAYERS,REGIONS,REGION_ZH,OWNER_ZH,SPONSORS,BANKS};
if(typeof window!=='undefined')window.DealRadar=API;
if(typeof module!=='undefined')module.exports=API;
})();
