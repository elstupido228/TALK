const {esc}=require("./http");

function init(db){
  db.exec(`CREATE TABLE IF NOT EXISTS work_corrections(
    id INTEGER PRIMARY KEY, event INTEGER NOT NULL REFERENCES work_events,
    previous INTEGER NOT NULL, actor INTEGER NOT NULL REFERENCES users,
    employee INTEGER NOT NULL REFERENCES users, at INTEGER NOT NULL,
    detail TEXT NOT NULL, reason TEXT NOT NULL, UNIQUE(event,previous)
  )`);
}

// Keep the structured outcome (including follow-up and deadline) immutable.
const resultSQL="r.note || COALESCE((SELECT ' · Уточнение: ' || detail FROM work_corrections WHERE event=r.id ORDER BY id DESC LIMIT 1),'')";
function decorate(db,events){
  for(const e of events){
    if(!["complete","contact"].includes(e.kind))continue;
    e.changes=db.prepare("SELECT * FROM work_corrections WHERE event=? ORDER BY id DESC").all(e.id);
    e.original=e.note;
    if(e.changes.length)e.note+=" · Уточнение: "+e.changes[0].detail;
  }
  return events;
}
const allowed=(s,e)=>s.type!=="deal"&&s.actions.includes("task")&&e?.changes&&e.employee===s.employee;
function save(db,u,s,f){
  const e=s.events.find(x=>x.id===Number(f.event));
  const fail=(status,message)=>{throw Object.assign(Error(message),{status});};
  if(!allowed(s,e))fail(403,"Уточнять можно только свои результаты с правом работы с задачами.");
  const detail=String(f.detail||"").trim(),reason=String(f.reason||"").trim();
  if(!detail||!reason||detail.length>1000||reason.length>300||detail===(e.changes[0]?.detail||e.original))
    fail(400,"Укажите новое уточнение и причину.");
  const last=e.changes[0]?.id||0;
  if(f.previous!==String(last)||!db.prepare(`INSERT INTO work_corrections(event,previous,actor,employee,at,detail,reason)
    VALUES(?,?,?,?,?,?,?) ON CONFLICT(event,previous) DO NOTHING`).run(e.id,last,u.actorId,u.id,Date.now(),detail,reason).changes)
    fail(409,"Результат уже уточнён. Обновите карточку и сверьте изменения.");
}
function panel(s,e){
  if(!e.changes)return "";
  const history=e.changes.length?`<details><summary>История уточнений · ${e.changes.length}</summary>
    <p>Исходный результат · ${esc(e.original)}</p>
    ${e.changes.map(c=>`<p>${new Date(c.at).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"})} · ${esc(e.name)}<br>${esc(c.detail)}<br>Причина · ${esc(c.reason)}</p>`).join("")}</details>`:"";
  if(!allowed(s,e))return history;
  const last=e.changes[0];
  return history+`<details class="correction"><summary>Уточнить результат</summary>
    <form class="ct-form" method="post" action="/${s.type}s/${s.id}/work" data-draft data-snapshot="correct-${s.employee}-${e.id}-${last?.id||0}">
    <input type="hidden" name="kind" value="correct"><input type="hidden" name="event" value="${e.id}">
    <input type="hidden" name="previous" value="${last?.id||0}">
    <label>Уточнение<textarea name="detail" required maxlength="1000">${esc(last?.detail||"")}</textarea></label>
    <label>Причина<input name="reason" required maxlength="300"></label>
    <p>Уточнение увидят в отчёте. Исходная запись, срок и статус сохранятся.</p>
    <button class="btn">Сохранить уточнение</button></form></details>`;
}
module.exports={init,resultSQL,decorate,save,panel};
