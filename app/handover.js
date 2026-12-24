const {createHash}=require("node:crypto");
const {esc}=require("./http");
const {roles}=require("./organization");
const {layout}=require("./views");
const UW=require("./underwriting");

function handover(db,org,deals,contracts,work){
  db.exec(`CREATE TABLE IF NOT EXISTS handovers(
    id INTEGER PRIMARY KEY, source INTEGER, recipient INTEGER, role TEXT, items TEXT,
    mode TEXT, original INTEGER UNIQUE REFERENCES handovers, actor INTEGER, employee INTEGER, at INTEGER)`);
  const all=(sql,...args)=>db.prepare(sql).all(...args);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const allowed=u=>(u.full||u.limited)&&u.permits("transfer");
  function model(u,key){
    const scope=id=>u.permits("transfer",{owner_id:id,stage:"monitoring"});
    const active=org.active();
    const staff=all(`SELECT DISTINCT a.employee id,a.role,m.name,s.unit,b.name department
      FROM assignments a JOIN users m ON m.id=a.employee JOIN staff s ON s.id=m.id JOIN org_units b ON s.unit=b.id
      WHERE a.role IN ('manager','monitor','spa','analyst') AND a.start<=? ORDER BY m.name`,org.day())
      .filter(p=>scope(p.id));
    for(const p of staff){
      const ctx=org.context(p);
      p.key=p.id+"-"+p.role;
      p.ok=active.some(a=>a.employee===p.id&&a.role===p.role&&a.unit===p.unit)&&ctx.hasRole(p.role)&&
        ctx.permits(p.role==="analyst"?"review":"tasks",{owner_id:p.id,stage:"monitoring"})&&
        (p.role!=="manager"||ctx.permits("edit",{owner_id:p.id,stage:"application"}))&&
        (p.role!=="monitor"||ctx.permits("portfolio",{owner_id:p.id,stage:"monitoring"}));
    }
    const log=all("SELECT * FROM handovers ORDER BY id DESC");
    const visible=log.filter(a=>scope(a.source)&&scope(a.recipient));
    const temp=visible.filter(a=>a.mode==="cover"&&!log.some(b=>b.original===a.id));
    const back=temp.find(a=>"back-"+a.id===key);
    const from=staff.find(p=>p.key===(back?back.recipient+"-"+back.role:key));
    const choices=staff.filter(p=>p.ok&&p.role===from?.role&&p.id!==from.id&&(!back||p.id===back.source));
    const items=[];
    const prior=back&&JSON.parse(back.items);
    const add=(type,id,label,stamp=0,attached=false)=>{
      const k=type+":"+id;
      if(back&&!attached&&(!prior.includes(k)||log.some(a=>a.id>back.id&&JSON.parse(a.items).includes(k))))return;
      items.push({type,id,label,k,stamp});
      return true;
    };
    if(from){
      const id=from.id,role=from.role;
      const clients=new Set(),accounts=new Set();
      if(role==="manager")for(const c of all(`SELECT o.*,c.name FROM client_owners o JOIN clients c ON c.id=o.client
        WHERE manager=? AND o.id IN (SELECT max(id) FROM client_owners GROUP BY client)`,id)){
        if(add("client",c.client,"Клиент · "+c.name,c.id))clients.add(c.client);
      }
      for(const d of deals.list()){
        if(d.archived_at||d.outcome||contracts.byDeal(d.id)||!u.permits("transfer",d))continue;
        const last=work.history("deal",d.id)[0];
        if(role==="analyst"&&UW.pending(last)&&last.owner===id)add("job",last.id,"Заключение · "+d.title);
        if(d.owner_id!==id||role!=="manager")continue;
        if(!add("deal",d.id,"Заявка · "+d.title,last?.id))continue;
        clients.add(d.client_id);
        for(const t of all("SELECT * FROM tasks WHERE done_at IS NULL AND deal_id=? AND assignee_id=?",d.id,id))
          add("task",t.id,"Задача · "+t.text,0,true);
      }
      for(const c of contracts.all(u)){
        const events=work.history("contract",c.id);
        const route=events.find(e=>["refer","accept","return","cancelReferral"].includes(e.kind));
        if(role==="spa"&&route?.kind==="refer"&&route.owner===id)add("job",route.id,"Приём в СПА · "+c.number);
        const service=route?.kind==="accept"?"spa":(events.some(e=>["assign","return","refer"].includes(e.kind))||!c.deal_id&&staff.some(p=>p.id===id&&p.role==="monitor"))?"monitor":"manager";
        if(c.owner_id!==id||service!==role)continue;
        if(!add("contract",c.id,"Договор · "+c.number+" · "+c.name,events[0]?.id))continue;
        accounts.add(c.id);clients.add(c.client_id);
      }
      for(const j of all(`SELECT * FROM work_events w WHERE kind='task' AND owner=?
        AND NOT EXISTS(SELECT 1 FROM work_events r WHERE r.prior=w.id)`,id)){
        if(accounts.has(j.contract_id)||clients.has(j.client_id))add("job",j.id,"Поручение · "+j.note,0,true);
      }
    }
    const version=createHash("sha256").update(JSON.stringify([key,items,choices,log[0]?.id])).digest("hex");
    return {staff,visible,temp,from,back,choices,items,version};
  }
  function apply(u,f){
    db.exec("BEGIN IMMEDIATE");
    try{
      const {from,back,choices,items,version}=model(u,f.key);
      const to=choices.find(p=>String(p.id)===f.to);
      const mode=back?"return":f.mode;
      if(!allowed(u)||!from||(!to&&items.length)||(!back&&(!items.length||!["cover","move"].includes(mode)))||version!==f.version)
        throw Object.assign(Error("Состав дел или права изменились. Проверьте передачу заново."),{status:409});
      for(const {type,id} of items){
        if(type==="client")run("INSERT INTO client_owners(client,manager,unit,author,actor,at) VALUES(?,?,?,?,?,?)",id,to.id,to.unit,u.id,u.actorId,Date.now());
        if(type==="deal"){
          run("INSERT OR REPLACE INTO deal_units VALUES(?,?)",id,to.unit);
          deals.setOwner(id,to.id,u.actorId,from.name,to.name);
        }
        if(type==="contract")run("UPDATE contracts SET owner_id=? WHERE id=?",to.id,id);
        if(type==="task")run("UPDATE tasks SET assignee_id=? WHERE id=?",to.id,id);
        if(type==="job")run("UPDATE work_events SET owner=? WHERE id=?",to.id,id);
      }
      run("INSERT INTO handovers(source,recipient,role,items,mode,original,actor,employee,at) VALUES(?,?,?,?,?,?,?,?,?)",
        from.id,to?.id||back.source,from.role,JSON.stringify(items.map(i=>i.k)),mode,back?.id||null,u.actorId,u.id,Date.now());
      db.exec("COMMIT");
      return items.length?"Передано дел · "+items.length+" · "+to.name:"Замещение завершено";
    }catch(e){db.exec("ROLLBACK");throw e;}
  }
  return {model,allowed,apply};
}
function page(user,key,{staff,visible,temp,from,back,choices,items,version}){
  const name=id=>esc(staff.find(p=>p.id===id)?.name||"Сотрудник");
  const person=p=>esc(p.name+" · "+p.department);
  return layout({title:"Передача дел",user,body:`<div class="handover ct-page"><h1>Передача дел</h1>
    ${temp.length?`<section class="panel"><h2>Временное замещение</h2>${temp.map(t=>`<p>${name(t.source)} → ${name(t.recipient)} · ${roles[t.role][0]} <a class="ct-back" href="/handover?key=back-${t.id}">Проверить возврат</a></p>`).join("")}</section>`:""}
    ${from?`<section class="panel"><a class="ct-back" href="/handover">Все сотрудники</a>
      <h2>${back?"Возврат дел":person(from)} · ${items.length}</h2>
      <p>${back?"Оставшиеся дела и открытые поручения по ним, включая новые.":"Передаются текущие дела и связанные открытые поручения. История продаж и полномочия сохранятся."}</p>
      ${items.length?`<details ${items.length<=5?"open":""}><summary>Состав передачи</summary>${items.map(i=>`<p>${esc(i.label)}</p>`).join("")}</details>`:""}
      ${items.length&&!choices.length?"<p>Нет доступного получателя с нужными правами. Проверьте назначения у администратора.</p>":items.length||back?`<form class="ct-form" method="post" action="/handover">
      <input type="hidden" name="key" value="${esc(key)}"><input type="hidden" name="version" value="${version}">
      ${items.length?choices.length===1?`<input type="hidden" name="to" value="${choices[0].id}"><b>Получатель · ${person(choices[0])}</b>`:`<label>Получатель<select name="to" required><option value="">Выберите сотрудника</option>${choices.map(p=>`<option value="${p.id}">${person(p)}</option>`).join("")}</select></label>`:""}
      ${back?"":`<label>Способ передачи<select name="mode"><option value="cover">Временно, до ручного возврата</option><option value="move">На постоянной основе</option></select></label>`}
      <button class="btn primary" data-busy-text="Передаю…">${back?items.length?"Вернуть дела":"Завершить замещение":"Передать дела"}</button></form>`:"<p>Открытых дел для передачи нет.</p>"}</section>`:
    `<section class="panel"><h2>Чьи дела передать</h2>${staff.map(p=>`<a class="case-row" href="/handover?key=${p.key}"><b>${person(p)}</b><span>${roles[p.role][0]}${p.ok?"":" · нет полномочий"}</span></a>`).join("")||"Нет доступных сотрудников."}</section>`}
    ${visible.length?`<details class="panel"><summary>История передач</summary>${visible.map(t=>`<p>${new Date(t.at).toLocaleDateString("ru-RU")} · ${({cover:"Замещение",return:"Возврат",move:"Передача"})[t.mode]} · ${name(t.source)} → ${name(t.recipient)} · дел ${JSON.parse(t.items).length}</p>`).join("")}</details>`:""}</div>`});
}
module.exports={handover,page};
