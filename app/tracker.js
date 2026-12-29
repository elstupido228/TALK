const {today,addDays}=require("./tasks");
const {randomUUID}=require("node:crypto");
const {esc}=require("./http");
const outcomes={miss:"Не удалось связаться",promise:"Обещал оплатить",docs:"Запрошены документы",later:"Договорились о контакте",review:"Нужна дополнительная проверка",done:"Вопрос решён"};
const campaignResults={interest:"Есть интерес",decline:"Нет интереса",later:outcomes.later,miss:outcomes.miss,done:outcomes.done};
const follow={miss:"Повторить звонок",docs:"Проверить получение документов",later:"Связаться повторно",review:"Проверить результат"};
const fields=[
  ["reason","Причина просрочки",4,["Задержка поступлений","Техническая ошибка","Спор по сумме","Иная причина","Не сообщает"]],
  ["prospect","Перспектива погашения",4,["Срок уточняется","Оплата не подтверждена","Нужна реструктуризация","Отказ от оплаты","Расчёты сверены"]],
  ["source","Источник погашения",11,["Подтверждён","Требует проверки","Не указан"]],
  ["documents","Документы для экспресс-анализа",11,["Получены","Запрошены","Отказ","Не требуются"]],
  ["place","Местонахождение имущества",21,["Подтверждено","Требует проверки","Неизвестно"]],
  ["photos","Фотографии имущества",21,["Получены","Запрошены","Отказ","Не требуются"]],
  ["condition","Состояние имущества",21,["Исправно","Нужен ремонт","Неизвестно"]],
  ["usage","Использование",21,["Используется","Простаивает","Неизвестно"]]
];
function check(ok,msg,status=400){if(!ok)throw Object.assign(Error(msg),{status});}
function validDate(v){
  check(/^\d{4}-\d\d-\d\d$/.test(v)&&Number.isFinite(Date.parse(v))&&new Date(v).toISOString().slice(0,10)===v&&v>=today(),"Выберите дату не раньше сегодняшней.");
  return v;
}
const activeFields=s=>fields.filter(([id,,min])=>{
  const n=s.rules?.[id]??min;
  return n>0&&s.dpd>=n;
});
const applicable=(s,result)=>activeFields(s).filter(([k])=>result!=="miss"&&!(k==="prospect"&&result==="promise"));
function outcome(f,s){
  if(f.rulesVersion!==undefined&&s.rules)check(String(s.rules.version)===f.rulesVersion,"Правила трекера изменились. Обновите страницу и сверьте ответ.",409);
  const campaign=f.kind==="complete"&&s.jobs?.some(j=>j.id===Number(f.prior)&&j.category==="campaign");
  const choices=campaign?campaignResults:outcomes;
  check(Object.hasOwn(choices,f.result),"Выберите результат.");
  check(!(f.kind==="contact"&&s.overdue&&f.result==="done"),"При открытом долге укажите следующий шаг.");
  const parts=[choices[f.result]];
  if(f.kind==="contact"||f.kind==="promise"){
    check((f.kind==="promise")===(f.result==="promise"),"Проверьте обещание.");
    for(const [k,label,,options] of applicable(s,f.result)){
      check(options.includes(f[k]),"Уточните поле «"+label+"».");
      parts.push(label+" — "+f[k]);
    }
  }else check(f.result!=="promise","Откройте договор для обещания.");
  if(follow[f.result])parts.push(follow[f.result]+" · "+validDate(f.due));
  if(f.note?.trim())parts.push(f.note.trim());
  return parts.join(". ");
}
function start(db){
  db.exec(`CREATE TABLE IF NOT EXISTS task_context(
    event INTEGER PRIMARY KEY REFERENCES work_events, category TEXT, ref TEXT, answers TEXT);
    CREATE INDEX IF NOT EXISTS track_ref ON task_context(category,ref);
    CREATE TABLE IF NOT EXISTS sale_pauses(task INTEGER PRIMARY KEY REFERENCES tasks ON DELETE CASCADE);
    CREATE TABLE IF NOT EXISTS risk_checks(ref TEXT PRIMARY KEY, client INTEGER REFERENCES clients,
      employee INTEGER REFERENCES users, at INTEGER, signal TEXT, result TEXT);`);
}
function after(db,u,type,row,f,s,id){
  const put=(key,category,ref="",answers=null)=>db.prepare("INSERT INTO task_context VALUES(?,?,?,?)").run(key,category,ref,answers);
  if(f.kind==="progress")put(id,f.step);
  if(f.kind==="task"&&f.category==="kpa"){
    check(u.permits("kpa")&&type==="client","Нет полномочий КПА.",403);
    const ref=f.reference?.trim();
    check(ref&&ref.length<=100&&f.due&&f.owner,"Укажите решение, исполнителя и срок.");
    check(!db.prepare("SELECT 1 FROM task_context t JOIN work_events w ON w.id=t.event WHERE category='kpa' AND ref=? AND client_id=? AND note=? AND owner=?").get(ref,row.id,f.note.trim(),+f.owner),"Поручение уже зарегистрировано.",409);
    put(id,"kpa",ref);
  }
  if(!f.result)return;
  const answers=Object.fromEntries(applicable(s,f.result).map(([k])=>[k,f[k]]));
  put(id,f.result,"",JSON.stringify(answers));
  if(follow[f.result]&&!(f.kind==="contact"&&s.dpd>=4&&s.dpd<30&&s.status==="normal"&&!s.open.length)){
    const col=type==="contract"?"contract_id":"client_id";
    const original=s.jobs.find(j=>j.id===Number(f.prior));
    const details=original?.category==="campaign"?JSON.parse(original.answers):null;
    const text=follow[f.result]+(original?" · "+(details?.title||original.note.split(" · ").at(-1)):"");
    const next=db.prepare(`INSERT INTO work_events(${col},kind,note,due,actor,employee,owner,at,token)
      VALUES(?,'task',?,?,?,?,?,?,?)`).run(row.id,text,validDate(f.due),u.actorId,u.id,u.id,Date.now(),randomUUID());
    if(original?.category==="campaign")put(next.lastInsertRowid,"campaign","",original.answers);
    if(original?.category==="kpa")put(next.lastInsertRowid,"kpa",original.ref);
  }
}
function resultFields(s,contact){
  const previous={};
  if(contact)for(const e of [...s.events].reverse())if(e.episode===s.episode&&e.answers)
    Object.assign(previous,JSON.parse(e.answers));
  const options=Object.entries(s.campaign?campaignResults:outcomes).filter(([k])=>(k!=="promise"||contact&&s.available)&&!(contact&&s.overdue&&k==="done"));
  const rules=s.rules||require("./tracker-rules").defaults();
  const dates=require("./tracker-rules").dates(rules);
  return `<input type="hidden" name="rulesVersion" value="${rules.version||0}"><label>Результат<select required name="result" data-outcome data-dates="${esc(JSON.stringify(dates))}"><option value="">Выберите итог</option>${options.map(([k,t])=>`<option value="${k}">${t}</option>`).join("")}</select></label>
  ${contact?activeFields(s).map(([key,title,,values])=>`<label hidden data-when="${key==="prospect"?"docs later review done":"promise docs later review done"}">${title}<select name="${key}" disabled required><option value="">Выберите</option>${values.map(v=>`<option ${previous[key]===v?"selected":""}>${v}</option>`).join("")}</select></label>`).join(""):""}
  <label hidden data-when="promise">Сумма обещания, ₽<input name="amount" inputmode="decimal" disabled required value="${((s.available||0)/100).toFixed(2)}"></label>
  <label hidden data-when="miss docs later review promise"><span data-next>Следующий контакт</span><input type="date" name="due" disabled required min="${today()}" value="${addDays(today(),1)}"></label>
  <label>Комментарий, если нужен<textarea name="note" rows="2" maxlength="400"></textarea></label>`;
}
module.exports={fields,start,after,outcome,follow,validDate,check,resultFields};

const groups={sales:"Продажи",debt:"Сопровождение",risk:"Мониторинг",kpa:"КПА",other:"Поручения"};
const day=d=>d?.split("-").reverse().join(".");
function create(db,work,deals,contracts,tasks,clients,ews){
  const one=(q,...p)=>db.prepare(q).get(...p);
  const all=(q,...p)=>db.prepare(q).all(...p);
  const pause=id=>one("SELECT t.* FROM sale_pauses p JOIN tasks t ON p.task=t.id WHERE deal_id=? AND done_at IS NULL",id);
  function atomic(fn){
    db.exec("BEGIN IMMEDIATE");
    try{const r=fn();db.exec("COMMIT");return r;}catch(e){db.exec("ROLLBACK");throw e;}
  }
  function postpone(u,d,f){
    return atomic(()=>{
      check(d&&u.permits("edit",d)&&u.permits("tasks",d)&&d.owner_id===u.id,"Отложить может ответственный менеджер.",403);
      check(["application","assessment"].includes(d.stage)&&!d.outcome&&!d.archived_at&&!work.outstanding(d.id)&&!pause(d.id)&&!contracts.byDeal(d.id),"Заявка уже отложена или находится на рассмотрении.",409);
      const text=f.next?.trim();
      check(text&&text.length<=240,"Укажите следующее действие.");
      const t=tasks.add(d.id,{due:validDate(f.due),text:"Вернуться к заявке · "+text,assignee_id:u.id},u.id);
      db.prepare("INSERT INTO sale_pauses VALUES(?)").run(t.id);
      deals.note(d.id,u.id,"Отложено до "+day(t.due)+" · "+text);
    });
  }
  function finishDeal(u,t,f,done){
    return atomic(()=>{
      const paused=one("SELECT task FROM sale_pauses WHERE task=?",t.id);
      check(done||!paused,"Для новой паузы откройте заявку.",409);
      if(!!t.done_at===done)return;
      if(f.result){
        check(done&&(!f.assignee||+f.assignee===t.assignee_id),"Исполнитель изменился.",409);
        const note=outcome({...f,kind:"deal"},{rules:u.trackerRules});
        deals.note(t.deal_id,u.id,"Итог · "+t.text+" · "+note);
        if(follow[f.result])tasks.add(t.deal_id,{text:follow[f.result],due:f.due,assignee_id:t.assignee_id},u.id);
      }
      tasks.setDone(t.id,u.id,done);
    });
  }
  function signals(u){
    if(!u.permits("portfolio"))return [];
    const result=[];
    for(const d of deals.list()){
      if(!d.client_code||!d.client_id||!d.owner_id||d.stage!=="monitoring"||d.archived_at||d.outcome||!u.permits("portfolio",d))continue;
      let info;
      try{info=ews.client("demo",d.client_code,{months:2},u);}catch(e){if([403,404].includes(e.status))continue;throw e;}
      const last=info.events.find(e=>e.date.slice(0,7)===info.as_of.slice(0,7));
      const zone=({red:"Красная зона",yellow:"Жёлтая зона"})[info.zone];
      if(!require("./tracker-rules").triggered(u.trackerRules||require("./tracker-rules").defaults(),info.zone,last))continue;
      const ref=[d.client_id,info.as_of,info.zone,last?.type,last?.date].join("/");
      if(one("SELECT 1 FROM risk_checks WHERE ref=?",ref)||result.some(t=>t.ref===ref))continue;
      result.push({ref,job:"risk-"+d.id,kind:"risk",group:"risk",assignee_id:d.owner_id,client:d.client_id,
        text:"Проверить сигнал · "+[zone,last?.type].filter(Boolean).join(" · "),label:d.title,
        href:"/monitoring?deal="+d.id+"#card="+encodeURIComponent(d.client_code),
        details:"Оценка на "+day(info.as_of)+" · "+(info.score??"—")+" баллов. "+info.reasons.map(r=>r.label).join(", ")+". Условные данные."});
    }
    return result;
  }
  function closeSignal(u,f){
    return atomic(()=>{
      const t=signals(u).find(t=>t.ref===f.ref&&t.job===f.job);
      check(t&&(u.full||u.id===t.assignee_id)&&u.permits("tasks",{owner_id:t.assignee_id,stage:"monitoring"}),"Сигнал недоступен или уже проверен.",409);
      const note=f.note?.trim();
      check(note&&note.length<=400,"Укажите вывод по сигналу.");
      const result=outcome({...f,kind:"risk"},{rules:u.trackerRules});
      db.prepare("INSERT INTO risk_checks VALUES(?,?,?,?,?,?)").run(t.ref,t.client,u.id,Date.now(),t.text,result);
      if(follow[f.result])db.prepare(`INSERT INTO work_events(client_id,kind,note,due,actor,employee,owner,at,token)
        VALUES(?,'task',?,?,?,?,?,?,?)`).run(t.client,follow[f.result]+" · "+t.text,f.due,u.actorId,u.id,u.id,Date.now(),randomUUID());
    });
  }
  function enrich(u,list,names){
    const rows=[...list,...signals(u)];
    for(const t of rows){
      if(t.deal_id&&t.canToggle)t.job="sale-"+t.id;
      const ctx=t.job?.startsWith("job-")&&one("SELECT * FROM task_context WHERE event=?",+t.job.slice(4));
      if(ctx?.category==="campaign"){t.group="sales";t.campaign=true;}
      if(ctx?.category==="kpa"){t.group="kpa";t.ref=ctx.ref;t.text="КПА "+ctx.ref+" · "+t.text;}
      t.group??=t.deal_id||t.href?.startsWith("/deals/")?"sales":t.kind==="task"?"other":"debt";
      t.assignee_name??=names.get(t.assignee_id);
      if(t.kind==="promise"&&t.due<today())t.text="Нарушено обещание · "+t.text;
      t.run=!!t.job&&(u.full||u.id===t.assignee_id)&&u.permits("tasks");
      t.late=!!t.due&&t.due<today();
      t.priority=t.late?0:t.kind==="debt"||t.kind==="risk"||t.due===today()?1:t.due?3:2;
    }
    return rows.sort((a,b)=>a.priority-b.priority||(a.due||"").localeCompare(b.due||""));
  }
  function panel(u,t,back){
    if(!t||!t.job||!u.full&&t.assignee_id!==u.id)return "";
    const sale=!!t.deal_id,risk=t.kind==="risk",call=t.job.startsWith("call-");
    const type=sale?"deal":risk?"client":t.href.startsWith("/contracts/")?"contract":"client";
    const id=sale?t.deal_id:risk?t.client:Number(t.href.match(/\d+/)[0]);
    const row=sale?deals.get(id):type==="contract"?contracts.find(id):clients.get(id);
    const client=type==="client"?row:clients.get(row.client_id);
    const s=sale||risk?{}:work.model(u,type,row);
    const prior=t.job.startsWith("job-")?+t.job.slice(4):0;
    if(!sale&&!risk&&!(call?s.actions.includes("contact"):s.actions.includes("complete")&&s.jobs.some(j=>j.id===prior)))return "";
    const url=sale?"/tasks/"+t.id+"/done":risk?"/tasks/signal":"/"+type+"s/"+id+"/work";
    const last=s.events?.find(e=>["contact","promise"].includes(e.kind));
    const checklist=call&&s.dpd>=4;
    const hidden={back,job:t.job,assignee:t.assignee_id,ref:t.ref||"",token:randomUUID(),last:s.events?.[0]?.id||0,version:s.version||0,prior,kind:call?"outcome":"complete"};
    return `<aside class="panel track-panel" id="execute"><a class="ct-back" href="${esc(back)}">← К очереди</a>
      <h2>${esc(t.text)}</h2><a class="ct-back" href="${esc(sale?"/deals/"+id:t.href)}">${esc(t.label||t.deal_title)}</a>
      ${client?.phone?`<p>${esc(client.contact_name||"Контакт")} · ${esc(client.phone)}</p>`:""}
      ${checklist?`<p>Просрочка · ${s.dpd} дн.${last?"<br>Последний контакт · "+esc(last.note):""}</p>`:""}
      ${risk?`<p>${esc(t.details)}</p>`:""}
      <form class="ct-form" method="post" action="${url}" data-draft data-snapshot="${u.id}-${t.job}-${hidden.last}">
      ${Object.entries(hidden).map(([k,v])=>`<input type="hidden" name="${k}" value="${esc(String(v))}">`).join("")}
      ${resultFields(call?s:{campaign:t.campaign,rules:u.trackerRules},call).replace("Комментарий, если нужен",risk?"Вывод по сигналу":"Комментарий, если нужен")}
      <button class="btn primary" data-busy-text="Сохраняю…">Сохранить результат</button></form></aside>`;
  }
  function timeline(u,c){
    const rows=[];
    const append=(ts,who,text,path)=>rows.push({ts,who,text,path});
    const visible=new Set();
    const add=(type,id,path)=>{
      visible.add(type+":"+id);
      for(const e of work.history(type,id)){
        visible.add("job:"+e.id);
        for(const change of e.changes||[])append(change.at,e.name,"Уточнение · "+change.detail+" · "+change.reason,path.split("#")[0]+"#result-"+e.id);
        const title=require("./servicing").titles[e.kind];
        append(e.at,e.name,[title,e.ref?"КПА "+e.ref:"",e.initialRecipient,e.original??e.note,e.amount?require("./servicing").money(e.amount):"",e.due?day(e.due):""].filter(Boolean).join(" · "),path);
      }
    };
    add("client",c.id,"/clients/"+c.id+"#work");
    for(const k of contracts.list(u,c.id)){
      const path="/contracts/"+k.id;
      append(k.created_at,"Договор",k.number+" · "+day(k.signed),path);
      add("contract",k.id,path);
    }
    for(const d of deals.byClient(c.id).filter(u.visible)){
      const path="/deals/"+d.id;
      for(const e of deals.events(d.id))append(e.at,e.user_name,e.text,path);
      add("deal",d.id,path);
    }
    for(const h of all(`SELECT h.items,h.mode,h.at,a.name author,s.name src,r.name dest FROM handovers h
        JOIN users a ON a.id=h.employee JOIN users s ON s.id=h.source JOIN users r ON r.id=h.recipient`)){
      if(!JSON.parse(h.items).some(key=>visible.has(key)))continue;
      const label=({cover:"Замещение",return:"Возврат дел",move:"Передача дел"})[h.mode];
      append(h.at,h.author,label+" · "+h.src+" → "+h.dest,"#history");
    }
    for(const e of all("SELECT i.*,u.name FROM investments i JOIN users u ON u.id=i.employee WHERE i.client=?",c.id))append(e.at,e.name,e.title,"#news-"+e.id);
    if(deals.byClient(c.id).some(d=>u.visible(d)&&u.permits("portfolio",d)))for(const e of all("SELECT r.*,u.name FROM risk_checks r JOIN users u ON u.id=r.employee WHERE r.client=?",c.id))append(e.at,e.name,e.signal+" · "+e.result,"#history");
    return rows.sort((a,b)=>b.ts-a.ts);
  }
  function completed(u){
    const out=[];
    const names=new Map(all("SELECT id,name FROM users").map(x=>[x.id,x.name]));
    for(const k of contracts.all(u)){
      for(const e of work.history("contract",k.id)){
        if(e.prior||!["promise","contact"].includes(e.kind)||!e.category)continue;
        out.push({href:"/contracts/"+k.id+"#work",label:k.name+" · № "+k.number,assignee_name:e.name,
          group:"debt",text:"Контакт по договору",assignee_id:e.employee,employee:e.employee,done_at:e.at,
          result:e.note+(e.amount?" · "+require("./servicing").money(e.amount)+" до "+day(e.due):"")});
      }
    }
    for(const r of all("SELECT r.*,c.name FROM risk_checks r JOIN clients c ON c.id=r.client")){
      if(!deals.byClient(r.client).some(d=>u.permits("portfolio",d)&&u.visible(d)))continue;
      out.push({href:"/clients/"+r.client+"#history",label:r.name,assignee_name:names.get(r.employee),group:"risk",
        text:r.signal,assignee_id:r.employee,employee:r.employee,done_at:r.at,result:r.result});
    }
    return out;
  }
  const isPause=id=>!!one("SELECT 1 FROM sale_pauses WHERE task=?",id);
  return {timeline,enrich,panel,pause,isPause,postpone,finishDeal,closeSignal,completed};
}
module.exports.create=create;
module.exports.groups=groups;
