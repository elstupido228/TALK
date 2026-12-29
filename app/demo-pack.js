// Только синтетические записи демонстратора. Новые раунды не отменяют чужие действия.
const {randomUUID}=require("node:crypto");
const {today,addDays}=require("./tasks");
const {layout}=require("./views");
const {esc}=require("./http");
function pack(db,deals){
  db.exec(`CREATE TABLE IF NOT EXISTS demo_rounds(
    id INTEGER PRIMARY KEY, actor INTEGER NOT NULL REFERENCES users, at INTEGER NOT NULL,
    deal INTEGER NOT NULL REFERENCES deals, ref TEXT NOT NULL)`);
  const one=(sql,...params)=>db.prepare(sql).get(...params);
  const latest=()=>one("SELECT * FROM demo_rounds ORDER BY id DESC LIMIT 1");
  function prepare(actor,version){
    db.exec("BEGIN IMMEDIATE");
    try{
      const previous=latest();
      const requireState=(ok,message)=>{if(!ok)throw Object.assign(Error(message),{status:409});};
      requireState(String(previous?.id||0)===String(version),"Набор уже обновлён. Откройте страницу заново.");
      const person=role=>one(`SELECT a.employee,a.unit FROM assignments a JOIN staff s ON s.id=a.employee JOIN users u ON u.id=s.id
        WHERE s.synthetic=1 AND a.role=? AND u.disabled=0 AND ? BETWEEN a.start AND a.end ORDER BY a.id LIMIT 1`,role,today());
      const manager=person("manager"),analyst=person("analyst"),head=person("head");
      requireState(manager&&head&&analyst,"Проверьте назначения учебного менеджера, руководителя и андеррайтера.");
      const clients=["0000000001","0000000002","0000000003"].map(inn=>one(`SELECT c.id,c.inn,c.name FROM clients c
        JOIN deals d ON d.client_id=c.id AND d.inn=c.inn WHERE d.demo=1 AND c.inn=? ORDER BY d.id LIMIT 1`,inn));
      requireState(clients.every(Boolean),"Для запуска нужны три исходные учебные компании.");
      const c=clients[0],now=Date.now(),run=(previous?.id||0)+1;
      const event=(column,id,kind,note,due,author,owner)=>db.prepare(`INSERT INTO work_events(${column},kind,note,due,actor,employee,owner,at,token)
        VALUES(?,?,?,?,?,?,?,?,?)`).run(id,kind,note,due,actor,author,owner,kind==="task"?now-2*86400000:now,randomUUID()).lastInsertRowid;
      let deal=previous?.deal,ref=previous?.ref,changes=0;
      const last=deal&&one("SELECT kind FROM work_events WHERE deal_id=? ORDER BY id DESC LIMIT 1",deal);
      if(!deal||["review","withdraw","ack","approved","denied","handoff"].includes(last?.kind)||deals.get(deal)?.outcome||deals.get(deal)?.archived_at){
        deal=deals.create({client_id:c.id,title:c.name+" · Учебная заявка "+run,inn:c.inn,asset:"Экскаватор",amount_mln:12,term_months:36,stage:"assessment",demo:1,userId:manager.employee});
        db.prepare("INSERT INTO deal_units(deal,unit) VALUES(?,?)").run(deal,manager.unit);
        event("deal_id",deal,"request","Проверить условия финансирования техники",addDays(today(),1),manager.employee,analyst.employee);
        changes++;
      }
      if(!ref||!one(`SELECT 1 FROM work_events w JOIN task_context t ON t.event=w.id WHERE t.category='kpa' AND t.ref=? AND w.client_id=?
        AND NOT EXISTS(SELECT 1 FROM work_events x WHERE x.prior=w.id)`,ref,c.id)){
        ref="Учебное решение "+run+" от "+today().split("-").reverse().join(".");
        for(const [note,offset] of [["Получить акт сверки",-1],["Согласовать дату осмотра техники",2]]){
          const id=event("client_id",c.id,"task",note,addDays(today(),offset),head.employee,manager.employee);
          db.prepare("INSERT INTO task_context(event,category,ref) VALUES(?,'kpa',?)").run(id,ref);
        }
        changes++;
      }
      for(const [i,client] of clients.entries()){
        if(one("SELECT 1 FROM commercial_checks WHERE client=? AND inn=?",client.id,client.inn))continue;
        const facts={region:i===1?"secondary":"ok",activity:"ok",sector:"ok",stop:"ok",
          claims:i===2?"150000":"0",assets:"1000000",source:"Учебная проверка · условные сведения"};
        db.prepare("INSERT INTO commercial_checks(client,inn,author,actor,at,facts) VALUES(?,?,?,?,?,?)")
          .run(client.id,client.inn,head.employee,actor,now,JSON.stringify(facts));
        changes++;
      }
      if(changes)db.prepare("INSERT INTO demo_rounds(actor,at,deal,ref) VALUES(?,?,?,?)").run(actor,now,deal,ref);
      db.exec("COMMIT");
      return changes;
    }catch(e){db.exec("ROLLBACK");throw e;}
  }
  function page(user){
    const prev=latest();
    return layout({user,title:"Учебные примеры",active:"tasks",body:`<div class="ctl">
      <a href="/tasks">← Задачи</a><h1>Учебные примеры</h1>
      <section class="panel"><h2>${prev?"Раунд "+prev.id:"Подготовка стенда"}</h2>
      <p>Менеджер и андеррайтер проходят уточнение условий. Руководитель контролирует два поручения одного решения, одно уже просрочено.</p>
      ${prev?`<p>${esc(prev.ref)}</p><nav class="ctl-tabs"><a href="/tasks/routes">Передачи</a><a href="/tasks/decisions">Решения КПА</a><a href="/tasks/control">Контроль исполнения</a></nav>`:""}
      <p>В трёх учебных компаниях заполняются только отсутствующие проверки. Завершённые примеры получат новые номера. Открытые задания и история сохранятся для всех участников.</p>
      <form method="post"><input type="hidden" name="version" value="${prev?.id||0}"><button class="btn primary" data-confirm="Добавить учебные примеры на общий стенд?">${prev?"Повторить завершённые примеры":"Подготовить примеры"}</button></form></section></div>`});
  }
  return {prepare,page,latest};
}
module.exports={pack};
