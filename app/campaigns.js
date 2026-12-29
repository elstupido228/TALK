const {randomUUID}=require("node:crypto");
const {esc}=require("./http");
const {layout}=require("./views");
const {today}=require("./tasks");
const {labels}=require("./commercial");
const date=d=>d.split("-").reverse().join(".");
const allowed=u=>u.full||u.limited&&u.permits("tasks")&&["director","sales","head"].some(u.hasRole);
function check(ok,message,status=400){
  if(!ok)throw Object.assign(Error(message),{status});
}
function store(db,org,accessible,selection){
  function candidates(u,url){
    const people=new Map();
    function manager(id){
      if(!people.has(id)){
        const account=db.prepare("SELECT id,name FROM users WHERE id=? AND disabled=0").get(id);
        const actor=account&&org.context(account);
        people.set(id,actor?.hasRole("manager")&&actor.permits("tasks")?actor:null);
      }
      return people.get(id);
    }
    return selection(u,url).clients.map(c=>{
      const ids=new Set(c.deals.filter(d=>!d.archived_at&&!d.outcome&&!d.signed&&d.owner_id&&manager(d.owner_id)).map(d=>d.owner_id));
      const id=c.manager?.manager||(!c.manager&&ids.size===1?[...ids][0]:null);
      const person=id&&manager(id);
      const problem=["blocked","review"].includes(c.key)?labels[c.key]:
        !id?"Нужно закрепить менеджера":!person||!u.candidate(id,"tasks")||!accessible(person,c)?"Нет доступа для назначения":"";
      return {...c,problem,person,stamp:[id,c.manager?.id||0,c.key].join("-")};
    });
  }
  // Одна строка на клиента, даже если понадобились несколько попыток.
  function reports(u){
    const events=db.prepare(`SELECT t.id,t.client_id,t.owner,t.note,t.due,t.employee,t.at,tc.answers,
      c.name,m.name AS manager,${require("./corrections").resultSQL} AS result,r.at AS finished,rc.category AS outcome
      FROM task_context tc JOIN work_events t ON t.id=tc.event JOIN clients c ON c.id=t.client_id
      JOIN users m ON m.id=t.owner LEFT JOIN work_events r ON r.prior=t.id
      LEFT JOIN task_context rc ON rc.event=r.id WHERE tc.category='campaign' ORDER BY t.id`).all();
    const groups=new Map();
    for(const e of events){
      const {batch}=JSON.parse(e.answers);
      if(!accessible(u,{id:e.client_id})||!u.candidate(e.owner,"tasks"))continue;
      if(!groups.has(batch))groups.set(batch,{batch,title:e.note,author:e.employee,due:e.due,clients:new Map()});
      const g=groups.get(batch),prev=g.clients.get(e.client_id);
      g.clients.set(e.client_id,{...e,lastResult:e.result||prev?.lastResult});
    }
    return [...groups.values()].reverse();
  }
  function launch(u,url,f){
    check(allowed(u),"Недостаточно прав.",403);
    const note=(f.note||"").trim(),batch=f.batch;
    check(/^[a-f0-9-]{36}$/.test(batch||"")&&note&&note.length<=400,"Укажите поручение до 400 знаков.");
    require("./tracker").validDate(f.due);
    const selected=Object.keys(f).filter(k=>/^client[1-9]\d*$/.test(k));
    check(selected.length,"Выберите хотя бы одного клиента.");
    db.exec("BEGIN IMMEDIATE");
    try{
      const history=reports(u);
      const existing=db.prepare("SELECT employee FROM work_events WHERE token=? AND actor=?").get(batch,u.actorId);
      if(existing){
        check(existing.employee===u.id&&history.some(g=>g.batch===batch),"Обновите страницу.",409);
        db.exec("COMMIT");return batch;
      }
      const rows=new Map(candidates(u,url).map(c=>["client"+c.id,c]));
      const add=db.prepare(`INSERT INTO work_events(client_id,kind,note,due,actor,employee,owner,at,token)
        VALUES(?,'task',?,?,?,?,?,?,?)`);
      const tag=db.prepare("INSERT INTO task_context VALUES(?,'campaign','',?)");
      for(const [i,key] of selected.entries()){
        const c=rows.get(key);
        check(c&&!c.problem&&c.stamp===f[key],"Состав или назначение изменились. Проверьте выбор. Задачи не созданы.",409);
        check(!history.some(g=>g.title.toLowerCase()===note.toLowerCase()&&g.clients.has(c.id)&&!g.clients.get(c.id).finished),
          "Уже есть открытое поручение с этим текстом для "+c.name+". Задачи не созданы.",409);
        const r=add.run(c.id,note,f.due,u.actorId,u.id,c.person.id,Date.now(),i?randomUUID():batch);
        tag.run(r.lastInsertRowid,JSON.stringify({batch,title:note}));
      }
      db.exec("COMMIT");return batch;
    }catch(e){db.exec("ROLLBACK");throw e;}
  }
  function page(u,url,f={},error=""){
    const rows=candidates(u,url),ready=rows.filter(c=>!c.problem),skipped=rows.filter(c=>c.problem);
    const groups=reports(u),selected=url.searchParams.get("batch");
    const back="/clients"+query(url);
    const show=c=>`<label class="batch-item"><input type="checkbox" name="client${c.id}" value="${c.stamp}" ${f["client"+c.id]===c.stamp?"checked":""}>
      <span><b>${esc(c.name)}</b><small>${esc(c.inn||"ИНН не указан")} · ${labels[c.key]}</small></span>
      <span>${esc(c.person.name)}<small>${c.manager?"Закрепление":"По сделке"}</small></span></label>`;
    return layout({user:u,active:"clients",title:"Групповые задачи",body:`<div class="batch">
      <a class="ct-back" href="${esc(back)}">← К списку клиентов</a>
      <div class="head-row"><h1>Групповые задачи</h1>${groups.length?'<a class="btn" href="#results">Результаты</a>':""}</div>
      ${error?`<p class="ferr" role="alert">${esc(error)}</p>`:""}
      <details class="panel" ${selected&&!error?"":"open"}><summary>Новое поручение · доступно ${ready.length} из ${rows.length}</summary>
      ${ready.length?`<form class="ct-form" method="post" action="/campaigns${esc(query(url))}" data-batch>
        <input type="hidden" name="batch" value="${randomUUID()}">
        <label>Что сделать<input name="note" required maxlength="400" value="${esc(f.note||"")}" placeholder="Обсудить с клиентом новый продукт"></label>
        <label>Срок контакта<input name="due" required type="date" min="${today()}" value="${esc(f.due||"")}"></label>
        <label class="batch-all" hidden><input type="checkbox" data-all> Выбрать всех доступных</label>
        <div>${ready.map(show).join("")}</div>
        <button class="btn primary" data-confirm="Поставить задачи выбранным менеджерам?">Поставить задачи</button>
      </form>`:"<p>Нет доступных получателей. Проверьте отбор и закрепление клиентов.</p>"}
      ${skipped.length?`<details><summary>Не включены · ${skipped.length}</summary>${skipped.map(c=>`<p><a href="/clients/${c.id}#${["review","blocked"].includes(c.key)?"commercial":"manager"}">${esc(c.name)}</a> · ${c.problem}</p>`).join("")}</details>`:""}
      </details>
      <section id="results"><h2>Результаты</h2>${groups.map(g=>{
        const clients=[...g.clients.values()],done=clients.filter(c=>c.finished).length;
        const interest=clients.filter(c=>c.outcome==="interest").length;
        const late=clients.filter(c=>!c.finished&&c.due<today()).length;
        return `<details class="panel" id="g-${g.batch}" ${selected===g.batch?"open":""}>
          <summary>${esc(g.title)} · до ${date(g.due)}<small>Завершено ${done} из ${clients.length} · есть интерес ${interest} · просрочено ${late}</small></summary>
          ${clients.map(c=>`<div class="batch-report"><a href="/clients/${c.client_id}#history">${esc(c.name)}</a> · ${esc(c.manager)}
            <p>${c.finished?"Завершено":(c.due<today()?"Просрочено":c.lastResult?"Повторный контакт":"В работе")+" · до "+date(c.due)}</p>
            ${c.lastResult?esc(c.lastResult.replace(/\. (Повторить звонок|Связаться повторно) · \d{4}-\d\d-\d\d/,"")):""}</div>`).join("")}</details>`;
      }).join("")||"<p>Здесь появятся результаты по выбранным клиентам.</p>"}</section></div>`});
  }
  return {page,launch};
}
function query(url){
  const q=new URLSearchParams();
  for(const k of ["q","profile","owner"])if(url.searchParams.get(k))q.set(k,url.searchParams.get(k));
  return q.size?"?"+q:"";
}
module.exports={store,allowed,query};
