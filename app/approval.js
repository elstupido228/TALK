const {today}=require("./tasks");


const titles={
  handoff:"Проект договора передан сторонам",
  route:"Передано на согласование",opinion:"Заключение службы",ready:"Результаты служб переданы",
  revise:"Возврат на оценку",approved:"Решение зарегистрировано · одобрено",denied:"Решение зарегистрировано · отказ"
};
const results={clear:"Без замечаний",remarks:"С замечаниями",against:"Возражение"};
const active=e=>e?.kind==="route"||e?.kind==="opinion";
const managed=u=>u.demo||u.limited;
const transitions=(u,d,to)=>{
  if(!managed(u)||!d||d.stage===to)return "";
  if(["approval","decision","contract"].includes(to)||
    (["application","assessment","approval","decision","contract"].includes(d.stage)&&!["application","assessment"].includes(to)))
    return "Откройте сделку. Для перехода нужны заключения служб и основание решения.";
  return "";
};
function init(db){
  db.exec(`CREATE TABLE IF NOT EXISTS approval_details(
    event_id INTEGER PRIMARY KEY REFERENCES work_events(id),
    department TEXT, result TEXT, authority TEXT, reference TEXT, decided TEXT, review_id INTEGER NOT NULL REFERENCES work_events(id)
  )`);
}
function options(u,d,events){
  const last=events[0],editable=u.permits("edit",d);
  if(d.stage==="contract")return editable&&last?.kind==="approved"?["handoff"]:[];
  if(!managed(u))return null;
  if(active(last)){
    const reviewer=u.full||last.owner===u.id&&u.hasRole("analyst")&&u.permits("review");
    const choices=reviewer?["opinion",...(last.kind==="opinion"?["ready"]:[])]:[];
    if(editable||reviewer)choices.push("revise");
    return choices;
  }
  if(last?.kind==="ready")return editable?["approved","denied","revise"]:[];
  return null;
}
function review(events){
  const last=events[0];
  if(last?.kind==="review")return last;
  if(last?.kind==="ack"&&events[1]?.kind==="review")return events[1];
  return events.find(e=>e.id===last?.review_id);
}
function permissions(events,u,d){
  const last=events[0];
  return active(last)&&last.owner===u.id&&u.hasRole("analyst")&&u.permits("review")&&d.stage==="approval";
}
function apply(deals,u,d,s,f,basis,people){
  const kind=f.kind,last=s.events[0],ref=review(s.events);
  function check(ok,msg,status=400){if(!ok)throw Object.assign(new Error(msg),{status});}
  const string=(field,max)=>{
    const value=(f[field]||"").trim();
    check(value&&value.length<=max,"Проверьте обязательные поля и длину записи.");
    return value;
  };
  check(ref,"Нет исходного заключения.",409);
  if(kind!=="revise"&&kind!=="handoff")check(basis&&basis.revision===f.revision&&basis.revision===ref.revision,
    "Материалы изменились. Верните заявку на оценку и получите актуальное заключение.",409);
  let owner=d.owner_id||u.id,department=null,result=null,authority=null,reference=null,decided=null;
  if(kind==="handoff"){
    check(d.stage==="contract"&&last.kind==="approved","Обновите карточку сделки.",409);
  }else if(kind==="route"){
    owner=Number(f.owner);
    check(people("analyst").some(a=>a.id===owner),"Выберите действующего андеррайтера.");
    deals.move(d.id,"approval",u.id);
  }else if(kind==="opinion"){
    owner=last.owner;
    department=string("department",100).replace(/\s+/g," ");
    result=string("result",20);
    check(Object.hasOwn(results,result),"Выберите результат службы.");
    check(result==="clear"||f.note?.trim(),"Укажите замечания службы.");
    check(!s.events.some(e=>e.review_id===ref.id&&e.department?.toLowerCase()===department.toLowerCase()),"Заключение этой службы уже записано.",409);
  }else if(kind==="ready"){
    check(last.kind==="opinion","Сначала добавьте результат службы.");
    deals.move(d.id,"decision",u.id);
  }else if(kind==="revise"){
    check(f.note?.trim(),"Укажите, что требуется доработать.");
    deals.move(d.id,"assessment",u.id);
  }else{
    authority=string("authority",120);
    reference=string("reference",150);
    decided=string("decided",10);
    check(/^\d{4}-\d\d-\d\d$/.test(decided)&&Number.isFinite(Date.parse(decided))&&new Date(decided).toISOString().slice(0,10)===decided&&decided<=today(),"Проверьте дату решения. Будущая дата недопустима.");
    if(kind==="approved")deals.move(d.id,"contract",u.id);
    else{
      check(kind==="denied"&&f.note?.trim(),"Укажите причину отказа.");
      deals.refuse(d.id,f.note.trim(),u.id);
    }
  }
  const summary=[titles[kind],department,results[result],authority,reference,decided].filter(Boolean).join(" · ");
  deals.note(d.id,u.id,summary);
  return {owner,values:[department,result,authority,reference,decided,ref.id]};
}
module.exports={titles,results,active,managed,transitions,init,options,review,permissions,apply};
