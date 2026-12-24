const {esc}=require("./http");
const {today}=require("./tasks");
const {randomUUID}=require("node:crypto");

function store(db){
  db.exec(`CREATE TABLE IF NOT EXISTS investments(
    id INTEGER PRIMARY KEY, client INTEGER NOT NULL REFERENCES clients, title TEXT NOT NULL, url TEXT NOT NULL,
    employee INTEGER REFERENCES users, actor INTEGER REFERENCES users, at INTEGER, task INTEGER REFERENCES work_events,
    deal INTEGER UNIQUE REFERENCES deals, UNIQUE(client,url))`);
  function list(c){
    return db.prepare(`SELECT i.*,u.name,w.due,r.at completed FROM investments i JOIN users u ON u.id=i.employee
      LEFT JOIN work_events w ON w.id=i.task LEFT JOIN work_events r ON r.prior=w.id
      WHERE i.client=? ORDER BY i.id DESC`).all(c.id);
  }
  function atomic(fn){
    db.exec("BEGIN IMMEDIATE");
    try{const id=fn();db.exec("COMMIT");return id;}
    catch(e){db.exec("ROLLBACK");throw e;}
  }
  function save(u,c,f){
    const fail=message=>{throw Object.assign(Error(message),{status:400});};
    const title=f.title?.trim();
    if(!title||title.length>240)fail("Кратко опишите событие, до 240 знаков.");
    let link;
    try{link=new URL(f.url);}catch{}
    if(!link||!["https:","http:"].includes(link.protocol)||link.username||link.password||link.href.length>2048)
      fail("Вставьте ссылку на публикацию с https:// или http://.");
    link.hash="";
    for(const k of [...link.searchParams.keys()])if(/^utm_|^(?:gclid|yclid|fbclid)$/i.test(k))link.searchParams.delete(k);
    link.searchParams.sort();
    if(f.due&&(!u.permits("tasks")||!/^\d{4}-\d\d-\d\d$/.test(f.due)||!Number.isFinite(Date.parse(f.due))||
        new Date(f.due).toISOString().slice(0,10)!==f.due||f.due<today()))fail("Проверьте право на задачи и дату контакта. Нужна сегодняшняя или будущая дата.");
    return atomic(()=>{
      const previous=db.prepare("SELECT id FROM investments WHERE client=? AND url=?").get(c.id,link.href);
      if(previous)return {...previous,duplicate:true};
      const at=Date.now();
      const task=f.due?db.prepare(`INSERT INTO work_events(client_id,kind,note,due,actor,employee,owner,at,token)
        VALUES(?,'task',?,?,?,?,?,?,?)`).run(c.id,"Обсудить с клиентом · "+title,f.due,u.actorId,u.id,u.id,at,randomUUID()).lastInsertRowid:null;
      const id=db.prepare("INSERT INTO investments(client,title,url,employee,actor,at,task) VALUES(?,?,?,?,?,?,?)")
        .run(c.id,title,link.href,u.id,u.actorId,at,task).lastInsertRowid;
      return {id};
    });
  }
  function launch(c,id,create){
    return atomic(()=>{
      const e=db.prepare("SELECT * FROM investments WHERE id=? AND client=?").get(+id,c.id);
      if(!e||e.deal)throw Object.assign(Error("Проверьте событие. Возможно, по нему уже создана сделка."),{status:409});
      const deal=create();
      db.prepare("UPDATE investments SET deal=? WHERE id=?").run(deal,e.id);
      return deal;
    });
  }
  return {list,save,launch};
}
function panel(c,m){
  const {events=[],canLaunch,investmentError,investmentForm:v={}}=m;
  if(!events.length&&!canLaunch)return "";
  return `<section class="panel wide investment" id="investments">
    <h2>Инвестиционные события</h2>
    ${canLaunch?`<details ${investmentError?"open":""}><summary>Добавить новость</summary>
      <form class="ct-form" method="post" action="/clients/${c.id}/investments" data-draft data-snapshot="investment">
      ${investmentError?`<p role="alert" class="error">${esc(investmentError)}</p>`:""}
      <label>Что планирует клиент<input name="title" value="${esc(v.title||"")}" required maxlength="240" placeholder="Например, расширение автопарка"></label>
      <label>Ссылка на публикацию<input name="url" type="url" value="${esc(v.url||"")}" required maxlength="2048"></label>
      ${m.work?.actions.includes("task")?`<label>Когда связаться с клиентом<input type="date" name="due" min="${today()}" value="${esc(v.due||"")}"><span class="muted">Укажите дату, чтобы добавить контакт в свои задачи.</span></label>`:""}
      <button class="btn primary" data-busy-text="Сохраняю…">Сохранить событие</button></form></details>`:""}
    ${events.map(e=>`<article id="news-${e.id}"><h3>${esc(e.title)}</h3>
      <span class="muted">${new Date(e.at).toLocaleDateString("ru-RU")} · ${esc(e.name)}</span>
      <div class="actions"><a class="ct-back" rel="noopener noreferrer" target="_blank" href="${esc(e.url)}">${esc(new URL(e.url).hostname)} ↗</a>
      ${e.task?`<a class="ct-back" href="#work">${e.completed?"Задача выполнена":"Связаться до "+e.due.split("-").reverse().join(".")}</a>`:""}
      ${e.deal?m.deals.some(d=>d.id===e.deal)?`<a class="btn" href="/deals/${e.deal}">Сделка №${e.deal}</a>`:"Сделка создана":canLaunch?`<a class="btn news-deal" href="/clients/${c.id}?news=${e.id}#sale">Создать сделку по событию</a>`:""}</div></article>`).join("")}</section>`;
}
module.exports={store,panel};
