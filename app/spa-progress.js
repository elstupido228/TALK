const {today}=require("./tasks");
const steps={
  negotiate:["debt","Переговоры начаты","Связаться с клиентом"],
  proposal:["restructure","Предложена реструктуризация","Проверить ответ по условиям"],
  review:["restructure","Условия переданы на согласование","Проверить решение по условиям"],
  approved:["restructure","Условия согласованы","Сверить новый график"],
  claim:["claim","Претензия подготовлена","Проверить отправку претензии"],
  sent:["claim","Претензия направлена","Проверить ответ на претензию"],
  collection:["recovery","Согласована передача имущества","Проверить передачу имущества"],
  recovered:["recovery","Имущество принято","Сверить акт и остаток долга"]
};
const columns={debt:"Переговоры",restructure:"Реструктуризация",claim:"Претензионная работа",recovery:"Изъятие имущества"};
function current(events,route){
  if(route?.kind!=="accept")return null;
  const event=events.find(e=>e.id>route.id&&["progress","reschedule"].includes(e.kind));
  if(!event||event.kind==="reschedule")return null;
  const [col,label,next]=steps[event.category];
  return {step:event.category,col,label,next,due:event.due,at:event.at};
}
function fields(){
  const options=Object.entries(columns).map(([col,title])=>
    `<optgroup label="${title}">${Object.entries(steps).filter(([,v])=>v[0]===col).map(([id,v])=>`<option value="${id}" data-next="${v[2]}">${v[1]}</option>`).join("")}</optgroup>`).join("");
  return `<label>Что произошло<select name="step" data-spa-step required><option value="">Выберите результат</option>${options}</select></label>
    <output data-spa-next hidden aria-live="polite"></output>
    <label>Следующий контроль<input type="date" name="due" min="${today()}" required></label>
    <label>Комментарий, если нужен<textarea name="note" rows="2" maxlength="800"></textarea></label>
    <p class="muted">Срок появится в задачах. График и сумма долга сохранятся.</p>`;
}
function note(f){
  if(!Object.hasOwn(steps,f.step)||f.note?.trim().length>800)
    throw Object.assign(Error("Проверьте результат работы и длину комментария."),{status:400});
  return [steps[f.step][1],f.note?.trim()].filter(Boolean).join(" · ");
}
function waiting(db,u,work,ledger){
  if(!u.hasRole("monitor")||!u.permits("portfolio")||!u.permits("tasks"))return [];
  const rows=db.prepare(`SELECT c.*,p.name AS specialist FROM contracts c
    JOIN work_events a ON a.contract_id=c.id AND a.kind='accept'
    JOIN work_events r ON r.id=a.prior AND r.contract_id=c.id AND r.kind='refer'
    JOIN users p ON p.id=c.owner_id
    WHERE r.employee=? AND a.previous_owner=? AND c.owner_id<>?
    AND NOT EXISTS(SELECT 1 FROM work_events e WHERE e.contract_id=c.id AND e.id>a.id
      AND e.kind IN ('return','cancelReferral','refer','accept'))`).all(u.id,u.id,u.id);
  return rows.map(c=>{
    const l=ledger.read(c,undefined,true),s=work.state(u,"contract",c,l);
    return {col:"external",unit:"СПА",waiting:true,title:"Договор № "+c.number,who:c.specialist,
      action:l.overdue?(s.progress?.label||"Принят в СПА"):s.rescheduled?"График изменён · ожидается возврат":"Погашено · ожидается возврат",
      due:l.overdue?s.progress?.due:null,at:s.progress?.at||s.route.at};
  });
}
module.exports={columns,current,fields,note,waiting};
