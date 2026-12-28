const {esc}=require("./http");
const ranking=require("./ranking");
const labels={pass:"Целевые",secondary:"Дополнительный потенциал",pending:"Нужна проверка",review:"Индивидуальный разбор",blocked:"Стоп-факторы"};
const fields={region:"Регион",activity:"Вид деятельности",sector:"Отрасль",stop:"Прочие стоп-факторы"};

const format=n=>Number.isFinite(n)?n.toLocaleString("ru-RU",{maximumFractionDigits:2}):"Нет данных";
function regionOf(party,r=ranking.defaults){
  const code=party?.data?.regionCode;
  if(!party||party.stale||party.fallback||!/^RU-[A-Z]{2,3}$/.test(code))return "";
  return r.secondary.split(", ").includes(code)?"secondary":"ok";
}
function decision(f={},r=ranking.defaults,party){
  const blocked=Object.keys(fields).filter(k=>k!=="region"&&f[k]==="block").map(k=>fields[k]);
  blocked.push(...ranking.exclusions(r,party));
  if(!regionOf(party,r)&&f.regionCode&&r.regions.split(", ").includes(f.regionCode))blocked.push("Регион "+f.regionCode);
  const missing=Object.keys(fields).filter(k=>!f[k]).map(k=>fields[k]);
  const claims=/^\d{1,15}$/.test(f.claims)?Number(f.claims):null;
  const assets=/^-?\d{1,15}$/.test(f.assets)?Number(f.assets):null;
  if(claims===null)missing.push("Иски");
  if(assets===null)missing.push("Чистые активы");
  const why=missing.length?"Уточнить — "+missing.join(", "):"";
  const nonpositive=assets!==null&&assets<=0;
  if(blocked.length||nonpositive){
    const eligible=!blocked.length&&!missing.length&&r.referral==="yes";
    if(nonpositive)blocked.push("Нулевые или отрицательные чистые активы");
    if(!eligible||f.ruling?.state!=="approve")return {key:"blocked",eligible,why:[...blocked,why].filter(Boolean).join(". ")};
  }
  if(claims>0&&assets>0&&BigInt(f.claims)*100n>BigInt(f.assets)*BigInt(r.claimsLimit))
    return {key:"review",why:["Иски выше "+r.claimsLimit+"% чистых активов",why].filter(Boolean).join(". ")};
  if(missing.length)return {key:"pending",why};
  const reasons=[];
  if(["secondary","block"].includes(f.region))reasons.push("Регион пониженного приоритета");
  if(f.activity==="transport")reasons.push("Транспортный подрядчик");
  if(nonpositive)reasons.push("ЧА ≤ 0 · разрешено комитетом");
  return {key:reasons.length?"secondary":"pass",why:reasons.join(" · ")};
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
      if(!["","block","ok"].includes(v[k])&&!(k==="region"&&v[k]==="secondary")&&!(k==="activity"&&v[k]==="transport"))fail("Проверьте результат проверки.");
    }
    const auto=regionOf(party,u.ranking);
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
function metrics(party,fin,r,d){
  const result=ranking.score(r,party,fin);
  const title=["pass","secondary"].includes(d.key)?"Коммерческий рейтинг":d.key==="pending"?"Предварительно":"Вне рейтинга";
  return `<p><b>${title}${["pass","secondary","pending"].includes(d.key)?" · "+result.label:""}</b></p>
    <details><summary>Факторы приоритета · версия ${r.version}</summary>
    <p>${fin?.data?.reports?.[0]&&!fin.fallback&&!fin.stale?"Отчёт за "+esc(fin.data.reports[0].year)+" г. ":""}${result.missing?"Неизвестные значения отмечены знаком вопроса. Они дают диапазон возможных баллов.":""}</p>
    <dl>${result.rows.map(([name,points,max,fact])=>`<dt>${name} · ${points} из ${max}</dt><dd>${esc(fact)}</dd>`).join("")}</dl>
    <p class="muted">${[["DaData",party],[fin?.data?.provider==="parser-api"?"parser-api":"Отчётность",fin]].map(([name,s])=>name+" · "+(!s||s.fallback?"нет данных":(s.source==="sandbox"||s.data?.sandbox_note?"условные данные · ":"")+(s.stale?"кэш устарел · ":"")+esc(s.fetched_at?.slice(0,10)||"дата неизвестна"))).join("<br>")}</p></details>`;
}
function profile(row,party,r=ranking.defaults){
  const auto=regionOf(party,r);
  const stored=row.regionCode?regionOf({data:{regionCode:row.regionCode}},r):"";
  return {...row,region:auto||stored||(row.region==="block"?"secondary":row.region)};

}
function panel({user,client,party,fin,review={},canEdit,error,fromCheck,rules=ranking.defaults}){
  const v=profile(review,party,rules),d=decision(v,rules,party);
  const auto=regionOf(party,rules);
  const options={region:["Основной регион","Пониженный приоритет (СКФО, ЮФО)"],activity:["Ограничений нет","Только майнинг","Транспортный подрядчик"],sector:["Разрешена","Исключена"],stop:["Не выявлены","Выявлены"]};
  const form=client?.inn&&canEdit?`<details ${error?"open":""}><summary>${review.id?"Обновить проверку":"Проверить ограничения"}</summary>
    <form class="ct-form" method="post" action="/clients/${client.id}/commercial#commercial" data-draft data-snapshot="commercial-${client.id}-${review.id||0}">
    <input type="hidden" name="version" value="${review.id||0}"><input type="hidden" name="inn" value="${esc(client.inn)}">
    ${error?`<p role="alert" class="ferr">${esc(error)}</p>`:""}
    ${Object.entries(fields).map(([k,title])=>k==="region"&&auto?`<p>Регион по DaData · ${esc(party.data.regionCode)} · ${options.region[auto==="ok"?0:1]}</p>`:
    `<label>${title}<select name="${k}"><option value="">Не проверено</option>${(k==="region"?["ok","secondary"]:k==="activity"?["ok","block","transport"]:["ok","block"]).map((x,i)=>`<option value="${x}" ${v[k]===x?"selected":""}>${options[k][i]}</option>`).join("")}</select></label>`).join("")}
    <p class="muted">Исключённые ОКВЭД по действующей методике — ${esc(rules.excluded||"нет")}. Транспортные подрядчики идут после целевых клиентов.</p>
    <div class="ct-pair">${[["claims","Все действующие иски на дату проверки, ₽"],["assets","Чистые активы, ₽"]].map(([k,title])=>`<label>${title}<input name="${k}" inputmode="${k==="claims"?"numeric":"text"}" value="${esc(v[k]||"")}" maxlength="24"></label>`).join("")}</div>
    <span class="muted">Целые рубли. Если исков нет, укажите 0. Неизвестные суммы оставьте пустыми.</span>
    <label>Источник и основание проверки<textarea name="source" required rows="2" maxlength="300">${esc(v.source||"")}</textarea></label>
    <button class="btn primary" ${review.ruling?'data-confirm="Новая проверка заменит текущую и закроет связанное обращение. Продолжить?"':""}>Сохранить проверку</button></form></details>`:"";
  return `<section id="commercial" class="panel wide commercial"><h2>Коммерческий профиль</h2>
    <p><b>${labels[d.key]}</b>${d.why?" · "+esc(d.why):""}</p>
    ${/^\d{1,15}$/.test(v.claims)&&Number(v.assets)>0?`<p>Иски · ${format(Number(v.claims))} ₽ из ${format(Number(v.assets))} ₽ чистых активов · ${BigInt(v.claims)*100n>BigInt(v.assets)*BigInt(rules.claimsLimit)?"выше":BigInt(v.claims)*100n===BigInt(v.assets)*BigInt(rules.claimsLimit)?"ровно":"ниже"} ${rules.claimsLimit}% (≈ ${format(v.claims/v.assets*100)}%)</p>`:""}
    ${review.id&&!error?`<p class="muted">${esc(review.name)} · ${new Date(review.at).toLocaleDateString("ru-RU",{timeZone:"Europe/Moscow"})} · ${esc(review.source)}</p>`:""}
    ${client&&review.id&&!error?require("./committee").panel(user,client,review,d,rules,canEdit):""}
    ${metrics(party,fin,rules,d)}${form}
    ${client&&fromCheck&&client.inn?`<a class="ct-back" href="/clients/${client.id}#commercial">Открыть профиль клиента</a>`:""}
  </section>`;
}
module.exports={store,decision,labels,panel,profile,regionOf};
