const {esc}=require("./http");
const commercial=require("./commercial");
const ranking=require("./ranking");
const titles={send:"На рассмотрении комитета",return:"Возвращено на доработку",approve:"Исключение разрешено",reject:"Исключение отклонено",ack:"Решение принято к сведению"};
function store(db){
  db.exec(`CREATE TABLE IF NOT EXISTS commercial_rulings(
    id INTEGER PRIMARY KEY, check_id INTEGER NOT NULL REFERENCES commercial_checks(id),
    state TEXT NOT NULL, note TEXT NOT NULL, employee INTEGER NOT NULL REFERENCES users(id),
    actor INTEGER NOT NULL REFERENCES users(id), at INTEGER NOT NULL, requester INTEGER NOT NULL REFERENCES users(id),
    snapshot TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS by_check ON commercial_rulings(check_id,id)`);
  const previous=db.prepare(`SELECT r.state,r.note,r.at,u.name FROM commercial_rulings r JOIN users u ON u.id=r.employee
    JOIN commercial_checks p ON p.id=r.check_id WHERE p.client=? AND p.inn=? AND p.id<? AND r.state<>'ack' ORDER BY r.id DESC`);
  const history=db.prepare("SELECT r.*,u.name FROM commercial_rulings r JOIN users u ON u.id=r.employee WHERE check_id=? ORDER BY r.id DESC");
  function latest(review){
    if(!review.id)return review;
    const log=history.all(review.id),last=log[0];
    const ruling=last?.state==="ack"?{...log[1],id:last.id,seen:true}:last;
    return {...review,ruling,log,previous:previous.all(review.client,review.inn,review.id)};
  }
  function save(u,c,review,f,party,fin,editor){
    const fail=(status,msg)=>{throw Object.assign(Error(msg),{status});};
    const last=review.ruling;
    if(!review.id||String(review.id)!==f.check||String(last?.id||0)!==f.prior||String(u.ranking.version)!==f.version)
      fail(409,"Проверка или решение изменились. Обновите карточку.");
    const d=commercial.decision(commercial.profile(review,party,u.ranking),u.ranking,party);
    const state=f.state;
    const note=(f.note||"").trim();
    let snapshot=last?.snapshot;
    if(state==="send"){
      if(!editor||!d.eligible||(last&&last.state!=="return"))fail(403,"Нельзя отправить обращение.");
      const score=ranking.score(u.ranking,party,fin);
      snapshot=JSON.stringify({version:u.ranking.version,why:d.why,year:fin?.data?.reports?.[0]?.year,label:score.label,rows:score.rows});
    }else if(state==="ack"){
      if(last?.requester!==u.id||last.seen||!["approve","reject"].includes(last.state))fail(403,"Нет решения для ознакомления.");
    }else if(!["approve","reject","return"].includes(state)||last?.state!=="send"||!d.eligible||
      !u.permits("committee")||u.id===last.requester)fail(403,"Решение недоступно.");
    if(state!=="ack"&&(!note||note.length>600))fail(400,"Укажите обоснование до 600 знаков.");
    db.prepare("INSERT INTO commercial_rulings(check_id,state,note,employee,actor,at,requester,snapshot) VALUES(?,?,?,?,?,?,?,?)")
      .run(review.id,state,note,u.id,u.actorId||u.id,Date.now(),state==="send"?u.id:last.requester,snapshot);
  }
  const active=db.prepare(`SELECT r.*,c.name,c.id client FROM commercial_rulings r
    JOIN commercial_checks p ON p.id=r.check_id JOIN clients c ON c.id=p.client AND c.inn=p.inn
    WHERE p.id=(SELECT max(id) FROM commercial_checks WHERE client=c.id AND inn=c.inn)
    AND r.id=(SELECT max(id) FROM commercial_rulings WHERE check_id=p.id) AND r.state<>'ack'`);
  function queue(u,visible,canReview){
    const out=[];
    for(const row of active.all()){
      const sent=row.state==="send";
      if(sent?(!u.permits("committee")||row.requester===u.id):row.requester!==u.id)continue;
      if(!visible(row.client)||sent&&!canReview(row.client))continue;
      out.push({kind:"committee",group:"sales",text:sent?"Рассмотреть исключение":titles[row.state],
        href:"/clients/"+row.client+"#committee",label:row.name,assignee_id:u.id,assignee_name:u.name,at:row.at});
    }
    return out;
  }
  return {latest,save,queue};
}
function panel(u,c,review,d,r,canEdit){
  if(!u)return "";
  const last=review.ruling;
  const send=canEdit&&d.eligible&&u.permits("edit")&&(!last||last.state==="return");
  const decide=d.eligible&&last?.state==="send"&&u.permits("committee")&&last.requester!==u.id;
  const ack=last&&!last.seen&&last.requester===u.id&&["approve","reject"].includes(last.state);
  const past=review.previous?.length?`<details><summary>Обращения по предыдущим проверкам</summary>
    ${review.previous.map(x=>`<p>${new Date(x.at).toLocaleDateString("ru-RU")} · ${esc(x.name)} · ${titles[x.state]}<br>${esc(x.note)}</p>`).join("")}</details>`:"";
  if(!last&&!send)return past;
  const data=last&&JSON.parse(last.snapshot);
  const hidden=`<input type="hidden" name="check" value="${review.id}"><input type="hidden" name="prior" value="${last?.id||0}"><input type="hidden" name="version" value="${r.version}">`;
  const form=`<form method="post" action="/clients/${c.id}/committee" ${ack?"":`data-draft data-snapshot="committee-${u.id}-${review.id}-${last?.id||0}"`}>${hidden}
    ${ack?"":`<label>${send?"Обоснование исключения":"Основание решения"}<textarea name="note" rows="3" maxlength="600" required></textarea></label>`}
    ${ack?'<button name="state" value="ack">Ознакомлен</button>':send?'<button name="state" class="btn primary" value="send">Отправить на рассмотрение</button>':
    '<button name="state" value="approve" data-confirm="Разрешить работу с клиентом при неположительных ЧА?">Разрешить исключение</button><button name="state" value="return">Вернуть на доработку</button><button name="state" value="reject" data-confirm="Отклонить обращение?">Отклонить</button>'}</form>`;
  return `<div class="committee" id="committee">
    ${last?`<b>${titles[last.state]}</b>${review.log.filter(x=>x.state!=="ack").map((x,i)=>`<p>${esc(x.name)} · ${new Date(x.at).toLocaleDateString("ru-RU")}${i?" · "+titles[x.state]:""}<br>${esc(x.note)}</p>`).join("")}
    <details><summary>Данные при отправке · ${esc(data.label)}</summary>
    <p>${data.year?"Отчёт за "+esc(data.year)+" г. · ":""}${esc(data.why)} · ЧА ${esc(review.assets)} ₽ · иски ${esc(review.claims)} ₽ · версия ${data.version}</p>
    ${data.rows.map(([k,a,b,value])=>`<p>${esc(k)} · ${esc(value)} · ${a} из ${b}</p>`).join("")}</details>`:""}
    ${send?`<details><summary>Вынести на комитет</summary><p>Проверка и показатели приложатся автоматически. Новая проверка отменяет прежнее исключение.</p>${form}</details>`:decide||ack?form:""}${past}</div>`;
}
module.exports={store,panel};
