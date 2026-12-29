const plan=require("./review-plan");
const approval=require("./approval");
const UW=require("./underwriting");
const {today}=require("./tasks");

const money=n=>new Intl.NumberFormat("ru-RU",{style:"currency",currency:"RUB"}).format(n/100);
const date=d=>d?.split("-").reverse().join(".");
function check(ok,msg,status=400){if(!ok)throw Object.assign(new Error(msg),{status});}
function due(day){
  check(/^\d{4}-\d\d-\d\d$/.test(day)&&Number.isFinite(Date.parse(day))&&new Date(day).toISOString().slice(0,10)===day&&day>=today(),"Выберите сегодняшнюю или будущую дату.");
  return day;
}
function cents(s){
  const v=String(s||"").replace(",",".");
  check(/^\d{1,12}(\.\d{1,2})?$/.test(v)&&Number(v)>0,"Укажите сумму в рублях с точностью до копейки.");
  return Math.round(Number(v)*100);
}
// Поступления учитываются один раз, в порядке регистрации обещаний.
// paid — накопленная оплата при записи. Смена даты старейшего долга не обнуляет остаток.
function allocate(events,paid){
  let end=0;
  return events.filter(e=>e.kind==="promise").reverse().map(e=>{
    end=Math.max(e.paid,end)+e.amount;
    return {...e,left:Math.min(e.amount,Math.max(0,end-paid))};
  });
}
const spa=require("./spa-progress");
const titles={reschedule:"Новый график",progress:"Результат СПА",cancelReferral:"Направление в СПА снято автоматически",...approval.titles,reply:"Ответ менеджера",withdraw:"Запрос отозван",ack:"Заключение рассмотрено",request:"Запрос заключения",task:"Поручение",complete:"Выполнено",contact:"Контакт",promise:"Обещание оплаты",refer:"Направлен в СПА",accept:"Принят в СПА",return:"Возвращён в сопровождение",review:"Заключение",clarify:"Требуется уточнение",assign:"Передан в мониторинг"};
const subject={client:"client_id",contract:"contract_id",deal:"deal_id"};
function servicing(db,contracts,ledger,org,deals,clientVisible){
  db.exec(`CREATE TABLE IF NOT EXISTS work_events(
    id INTEGER PRIMARY KEY, client_id INTEGER REFERENCES clients, contract_id INTEGER REFERENCES contracts, deal_id INTEGER REFERENCES deals,
    kind TEXT NOT NULL, note TEXT NOT NULL, due TEXT, amount INTEGER, paid INTEGER, episode TEXT,
    actor INTEGER NOT NULL REFERENCES users, employee INTEGER NOT NULL REFERENCES users, owner INTEGER REFERENCES users, previous_owner INTEGER REFERENCES users,
    at INTEGER NOT NULL, prior INTEGER REFERENCES work_events, token TEXT NOT NULL, UNIQUE(actor,token), CHECK((client_id IS NOT NULL)+(contract_id IS NOT NULL)+(deal_id IS NOT NULL)=1)
  );
  CREATE TABLE IF NOT EXISTS review_details(
    event_id INTEGER PRIMARY KEY REFERENCES work_events(id), recommendation TEXT, conditions TEXT,
    evidence TEXT NOT NULL, revision TEXT NOT NULL
  );
  CREATE INDEX IF NOT EXISTS work_by_contract ON work_events(contract_id,id);
  CREATE INDEX IF NOT EXISTS work_by_client ON work_events(client_id,id);
  CREATE INDEX IF NOT EXISTS work_by_deal ON work_events(deal_id,id);`);
  approval.init(db);plan.init(db);
  const tracker=require("./tracker");tracker.start(db);
  const all=(sql,...p)=>db.prepare(sql).all(...p);
  const get=(sql,...p)=>db.prepare(sql).get(...p);
  const corrections=require("./corrections");
  corrections.init(db);
  const history=(type,id)=>corrections.decorate(db,all(`SELECT w.*,(SELECT first.name FROM handovers h JOIN users first ON first.id=h.source
    JOIN json_each(h.items) item WHERE item.value='job:'||w.id ORDER BY h.id LIMIT 1) AS initialRecipient,tc.category,tc.ref,tc.answers,u.name,r.name AS recipient,v.recommendation,v.conditions,v.evidence,v.revision,p.department,p.result,p.authority,p.reference,p.decided,p.review_id FROM work_events w LEFT JOIN task_context tc ON tc.event=w.id LEFT JOIN approval_details p ON p.event_id=w.id LEFT JOIN review_details v ON v.event_id=w.id JOIN users u ON u.id=w.employee LEFT JOIN users r ON r.id=w.owner WHERE w.${subject[type]}=? ORDER BY w.id DESC`,id));
  const people=role=>all("SELECT DISTINCT u.id,u.name FROM assignments a JOIN users u ON u.id=a.employee WHERE a.role=? AND a.start<=? AND a.end>=? AND u.disabled=0 ORDER BY u.name",role,today(),today()).filter(a=>{
    const recipient=org.context(a),target={owner_id:a.id,stage:"monitoring"};
    return recipient.permits(role==="analyst"?"review":"tasks",target) &&
      (role!=="monitor"||recipient.hasRole(role)&&recipient.permits("portfolio",target));
  });
  // В одной транзакции со снимком. Старое направление не возобновляется при новом долге.
  ledger?.setSnapshotHook?.((row,u,l)=>{
    if(l.dpd>=30)return;
    const last=get("SELECT id,kind FROM work_events WHERE contract_id=? AND kind IN ('refer','accept','return','cancelReferral') ORDER BY id DESC LIMIT 1",row.id);
    if(last?.kind!=="refer")return;
    const reason=l.overdue?"Просрочка менее 30 дней · "+l.dpd+" дн.":"Просрочка погашена до приёма";
    db.prepare(`INSERT INTO work_events(contract_id,kind,note,actor,employee,owner,at,prior,token)
      VALUES(?,'cancelReferral',?,?,?,?,?,?,?)`).run(row.id,reason,u.actorId||u.id,u.id,row.owner_id,Date.now(),last.id,require("node:crypto").randomUUID());
  });
  contracts?.setPending((u,c)=>{
    const event=get("SELECT kind,owner FROM work_events WHERE contract_id=? AND kind IN ('refer','accept','return','cancelReferral') ORDER BY id DESC LIMIT 1",c.id);
    if(event?.kind==="refer"&&ledger.read(c,undefined,true).dpd>=30)return u.hasRole("spa")&&event.owner===u.id;
    if(!u.hasRole("manager")||!c.deal_id||event?.kind==="accept")return false;
    const s=state(u,"contract",c,ledger.read(c,undefined,true));
    return s.needs&&s.caller===u.id;
  });
  function state(u,type,row,l){
    const events=history(type,row.id);
    const services=type==="deal"?plan.read(db,events):[];
    const route=events.find(e=>["refer","accept","return","cancelReferral"].includes(e.kind));
    const status=route?.kind==="refer"&&l?.dpd>=30?"pending":route?.kind==="accept"?"accepted":"normal";
    const contract=type==="contract";
    const assigned=contract&&events.some(e=>e.kind==="assign");
    const start=contract&&!!row.deal_id&&!assigned&&!route&&approval.managed(u);
    const target=contract?{owner_id:row.owner_id,stage:"monitoring"}:row;
    const canTask=type==="client"?u.permits("tasks"):u.permits("tasks",target);
    const owner=contract?get("SELECT name FROM users WHERE id=?",row.owner_id)?.name:null;
    const episode=l?.oldest;
    const contact=events.find(e=>["contact","promise"].includes(e.kind)&&e.episode===episode);
    const promises=contract?allocate(events,l.paid||0):[];
    const open=promises.filter(p=>p.left);
    const available=Math.max(0,(l?.overdue||0)-open.reduce((n,p)=>n+p.left,0));
    const needs=contract && l.dpd>=4 && l.dpd<30 && (!contact||tracker.follow[contact.category]) && !open.length && status==="normal";
    // Сопровождение передано, но первый контакт остаётся за действующим менеджером сделки.
    let caller=row.owner_id;
    if(needs&&assigned&&row.deal_id){
      const manager=get("SELECT u.id FROM users u JOIN deals d ON d.owner_id=u.id WHERE d.id=? AND u.disabled=0",row.deal_id);
      const staff=manager&&org.context(manager);
      if(staff?.hasRole("manager")&&staff.permits("tasks",{owner_id:manager.id,stage:"monitoring"}))caller=manager.id;
    }
    const jobs=events.filter(e=>e.kind==="task"&&!events.some(t=>t.prior===e.id));
    const actions=[];
    if(type==="deal"){
      if(!row.archived_at&&!row.outcome&&!contracts.byDeal(row.id)&&(UW.stages.includes(row.stage)||row.stage==="contract")){
        const last=events[0],editable=u.permits("edit",row);
        const current=approval.options(u,row,events);
        if(current&&approval.active(last)&&services.length){
          const pending=services.filter(r=>!r.done);
          if(pending.some(r=>u.full||r.reviewer===u.id&&u.hasRole("analyst")&&u.permits("review")))actions.push("opinion");
          if(!pending.length&&current.includes("ready"))actions.push("ready");
          if(current.includes("revise"))actions.push("revise");
        }else if(current)actions.push(...current);
        else if(editable){
          if(UW.blocked(last)){
            if(last.kind==="clarify")actions.push("reply");
            actions.push("withdraw");
          }else{
            if(approval.managed(u)&&["review","ack"].includes(last?.kind)&&approval.review(events)?.revision)actions.push("route");
            if(last?.kind==="review")actions.push("ack");
            actions.push("request");
          }
        }
        const analyst=u.hasRole("analyst")&&u.permits("review");
        if(!current&&UW.pending(last)&&(u.full||analyst&&last.owner===u.id))actions.push("review","clarify");
        else if(!last&&analyst&&row.owner_id===u.id&&u.permits("review",row))actions.push("review");
      }
    }else if(contract){
      if(status==="pending"){
        if(u.full||u.id===route.owner && u.hasRole("spa") && u.permits("tasks"))actions.push("accept");
      }else{
        if(status==="accepted"&&l.overdue&&l.version&&(u.full||u.id===row.owner_id&&u.hasRole("spa")&&canTask))actions.push("progress");
        if(status==="accepted" && l.version && !l.overdue && (u.full||u.hasRole("spa")&&canTask))actions.push("return");
        if(start&&canTask&&(u.full||u.hasRole("manager")&&u.permits("edit",target)))actions.push("assign");
        else if(status==="normal"&&l.dpd>=30&&canTask){
          if(u.full||u.hasRole("monitor")&&u.permits("portfolio",target))actions.push("refer");
          else if(!assigned&&u.hasRole("manager"))actions.push("assign");
        }
        if(canTask||needs&&caller===u.id&&u.hasRole("manager")&&u.permits("tasks"))actions.push("contact",...(available?["promise"]:[]));
      }
    }
    if(canTask&&type!=="deal")actions.push("task");
    if(canTask&&jobs.some(j=>u.full||j.owner===u.id))actions.push("complete");
    const monitors=actions.includes("return")?people("monitor").filter(a=>a.id!==row.owner_id):[];
    const recipient=monitors.find(a=>a.id===route?.previous_owner)?.name;
    const rescheduled=contract&&route?.kind==="accept"&&events.some(e=>e.id>route.id&&e.kind==="reschedule");
    return {rules:u.trackerRules,rescheduled,progress:contract?spa.current(events,route):null,services,monitors,events,status,route,owner,caller,start,assigned,next:l?.next,contact,open,available,needs,recipient,overdue:l?.overdue,dpd:l?.dpd,jobs,actions,episode,version:l?.version||0};
  }
  function record(u,type,row,f,basis){
    if(type!=="client"||f.category!=="kpa"||f.kind!=="task"||!f.batch)return single(u,type,row,f,basis);
    check(/^(?:[1-9]|1[0-2])$/.test(f.batch),"От 1 до 12 поручений.");
    check(/^[\w-]{16,50}$/.test(f.token||""),"Обновите страницу.");
    db.exec("BEGIN IMMEDIATE");
    try{
      if(!get("SELECT id FROM work_events WHERE actor=? AND token=?",u.actorId,f.token)){
        for(let i=0;i<Number(f.batch);i++){
          const suffix=i||"";
          single(u,type,row,{kind:"task",category:"kpa",reference:f.reference,version:f.version,
            last:i?String(history(type,row.id)[0].id):f.last,token:i?f.token+"-"+i:f.token,
            owner:f["owner"+suffix],note:f["note"+suffix],due:f["due"+suffix]},null,true);
        }
      }
      db.exec("COMMIT");
    }catch(e){db.exec("ROLLBACK");throw e;}
  }
  function single(u,type,row,f,basis,batch=false){
    if(!batch)db.exec("BEGIN IMMEDIATE");
    try{
      check(/^[\w-]{16,64}$/.test(f.token||""),"Обновите страницу.");
      if(get("SELECT id FROM work_events WHERE actor=? AND token=?",u.actorId,f.token)){check(!batch,"Повторная отправка.",409);db.exec("COMMIT");return;}
      const l=type==="contract"?ledger.read(row,undefined,true):null;
      const s=state(u,type,row,l);
      if(f.kind==="outcome"){
        check(type==="contract"&&f.result,"Выберите результат.");
        f.kind=f.result==="promise"?"promise":"contact";
      }
      const kind=f.kind;
      if(type!=="deal"&&f.result)check(["contact","promise","complete"].includes(kind),"Неверный тип результата.");
      const note=kind==="progress"?spa.note(f):type!=="deal"&&f.result?tracker.outcome(f,s):(f.note||"").trim();
      check(String(s.events[0]?.id||0)===f.last && String(s.version)===f.version,"Данные изменились. Обновите карточку и сверьте результат.",409);
      check(s.actions.includes(kind),"Действие недоступно.",403);
      check(note.length<=1000 && (note||kind==="promise"||kind==="assign"&&s.start||["return","accept","ack","request","route","opinion","ready","approved","handoff"].includes(kind)),"Укажите результат или основание, до 1000 знаков.");
      let deadline=null,amount=null,prior=null,owner=u.id;
      if(type==="deal"&&["request","clarify","route"].includes(kind)&&f.due)deadline=due(f.due);
      if(kind==="opinion"&&s.services.length)check(s.services.some(r=>!r.done&&r.department===f.department&&(u.full||r.reviewer===u.id)),"Проверьте назначение службы.",403);
      if(kind==="progress")deadline=due(f.due);
      if(kind==="task"&&f.owner&&Number(f.owner)!==u.id){
        owner=Number(f.owner);
        check(recipients(u,type,row).some(a=>a.id===owner),"Сотрудник недоступен для этой задачи. Обновите карточку.",403);
      }
      if((kind==="task"&&f.due)||kind==="promise"||type!=="deal"&&tracker.follow[f.result])deadline=due(f.due);
      if(kind==="promise"){amount=cents(f.amount);check(amount<=s.available,"С учётом других обещаний доступно "+money(s.available)+".");}
      if(kind==="complete"||(["contact","promise"].includes(kind)&&Number(f.prior))){
        check(s.jobs.some(j=>j.id===Number(f.prior) && (u.full||j.owner===u.id)),"Поручение уже закрыто или недоступно.",409);
        prior=Number(f.prior);
      }
      if(kind==="request"||kind==="refer"||kind==="assign"){
        owner=Number(f.owner);
        check((kind!=="assign"||owner!==row.owner_id)&&people(kind==="request"?"analyst":kind==="assign"?"monitor":"spa").some(a=>a.id===owner),"Выберите сотрудника.");
      }
      let details;
      if(type==="deal"){
        const last=s.events[0];
        if(Object.hasOwn(approval.titles,kind)){
          details=approval.apply(deals,u,row,s,f,basis,people);
          owner=details.owner;
        }
        prior=last?.id||null;
        if(kind==="reply"){
          owner=get("SELECT owner FROM work_events WHERE id=?",last.prior)?.owner||last.employee;
          check(people("analyst").some(a=>a.id===owner),"Андеррайтер недоступен. Отзовите запрос и выберите другого сотрудника.",409);
        }
        if(kind==="review"||kind==="clarify"){
          check(basis&&basis.revision===f.revision,"Изменились условия, проверка или документы. Обновите заявку и сверьте материалы.",409);
          owner=row.owner_id||last?.employee||u.id;
        }
        if(kind==="review"){
          check(Object.hasOwn(UW.decisions,f.recommendation),"Выберите рекомендацию.");
          if(f.recommendation==="conditional")check(f.conditions?.trim()&&f.conditions.length<=1000,"Укажите условия, до 1000 знаков.");
        }
      }
      if(kind==="accept"){owner=s.route.owner;prior=s.route.id;}
      if(kind==="return"){
        owner=s.recipient?s.route.previous_owner:Number(f.owner);
        check(s.monitors.some(a=>a.id===owner),"Выберите действующего специалиста мониторинга.",409);
        prior=s.route.id;
      }
      if(["assign","accept","return"].includes(kind)){
        db.prepare("UPDATE work_events SET owner=? WHERE contract_id=? AND kind='task' AND owner=? AND NOT EXISTS(SELECT 1 FROM work_events result WHERE result.prior=work_events.id)").run(owner,row.id,row.owner_id);
        check(db.prepare("UPDATE contracts SET owner_id=? WHERE id=? AND owner_id=?").run(owner,row.id,row.owner_id).changes===1,"Владелец изменился.",409);
      }
      const inserted=db.prepare(`INSERT INTO work_events(${subject[type]},kind,note,due,amount,paid,episode,actor,employee,owner,previous_owner,at,prior,token)
        VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.id,kind,kind==="return"&&!note?(s.rescheduled?"Новый график · просрочки нет":"Просрочка погашена"):note,deadline,amount,l?.paid??null,l?.oldest||null,u.actorId,u.id,owner,row.owner_id??null,Date.now(),prior,f.token);
      if(type!=="deal")tracker.after(db,u,type,row,f,s,inserted.lastInsertRowid);
      if(kind==="route")plan.assign(db,details.values[5],f,people("analyst"));
      if(details)db.prepare("INSERT INTO approval_details VALUES(?,?,?,?,?,?,?)").run(inserted.lastInsertRowid,...details.values);
      if(kind==="review"||kind==="clarify"){
        db.prepare("INSERT INTO review_details VALUES(?,?,?,?,?)").run(inserted.lastInsertRowid,
          kind==="review"?f.recommendation:null,kind==="review"&&f.recommendation==="conditional"?f.conditions.trim():null,
          JSON.stringify(basis.facts),basis.revision);
      }
      if(!batch)db.exec("COMMIT");
    }catch(e){if(!batch)db.exec("ROLLBACK");throw e;}
  }
  function queue(u,rows,clientAccess){
    const list=[];
    function add(label,href,text,assignee,deadline,kind,job){
      list.push({label,href,text,assignee_id:assignee,due:deadline,kind,job});
    }
    for(const c of rows){
      const l=ledger.read(c,undefined,true),s=state(u,"contract",c,l);
      const label=c.name+" · № "+c.number,href="/contracts/"+c.id+"#work";
      const item=(text,who=c.owner_id,deadline=null,kind="debt")=>add(label,href,text,who,deadline,kind);
      if(s.start)item("Передать в мониторинг",c.owner_id,null,"service");
      else if(s.assigned&&s.status==="normal"&&!l.version)
        add(label,"/contracts/"+c.id+"#payments","Проверить поступление графика",c.owner_id,null,"service");
      else if((s.assigned||s.route?.kind==="return")&&s.status==="normal"&&l.next&&!l.overdue)
        add(label,"/contracts/"+c.id+"#payments","Проверить платёж · "+money(l.next.remaining),c.owner_id,l.next.due,"payment");
      if(s.status==="pending")item(u.id===s.route.owner||u.full?"Подтвердить приём в СПА · "+money(l.overdue):"Ожидает приёма в СПА",s.route.owner);
      else if(s.status==="accepted"){
        if(!l.overdue)item("Подтвердить возврат");
        else item((s.progress?.next||"Начать переговоры")+" · "+money(l.overdue),c.owner_id,s.progress?.due||null);
      }
      else if(l.dpd>=30)item("Проверить направление в СПА · "+l.dpd+" дн.");
      else if(s.needs)add(label,href,(tracker.follow[s.contact?.category]||"Связаться с клиентом")+" · "+money(l.overdue),s.caller,s.contact?.due||(!s.contact&&u.trackerRules?.first&&l.oldest?require("./tasks").addDays(l.oldest,u.trackerRules.first):null),"debt","call-"+c.id);
      if(l.overdue)for(const p of s.open)item("Проверить обещание · "+money(p.left),c.owner_id,p.due,"promise");
      for(const j of s.jobs)add(label,href,j.note,j.owner,j.due,"task","job-"+j.id);
    }
    for(const t of all("SELECT w.*,c.name FROM work_events w JOIN clients c ON c.id=w.client_id WHERE kind='task' AND NOT EXISTS(SELECT 1 FROM work_events r WHERE r.prior=w.id)")){
      if(clientAccess(u,{id:t.client_id}))add(t.name,"/clients/"+t.client_id+"#work",t.note,t.owner,t.due,"task","job-"+t.id);
    }
    for(const d of all("SELECT * FROM deals WHERE stage IN ('assessment','approval','decision','contract') AND archived_at IS NULL AND outcome IS NULL")){
      if(!u.visible(d)||contracts.byDeal(d.id)||get("SELECT 1 FROM sale_pauses p JOIN tasks t ON p.task=t.id WHERE t.deal_id=? AND t.done_at IS NULL",d.id))continue;
      const events=history("deal",d.id),e=events[0],deadline=plan.deadline(events);
      if(d.stage==="contract"){
        if(e?.kind==="approved"||e?.kind==="handoff")
          add(d.title,"/deals/"+d.id+"#work",e.kind==="approved"?"Подготовить договор":"Проверить подписание",d.owner_id,null,"contract");
        continue;
      }
      if(approval.active(e)){
        const services=plan.read(db,events),pending=services.filter(r=>!r.done);
        if(pending.length){
          for(const r of pending)add(d.title,"/deals/"+d.id+"#work","Заключение · "+r.department,r.reviewer,deadline,"approval");
        }else add(d.title,"/deals/"+d.id+"#work",services.length?"Передать к решению":"Собрать заключения служб",e.owner,deadline,"approval");
      }
      else if(e?.kind==="ready")add(d.title,"/deals/"+d.id+"#work","Зарегистрировать решение",d.owner_id,null,"decision");
      else if(e?.kind==="revise")add(d.title,"/deals/"+d.id+"#work","Доработать заявку",d.owner_id,null,"review");
      else if(UW.pending(e)||(!e&&u.hasRole("analyst")&&u.permits("review",d)))add(d.title,"/deals/"+d.id+"#work",e?.kind==="reply"?"Проверить ответ менеджера":"Подготовить заключение",e?.owner||d.owner_id,deadline,"review");
      else if(e?.kind==="clarify"||e?.kind==="review"){
        const standalone=e.kind==="review"&&!e.prior&&e.employee===d.owner_id;
        if(standalone&&!u.permits("transfer",d))continue;
        add(d.title,"/deals/"+d.id+(standalone?"#responsible":"#work"),standalone?"Назначить менеджера":e.kind==="review"?"Рассмотреть заключение":"Ответить на уточнение",standalone?null:d.owner_id,deadline,"review");
      }
    }
    return list.sort((a,b)=>(a.due||"").localeCompare(b.due||""));
  }
  function recipients(u,type,row){
    if(!u.limited&&!u.full)return [];
    return all("SELECT u.id,u.name FROM users u JOIN staff s ON s.id=u.id WHERE u.disabled=0 ORDER BY u.name,u.id").filter(a=>{
      if(a.id===u.id||!u.candidate(a.id,"tasks"))return false;
      const staff=org.context(a);
      if(type==="contract")return staff.permits("tasks",{owner_id:row.owner_id,stage:"monitoring"});
      return staff.permits("tasks")&&clientVisible(staff,row);
    });
  }
  function completed(u){
    const records=all(`SELECT tc.category,tc.ref,t.due AS original_due,t.note AS text,t.owner AS assignee_id,a.name AS assignee_name,
        ${corrections.resultSQL} AS result,r.at AS done_at,r.kind,r.amount,r.due,r.employee,b.name AS author,
        t.client_id,t.contract_id,c.name,k.number,k.owner_id
      FROM work_events t JOIN work_events r ON r.prior=t.id LEFT JOIN task_context tc ON tc.event=t.id
      JOIN users a ON a.id=t.owner JOIN users b ON b.id=r.employee
      LEFT JOIN contracts k ON k.id=t.contract_id JOIN clients c ON c.id=COALESCE(t.client_id,k.client_id)
      WHERE t.kind='task' AND r.kind IN ('complete','contact','promise') ORDER BY r.at DESC`);
    return records.filter(t=>t.client_id?clientVisible(u,{id:t.client_id}):contracts.visible(u,{id:t.contract_id,owner_id:t.owner_id})).map(t=>({
      ...t,group:t.category==="kpa"?"kpa":t.category==="campaign"?"sales":"other",text:t.ref?"КПА "+t.ref+" · "+t.text:t.text,href:t.client_id?"/clients/"+t.client_id+"#work":"/contracts/"+t.contract_id+"#work",
      label:t.name+(t.number?" · № "+t.number:""),
      result:t.kind==="promise"?"Обещание "+money(t.amount)+" до "+date(t.due)+(t.result?" · "+t.result:""):t.result
    }));
  }
  function model(u,type,row){
    const s=state(u,type,row,type==="contract"?ledger.read(row,undefined,true):null);
    const role=s.actions.some(k=>k==="request"||k==="route")?"analyst":s.actions.includes("refer")?"spa":s.actions.includes("assign")?"monitor":null;
    return {...s,full:u.full,kpa:type==="client"&&u.permits("kpa"),taskPeople:s.actions.includes("task")?recipients(u,type,row):[],employee:u.id,openJobs:s.jobs,jobs:s.jobs.filter(j=>u.full||j.owner===u.id),type,id:row.id,people:role?people(role).filter(a=>role!=="monitor"||a.id!==row.owner_id):[]};
  }
  function requested(u,d){
    if(!d||!u.hasRole("analyst")||!u.permits("review")||!UW.stages.includes(d.stage)||d.outcome||d.archived_at||contracts.byDeal(d.id))return false;
    const events=history("deal",d.id),event=events[0];
    if(approval.active(event)&&d.stage==="approval"&&plan.read(db,events).some(r=>!r.done&&r.reviewer===u.id))return true;
    return UW.pending(event) && event.owner===u.id||approval.permissions([event],u,d);
  }
  const outstanding=id=>{
    const last=history("deal",id)[0];
    return UW.blocked(last)||approval.active(last)||last?.kind==="ready";
  };
  return {completed,outstanding,requested,model,state,record,queue,people,history};
}
module.exports={servicing,titles,money,date};
