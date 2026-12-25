// Состав служб фиксируется для конкретного раунда, а не для всей сделки.
const services={security:"Безопасность",legal:"Юридическая служба",risk:"Риски",finance:"Финансы"};
function init(db){
  db.exec(`CREATE TABLE IF NOT EXISTS review_plan(
    review INTEGER REFERENCES work_events(id), department TEXT NOT NULL,
    reviewer INTEGER NOT NULL REFERENCES users(id), PRIMARY KEY(review,department))`);
}
function assign(db,review,f,people){
  const put=db.prepare("INSERT INTO review_plan VALUES(?,?,?)");
  for(const [key,name] of Object.entries(services)){
    if(!f[key])continue;
    const id=Number(f[key]);
    if(!people.some(p=>p.id===id))throw Object.assign(Error("Проверьте исполнителя службы."),{status:400});
    put.run(review,name,id);
  }
}
function read(db,events){
  const id=events[0]?.review_id;
  if(!id)return [];
  const rows=db.prepare(`SELECT p.*,u.name FROM review_plan p JOIN users u ON u.id=p.reviewer WHERE review=? ORDER BY department`).all(id);
  for(const r of rows)r.done=events.some(e=>e.review_id===id&&e.department===r.department);
  return rows;
}
function deadline(events){
  for(const e of events){
    if(e.kind==="clarify"&&events[0].kind==="reply")continue;
    if(e.due)return e.due;
    if(!["opinion","reply","clarify"].includes(e.kind))break;
  }
  return null;
}
module.exports={services,init,assign,read,deadline};
