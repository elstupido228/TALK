const {esc}=require("./http");
const {today}=require("./tasks");
const weights={revenue:["Выручка",35],growth:["Годовой рост выручки",15],profit:["Рентабельность продаж",15],
  age:["Возраст компании",15],priority:["Приоритетный ОКВЭД",10],debt:["Кредиторская задолженность / выручка",10]};
const thresholds={minGrowth:["Рост выручки свыше, %",0],
  years:["Возраст свыше, лет",3],maxDebt:["Кредиторская задолженность до, % выручки",50],claimsLimit:["Иски до, % чистых активов",10]};
const codes={preferred:"Приоритетные ОКВЭД",excluded:"Исключённые ОКВЭД",regions:"Регионы исключения",secondary:"Регионы пониженного приоритета"};
const scales={revenue:"Выручка, млн ₽",profit:"Рентабельность, %"};
const base={revenueBands:"200:20 800:25 1500:30 3000:35",profitBands:"0.1:7 5:10 20:15",
  secondary:"RU-DA, RU-IN, RU-KB, RU-KC, RU-SE, RU-CE, RU-STA, RU-AD, RU-KL, RU-KDA, RU-AST, RU-VGG, RU-ROS, RU-CR, RU-SEV",
  referral:"yes"};
const bands=(r,k)=>r[k+"Bands"].split(" ").map(x=>x.split(":").map(Number));
const defaults={...base,...Object.fromEntries(Object.entries({...weights,...thresholds}).map(([k,[,v]])=>[k,v])),
  preferred:"77.39",excluded:"02, 16, 31, 56",regions:"",version:0};
const matches=(list,code)=>!!code&&list.split(", ").some(x=>x&&(code===x||code.startsWith(x+".")));
function fresh(s){
  if(!s||s.fallback||s.stale)return null;
  const inn=s.data?.inn||s.data?.org?.inn;
  if((s.source==="sandbox"||s.data?.sandbox_note)&&!/^0{9}[1-3]$/.test(inn))return null;
  return s.data;
}
function exclusions(r,party){
  const p=fresh(party),out=[];
  if(matches(r.excluded,p?.okved))out.push("ОКВЭД "+p.okved);
  if(matches(r.regions,p?.regionCode))out.push("Регион "+p.regionCode);
  return out;
}
function score(r,party,fin,date=today()){
  const p=fresh(party),report=fresh(fin)?.reports?.[0],cur=report?.pnl?.current,prev=report?.pnl?.previous;
  const sales=cur?.[2110],profit=cur?.[2400],debt=report?.balance?.current?.[1520];
  const known=Number.isFinite,fmt=n=>n.toLocaleString("ru-RU",{maximumFractionDigits:2});
  const conditions={growth:"свыше "+r.minGrowth+"%",age:"более "+r.years+" лет",priority:"коды "+r.preferred,debt:"до "+r.maxDebt+"% включительно"};
  const rows=[];
  let low=0,missing=0;
  function add(k,ok,passes,value,award=r[k]){
    if(!r[k])return;
    if(!ok)missing+=r[k];
    const points=ok&&passes?award:0;
    low+=points;
    rows.push([weights[k][0]+" ("+conditions[k]+")",ok?points:"?",r[k],ok?value:"Нет данных"]);
  }
  function graded(k,valid,numerator,denominator,value){
    const steps=bands(r,k);
    const step=steps.findLast(([floor])=>numerator*100>=Math.round(floor*100)*denominator);
    const award=step?Math.round(step[1]*r[k]/steps.at(-1)[1]):0;
    conditions[k]=valid?(step?"от "+fmt(step[0]):"ниже "+fmt(steps[0][0]))+(k==="profit"?"%":" млн ₽"):"нет значения";
    add(k,valid,true,value,award);
  }
  graded("revenue",known(sales),sales,1000,known(sales)&&fmt(sales/1000)+" млн ₽");
  const prior=prev?.[2110];
  const comparable=known(sales)&&known(prior)&&prior>0;
  add("growth",comparable,(sales-prior)*100>r.minGrowth*prior,comparable&&fmt((sales-prior)*100/prior)+"% к прошлому году");
  graded("profit",known(profit)&&known(sales)&&sales>0,profit*100,sales,sales>0&&known(profit)&&fmt(profit*100/sales)+"%");
  const start=p?.registered,valid=/^\d{4}-\d{2}-\d{2}$/.test(start)&&start<=date;
  add("age",valid,valid&&Number(date.slice(0,4))-Number(start.slice(0,4))-(date.slice(4)<=start.slice(4)?1:0)>=r.years,valid&&"С "+start.split("-").reverse().join("."));
  add("priority",!!p?.okved&&!!r.preferred,matches(r.preferred,p?.okved),p?.okved);
  add("debt",known(sales)&&sales>0&&known(debt)&&debt>=0,debt*100<=sales*r.maxDebt,known(debt)&&sales>0&&fmt(debt/sales*100)+"%");
  return {low,missing,rows,label:missing===100?"Нет данных для рейтинга":low+(missing?"–"+(low+missing):"")+" из 100"};
}
function parse(f){
  const fail=message=>{throw Object.assign(new Error(message),{status:400});};
  const v={};
  for(const [k,[name]] of Object.entries({...weights,...thresholds})){
    const max=100;
    if(!/^\d{1,7}$/.test(f[k])||+f[k]>max)fail(name+" — укажите целое число от 0 до "+max+".");
    v[k]=Number(f[k]);
  }
  if(Object.keys(weights).reduce((n,k)=>n+v[k],0)!==100)fail("Сумма весов должна быть 100%.");
  for(const [k,name] of Object.entries(codes)){
    const items=[...new Set((f[k]||"").toUpperCase().split(/[,\s]+/).filter(Boolean))];
    const re=["regions","secondary"].includes(k)?/^RU-[A-Z]{2,3}$/:/^\d{2}(?:\.\d{1,2}(?:\.\d{1,2})?)?$/;
    if(items.length>100||items.some(x=>!re.test(x)))fail(name+" — проверьте формат кодов (до 100).");
    v[k]=items.join(", ");
  }
  if(v.secondary.split(", ").some(code=>matches(v.regions,code)))fail("Регион одновременно в двух списках.");
  v.referral=f.referral==="yes"?"yes":"no";
  for(const [k,title] of Object.entries(scales)){
    const parts=f[k+"Bands"]?.split(" ")||Object.keys(f).filter(n=>new RegExp("^"+k+"Floor[0-9]+$").test(n))
      .map(n=>f[n]+":"+f[n.replace("Floor","Value")]);
    let floor=-1,points=-1;
    if(!parts.length||parts.length>12)fail(title+" — нужно от 1 до 12 ступеней.");
    v[k+"Bands"]=parts.map(pair=>{
      if(!/^\d{1,7}(?:[.,]\d{1,2})?:\d{1,3}$/.test(pair))fail(title+" — проверьте границы и баллы.");
      const [x,y]=pair.replace(",",".").split(":").map(Number);
      if(x<=floor||y<=points||y<1||y>100)fail(title+" — границы и баллы должны возрастать, баллы от 1 до 100.");
      floor=x;points=y;
      return x+":"+y;
    }).join(" ");
  }
  if(v.priority&&!v.preferred)fail("Укажите приоритетный ОКВЭД или задайте вес 0%.");
  if(v.preferred.split(", ").some(x=>matches(v.excluded,x)))fail("Приоритетный ОКВЭД попал в исключения.");
  return v;
}
function store(db){
  db.exec("CREATE TABLE IF NOT EXISTS ranking_versions(id INTEGER PRIMARY KEY, actor INTEGER REFERENCES users(id), at INTEGER, rules TEXT NOT NULL)");
  const unpack=row=>row?{...base,...JSON.parse(row.rules),version:row.id}:defaults;
  const read=()=>unpack(db.prepare("SELECT * FROM ranking_versions ORDER BY id DESC LIMIT 1").get());
  function save(user,f){
    const current=read();
    if(String(current.version)!==f.version)throw Object.assign(new Error("Методика изменилась. Обновите страницу."),{status:409});
    let v;
    if(f.restore){
      const row=db.prepare("SELECT * FROM ranking_versions WHERE id=?").get(f.restore);
      if(!row&&f.restore!=="0")throw Object.assign(new Error("Версия не найдена."),{status:400});
      v=parse(unpack(row));
    }else v=parse(f);
    if(Object.keys(v).every(k=>v[k]===current[k]))return false;
    db.prepare("INSERT INTO ranking_versions(actor,at,rules) VALUES(?,?,?)").run(user.actorId||user.id,Date.now(),JSON.stringify(v));
    return true;
  }
  function page(user){
    const r=read(),version='<input type="hidden" name="version" value="'+r.version+'">';
    const line=([k,[title]])=>`<label class="rule-line">${title}<input type="number" min="0" max="100" name="${k}" value="${r[k]}" required ${weights[k]?"data-weight":""}></label>`;
    const scale=([k,title])=>`<details class="panel" data-scale="${k}"><summary>${title} · шкала</summary>
      <p>Нижняя граница включена. Ниже первой — 0 баллов. Верхняя ступень соответствует весу фактора. При другом весе баллы пересчитываются пропорционально с округлением.</p>
      <div class="band"><b>От</b><b>Баллы</b></div>
      <div data-steps>${bands(r,k).map(([floor,value],i)=>`<div class="band">
      <input type="number" step="0.01" min="0" max="9999999" aria-label="${title} от, ступень ${i+1}" required name="${k}Floor${i}" value="${floor}">
      <input type="number" min="1" max="100" required aria-label="Баллы, ступень ${i+1}" name="${k}Value${i}" value="${value}">
      <button type="button" aria-label="Удалить ступень ${i+1}" data-drop>Удалить</button></div>`).join("")}</div>
      <button type="button" data-add>Добавить ступень</button></details>`;
    const history=db.prepare("SELECT v.*,u.name FROM ranking_versions v JOIN users u ON v.actor=u.id ORDER BY v.id DESC").all();
    const revisions=[...history,null].map(row=>{
      const v=unpack(row);
      return `<article><b>${row?"Версия "+row.id+" · "+esc(row.name)+" · "+new Date(row.at).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"})+" МСК":"Исходная методика"}</b>
      <p>${Object.keys({...weights,...thresholds,...codes,...base}).filter(k=>r[k]!==v[k]).map(k=>esc((codes[k]||({referral:"Комитет",profitBands:"Шкала рентабельности",revenueBands:"Шкала выручки"})[k]||(weights[k]||thresholds[k])[0])+" — "+(v[k]||v[k]===0?v[k]:"нет"))).join(" · ")||"Действующие настройки"}</p>
      ${v.version===r.version?"":`<form method="post">${version}<button name="restore" value="${v.version}" data-confirm="Заменить текущие настройки и несохранённые правки этой версией?">Восстановить</button></form>`}</article>`;
    }).join("");
    return require("./views").layout({user,active:"clients",title:"Коммерческий рейтинг",body:`
      <div class="rule-editor"><a class="ct-back" href="/clients">← Клиенты</a>
      <h1>Коммерческий рейтинг</h1><p>Версия ${r.version} · Изменения применятся ко всем клиентам при открытии списка или карточки.</p>
      <form method="post" data-ranking>${version}
      <section class="panel"><h2>Веса факторов, %</h2><p>Всего 100 баллов. Выручка и рентабельность оцениваются по шкалам ниже. Чтобы отключить фактор, укажите 0.</p>
      ${Object.entries(weights).map(line).join("")}</section>
      ${Object.entries(scales).map(scale).join("")}
      <details class="panel"><summary>Условия начисления баллов</summary>
      <p>Для динамики сравниваем выручку в последнем отчёте с предыдущим годом. Прибыль учитываем в рентабельности продаж.</p>
      ${Object.entries(thresholds).slice(0,-1).map(line).join("")}</details>
      <details class="panel"><summary>ОКВЭД, регионы и ограничения</summary>
      <p>После целевых клиентов идут транспортные подрядчики и регионы пониженного приоритета. Запреты действуют независимо от баллов. Превышение порога исков требует индивидуального разбора.</p>
      <label class="rating-code">При нулевых или отрицательных чистых активах<select name="referral"><option value="yes">Разрешить обращение в комитет</option><option value="no" ${r.referral==="no"?"selected":""}>Без исключений</option></select></label>
      ${line(["claimsLimit",thresholds.claimsLimit])}
      <p>Начальные списки кодов демонстрационные. ОКВЭД проверяем с подклассами. Разделитель — запятая. Примеры кодов — 77.39, 56 и RU-MOW.</p>
      ${Object.entries(codes).map(([k,name])=>`<label class="rating-code">${name}<input name="${k}" value="${esc(r[k])}"></label>`).join("")}</details>
      <div class="rule-save"><button class="btn primary" data-confirm="Применить методику ко всем клиентам?">Применить</button><output aria-live="polite">Итого 100%</output></div></form>
      <details class="panel"><summary>История версий</summary>${revisions}</details></div>`});
  }
  return {read,save,page};
}
module.exports={store,defaults,score,exclusions,parse};
