const {esc}=require("./http");
const {today}=require("./tasks");

function ownership(db,org,deals,contracts){
  db.exec(`CREATE TABLE IF NOT EXISTS client_owners(
    id INTEGER PRIMARY KEY, client INTEGER NOT NULL REFERENCES clients(id),
    manager INTEGER NOT NULL REFERENCES users(id),unit INTEGER NOT NULL REFERENCES org_units(id),
    author INTEGER NOT NULL REFERENCES users(id),actor INTEGER NOT NULL REFERENCES users(id),at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS ownership_history ON client_owners(client,id)`);
  const history=db.prepare(`SELECT o.*,m.name,a.name AS by_name,b.name AS department FROM client_owners o
    JOIN users m ON m.id=o.manager JOIN users a ON a.id=o.author JOIN org_units b ON b.id=o.unit
    WHERE o.client=? ORDER BY o.id DESC`);
  const current=id=>history.get(id);
  const target=id=>({owner_id:id,stage:"application"});
  const manages=(u,id)=>u.full||u.limited&&u.permits("transfer",target(id));
  function allowed(u,c){
    if(!u.full&&(!u.limited||!u.permits("transfer")))return false;
    const prev=current(c.id);
    if(prev)return manages(u,prev.manager);
    return u.full||deals.byClient(c.id).some(d=>u.permits("transfer",d))||
      contracts.list(u,c.id).some(k=>u.permits("transfer",target(k.owner_id)));
  }
  function sees(u,c){
    const a=current(c.id);
    return !!a&&(mine(u,c)||manages(u,a.manager));
  }
  function mine(u,c){
    return u.limited&&u.hasRole("manager")&&u.permits("edit",target(u.id))&&current(c.id)?.manager===u.id;
  }
  function candidates(u,c){
    const prev=current(c.id);
    const rows=db.prepare(`SELECT DISTINCT a.employee AS id,a.unit,m.name,b.name AS department
      FROM assignments a JOIN users m ON m.id=a.employee JOIN org_units b ON b.id=a.unit
      WHERE a.role='manager' AND a.start<=? AND a.end>=? AND m.disabled=0 ORDER BY b.name,m.name`).all(today(),today());
    return rows.filter(a=>{
      if(a.id===prev?.manager||!u.candidate(a.id,"transfer"))return false;
      const person=org.context(a);
      return person.hasRole("manager")&&person.permits("edit",target(a.id));
    });
  }
  function pending(c,prev){
    return !!prev&&!!db.prepare(`SELECT 1 FROM work_events w WHERE client_id=? AND kind='task' AND owner=?
      AND NOT EXISTS(SELECT 1 FROM work_events r WHERE r.prior=w.id)`).get(c.id,prev.manager);
  }
  function model(u,c){
    const log=history.all(c.id),active=log[0],change=allowed(u,c);
    const blocked=change&&pending(c,active);
    const choices=change&&!blocked?candidates(u,c):[];
    if(choices.length){
      const live=deals.list().filter(d=>u.visible(d)&&!d.archived_at&&!d.outcome&&!contracts.byDeal(d.id));
      const counts=db.prepare("SELECT manager,count(*) n FROM client_owners WHERE id IN (SELECT max(id) FROM client_owners GROUP BY client) GROUP BY manager").all();
      for(const a of choices){
        a.clients=counts.find(x=>x.manager===a.id)?.n||0;
        a.deals=live.filter(d=>d.owner_id===a.id).length;
        const jobs=u.inbox.filter(t=>t.assignee_id===a.id);
        a.jobs=jobs.length;
        a.late=jobs.filter(t=>t.due&&t.due<today()).length;
        a.recent=db.prepare("SELECT count(*) n FROM client_owners WHERE manager=? AND at>=? AND id IN (SELECT max(id) FROM client_owners GROUP BY client)").get(a.id,Date.now()-30*86400000).n;
      }
    }
    return {active,change,blocked,choices,log:change?log:[],mine:mine(u,c)};
  }
  function save(u,c,f){
    const fail=(status,message)=>{throw Object.assign(new Error(message),{status});};
    db.exec("BEGIN IMMEDIATE");
    try{
      if(!allowed(u,c))fail(403,"Нет права распределять этого клиента.");
      const prev=current(c.id);
      if(String(prev?.id||0)!==f.version)fail(409,"Закрепление уже изменено. Обновите карточку.");
      const a=candidates(u,c).find(x=>x.id+":"+x.unit===f.manager);
      if(!a)fail(403,"Выберите действующего менеджера своего подразделения.");
      if(pending(c,prev))
        fail(409,"У прежнего менеджера есть открытое поручение по клиенту. Сначала проверьте его выполнение.");
      db.prepare("INSERT INTO client_owners(client,manager,unit,author,actor,at) VALUES(?,?,?,?,?,?)")
        .run(c.id,a.id,a.unit,u.id,u.actorId||u.id,Date.now());
      db.exec("COMMIT");
      return a.name;
    }catch(e){db.exec("ROLLBACK");throw e;}
  }
  return {current,mine,sees,allowed,model,save};
}
function panel(c,m){
  if(!m||!m.active&&!m.change)return "";
  const {active,choices,log}=m;
  return `<section class="panel wide svc client-owner" id="manager"><h2>Клиентский менеджер</h2>
  <p>${active?`<b>${esc(active.name)}</b> · ${esc(active.department)}`:"Клиент не закреплён"} <span class="muted">· учёт в портале</span></p>
  ${m.blocked?'<p>Перед сменой менеджера проверьте <a class="ct-back" href="#work">открытые поручения по клиенту</a>. После их выполнения можно сменить менеджера.</p>':""}
  ${m.change&&(!active||choices.length)?`<details ${active?"":"open"}><summary>${active?"Сменить менеджера":"Выбрать менеджера"}</summary>
  ${choices.length?`<form class="ct-form" method="post" action="/clients/${c.id}/manager">
  <input type="hidden" name="version" value="${active?.id||0}">
  ${choices.map(a=>`<label class="owner-choice"><input type="radio" required name="manager" value="${a.id}:${a.unit}" ${choices.length===1?"checked":""}>
  <span><b>${esc(a.name)}</b> · ${esc(a.department)}<br><span class="owner-load"><span>Клиентов · ${a.clients}</span><span>Сделок · ${a.deals}</span><span>Задач · ${a.jobs}</span><span>Просрочено · ${a.late}</span><span>Закреплено за 30 дней · ${a.recent}</span></span></span></label>`).join("")}
  <span class="muted">Показаны открытые сделки и задачи. Ответственные за них и за договоры сохранятся.</span>
  <button class="btn primary" data-busy-text="Сохраняю…">${active?"Подтвердить смену":"Закрепить клиента"}</button></form>`:"<p>Других доступных менеджеров нет.</p>"}</details>`:""}
  ${active&&m.change?'<a class="ct-back" href="/clients?owner=free">К клиентам без менеджера</a>':""}
  ${log.length?`<details><summary>История закрепления · ${log.length}</summary>${log.map(e=>`<p>${new Date(e.at).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"})} · ${esc(e.by_name)} → ${esc(e.name)} · ${esc(e.department)}</p>`).join("")}</details>`:""}</section>`;
}
module.exports={ownership,panel};
