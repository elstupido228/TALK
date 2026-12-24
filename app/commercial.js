const {esc}=require("./http");
const {today}=require("./tasks");
const labels={pending:"Нужна проверка",blocked:"Исключён из отбора",review:"Индивидуальный разбор",pass:"Проверка пройдена"};
const fields={region:"Регион",activity:"Вид деятельности",sector:"Отрасль",stop:"Прочие стоп-факторы"};
const regions=new Set(["RU-DA","RU-IN","RU-KB","RU-KC","RU-SE","RU-CE","RU-STA"]);
const format=n=>Number.isFinite(n)?n.toLocaleString("ru-RU",{maximumFractionDigits:2}):"Нет данных";
function regionOf(party){
  const code=party?.data?.regionCode;
  if(!party||party.stale||party.fallback||!/^RU-[A-Z]{2,3}$/.test(code))return "";
  return regions.has(code)?"block":"ok";
}
function decision(f={}){
  const blocked=Object.keys(fields).filter(k=>f[k]==="block").map(k=>fields[k]);
  if(blocked.length)return {key:"blocked",why:blocked.join(", ")+(f.region==="block"?" · СКФО":"")};
  const missing=Object.keys(fields).filter(k=>!f[k]).map(k=>fields[k]);
  const claims=/^\d{1,15}$/.test(f.claims)?Number(f.claims):null;
  const assets=/^-?\d{1,15}$/.test(f.assets)?Number(f.assets):null;
  if(claims===null)missing.push("Иски");
  if(claims>0&&assets===null)missing.push("Чистые активы");
  const why=missing.length===5?"":missing.length?"Уточнить — "+missing.join(", "):"";
  if(claims>0&&assets!==null&&(assets<=0||BigInt(f.claims)*10n>BigInt(f.assets)))
    return {key:"review",why:[assets<=0?"Чистые активы неположительные, доля не определена":"Иски выше 10% чистых активов",why].filter(Boolean).join(". ")};
  return {key:missing.length?"pending":"pass",why};
}
function store(db){
  db.exec(`CREATE TABLE IF NOT EXISTS commercial_checks(
    id INTEGER PRIMARY KEY, client INTEGER NOT NULL REFERENCES clients(id),inn TEXT NOT NULL,
    author INTEGER NOT NULL REFERENCES users(id), actor INTEGER NOT NULL REFERENCES users(id),at INTEGER NOT NULL, facts TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS commercial_client ON commercial_checks(client,inn,id)`);
  const read=db.prepare("SELECT c.*,u.name FROM commercial_checks c JOIN users u ON u.id=c.author WHERE c.client=? AND c.inn=? ORDER BY c.id DESC LIMIT 1");
  function latest(c){
    const row=c?.inn&&read.get(c.id,c.inn);
    return row?{...row,...JSON.parse(row.facts)}:{};
  }
  function save(c,u,f,party){
    const fail=(message,status=400)=>{throw Object.assign(new Error(message),{status});};
    if(!c.inn||f.inn!==c.inn||String(latest(c).id||0)!==f.version)fail("Данные изменились. Обновите карточку.",409);
    const v={source:(f.source||"").trim()};
    if(!v.source||v.source.length>300)fail("Укажите источник и основание проверки до 300 знаков.");
    for(const k of Object.keys(fields)){
      v[k]=f[k]||"";
      if(!["","block","ok"].includes(v[k]))fail("Проверьте результат проверки.");
    }
    const auto=regionOf(party);
    if(auto){v.region=auto;v.regionCode=party.data.regionCode;}
    for(const k of ["claims","assets"]){
      v[k]=(f[k]||"").replace(/\s/g,"");
      if(v[k]&&!(/^-?\d{1,15}$/.test(v[k])&&(k==="assets"||Number(v[k])>=0)))fail("Укажите целые рубли. Иски не могут быть отрицательными.");
    }
    db.prepare("INSERT INTO commercial_checks(client,inn,author,actor,at,facts) VALUES(?,?,?,?,?,?)")
      .run(c.id,c.inn,u.id,u.actorId||u.id,Date.now(),JSON.stringify(v));
  }
  return {latest,save};
}
function metrics(party,fin){
  const p=party?.fallback?null:party?.data;
  const r=fin?.fallback?null:fin?.data?.reports?.[0];
  const pnl=r?.pnl?.current,prev=r?.pnl?.previous;
  const rev=pnl?.["2110"],net=pnl?.["2400"],debt=r?.balance?.current?.["1520"];
  const fact=(n,unit="")=>Number.isFinite(n)?format(n)+unit:"Нет данных";
  const trend=(x,y)=>Number.isFinite(x)&&Number.isFinite(y)?(x>y?"рост":x<y?"снижение":"без изменений"):"нет сравнения";
  const rows=[
    ["Выручка · 35%",fact(rev," тыс. ₽")],["Динамика · 15%",`Выручка — ${trend(rev,prev?.["2110"])}, прибыль — ${trend(net,prev?.["2400"])}. Чистые активы — нет сравнения`],
    ["Чистая прибыль · 15%",fact(net," тыс. ₽")],["Возраст · 15%",p?.registered?`С ${p.registered.split("-").reverse().join(".")} · ${Number(today().replaceAll("-",""))-Number(p.registered.replaceAll("-",""))>30000?"старше трёх лет":"до трёх лет включительно"}`:"Нет данных"],
    ["Приоритет деятельности · 10%",p?.okved?"ОКВЭД "+p.okved+" · сверить вид деятельности":"Нет данных"],
    ["Кредиторская задолженность / выручка · 10%",rev>0&&Number.isFinite(debt)?fact(debt/rev*100,"%"):"Нет данных"]
  ];
  return `<details><summary>Факторы приоритета${r?" · "+esc(r.year)+" г.":""}</summary>
    <p>Ориентиры ТАЛК — выручка от 200 млн ₽, положительная прибыль, рост показателей и кредиторская задолженность до 50% выручки. Итоговый балл пока не рассчитывается.</p>
    <dl>${rows.map(([k,v])=>`<dt>${k}</dt><dd>${esc(v)}</dd>`).join("")}</dl>
    <p class="muted">${[["DaData",party],[fin?.data?.provider==="parser-api"?"parser-api":"Отчётность",fin]].map(([name,s])=>name+" · "+(!s||s.fallback?"нет данных":(s.source==="sandbox"||s.data?.sandbox_note?"условные данные · ":"")+(s.stale?"кэш устарел · ":"")+esc(s.fetched_at?.slice(0,10)||"дата неизвестна"))).join("<br>")}</p></details>`;
}
function profile(row,party){
  const auto=regionOf(party);
  return {...row,region:auto||row.region};
}
function panel({client,party,fin,review={},canEdit,error,fromCheck}){
  const v=profile(review,party),d=decision(v);
  const auto=regionOf(party);
  const options={region:["Вне СКФО","СКФО"],activity:["Ограничений нет","Только майнинг"],sector:["Разрешена","Исключена"],stop:["Не выявлены","Выявлены"]};
  const form=client?.inn&&canEdit?`<details ${error?"open":""}><summary>${review.id?"Обновить проверку":"Проверить ограничения"}</summary>
    <form class="ct-form" method="post" action="/clients/${client.id}/commercial#commercial" data-draft data-snapshot="commercial-${client.id}-${review.id||0}">
    <input type="hidden" name="version" value="${review.id||0}"><input type="hidden" name="inn" value="${esc(client.inn)}">
    ${error?`<p role="alert" class="ferr">${esc(error)}</p>`:""}
    ${Object.entries(fields).map(([k,title])=>k==="region"&&auto?`<p>Регион по DaData · ${esc(party.data.regionCode)} · ${options.region[auto==="ok"?0:1]}</p>`:
    `<label>${title}<select name="${k}"><option value="">Не проверено</option>${["ok","block"].map((x,i)=>`<option value="${x}" ${v[k]===x?"selected":""}>${options[k][i]}</option>`).join("")}</select></label>`).join("")}
    <p class="muted">В исходном профиле исключены общепит, деревообработка, лесоводство и производство мебели. Для транспортных подрядчиков требуется уточнение.</p>
    <div class="ct-pair">${[["claims","Предъявленные иски, ₽"],["assets","Чистые активы, ₽"]].map(([k,title])=>`<label>${title}<input name="${k}" inputmode="${k==="claims"?"numeric":"text"}" value="${esc(v[k]||"")}" maxlength="24"></label>`).join("")}</div>
    <span class="muted">Целые рубли. Если исков нет, укажите 0. Неизвестные суммы оставьте пустыми.</span>
    <label>Источник и основание проверки<textarea name="source" required rows="2" maxlength="300">${esc(v.source||"")}</textarea></label>
    <button class="btn primary">Сохранить проверку</button></form></details>`:"";
  return `<section id="commercial" class="panel wide commercial"><h2>Коммерческий профиль</h2>
    <p><b>${labels[d.key]}</b>${d.why?" · "+esc(d.why):""}</p>
    ${/^\d{1,15}$/.test(v.claims)&&Number(v.assets)>0?`<p>Иски · ${format(Number(v.claims))} ₽ из ${format(Number(v.assets))} ₽ чистых активов · ${Number(v.claims)*10>Number(v.assets)?"выше":Number(v.claims)*10===Number(v.assets)?"ровно":"ниже"} 10% (≈ ${format(v.claims/v.assets*100)}%)</p>`:""}
    ${review.id&&!error?`<p class="muted">${esc(review.name)} · ${new Date(review.at).toLocaleDateString("ru-RU",{timeZone:"Europe/Moscow"})} · ${esc(review.source)}</p>`:""}
    ${form}${metrics(party,fin)}
    ${client&&fromCheck&&client.inn?`<a class="ct-back" href="/clients/${client.id}#commercial">Открыть профиль клиента</a>`:""}
  </section>`;
}
module.exports={store,decision,labels,panel,profile,regionOf};
