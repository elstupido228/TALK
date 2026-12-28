const {randomUUID}=require("node:crypto");
const {esc}=require("./http");

// Учебное допущение. Переносим только непокрытую часть прошлых сроков.
function calculate(l){
  const dates=[...new Set(l.schedule.filter(x=>x.due>l.day).map(x=>x.due))];
  if(!dates.length)return {blocked:"Нет будущих дат для переноса. Сверьте условия договора."};
  const part=Math.floor(l.overdue/dates.length),extra=l.overdue%dates.length;
  const increments=new Map(dates.map((day,i)=>[day,part+Number(i<extra)]));
  let paid=l.paid;
  const schedule=[],changes=[];
  for(const x of l.schedule){
    let amount=x.amount;
    if(x.due<l.day){
      amount=Math.min(paid,x.amount);
      paid-=amount;
    }else if(increments.has(x.due)){
      amount+=increments.get(x.due);
      increments.delete(x.due);
    }
    if(amount>99999999999999)return {blocked:"Сумма превышает предел учебного графика."};
    if(amount!==x.amount)changes.push({due:x.due,before:x.amount,after:amount});
    if(amount)schedule.push({due:x.due,amount});
  }
  if(schedule.reduce((n,x)=>n+x.amount,0)!==l.total)throw Error("Не совпала сумма графика");
  return {schedule,changes};
}
function preview(demo,row,s,l){
  if(!demo||row.source!=="demo-register-v1"||!s.actions.includes("progress")||s.progress?.step!=="approved")return null;
  if(s.open.length)return {blocked:"Есть открытое обещание оплаты. Перенос недоступен до сверки поступлений."};
  return {...calculate(l),day:l.day,version:l.version,last:s.events[0].id,balance:l.balance,paid:l.paid,overdue:l.overdue};
}
function apply({db,ledger,work,demo},row,u,f){
  const l=ledger.read(row),s=work.state(u,"contract",row,l);
  const p=preview(demo,row,s,l);
  if(!p)throw Object.assign(Error("Перенос недоступен."),{status:403});
  if(p.blocked||String(p.version)!==f.version||String(p.last)!==f.last||p.day!==f.day||String(row.owner_id)!==f.owner)
    throw Object.assign(Error(p.blocked||"Данные изменились. Сверьте новый график ещё раз."),{status:409});
  const rub=x=>({...x,amount:(x.amount/100).toFixed(2)});
  ledger.save(row,u,{version:l.version,full:true,schedule:p.schedule.map(rub),payments:l.payments.map(rub)},next=>{
    const live=db.prepare("SELECT owner_id,source,(SELECT max(id) FROM work_events WHERE contract_id=c.id) AS last FROM contracts c WHERE id=?").get(row.id);
    if(live.last!==p.last||live.owner_id!==row.owner_id||live.source!==row.source)
      throw Object.assign(Error("Договор изменился. Обновите карточку."),{status:409});
    if(next.day!==l.day||next.overdue!==0||next.paid!==l.paid||next.balance!==l.balance)
      throw Object.assign(Error("Суммы изменились. Обновите договор."),{status:409});
    db.prepare(`INSERT INTO work_events(contract_id,kind,note,amount,actor,employee,owner,at,prior,token)
      VALUES(?,'reschedule',?,?,?,?,?,?,?,?)`).run(row.id,"График "+l.version+" → "+next.version+" · перенос без оплаты",l.overdue,u.actorId,u.id,row.owner_id,Date.now(),p.last,randomUUID());
  });
}
function panel(s,money,date){
  const p=s.proposal;
  if(!p)return "";
  if(p.blocked)return `<p class="muted">${esc(p.blocked)}</p>`;
  return `<details class="rs"><summary>Сверить новый график</summary>
    <p>Демо · распределяем ${money(p.overdue)} поровну по будущим датам без изменения общей суммы. Показаны изменённые строки.</p>
    <table><thead><tr><th>Дата</th><th>Сейчас</th><th>После</th></tr></thead><tbody>
    ${p.changes.map(x=>`<tr><th scope="row">${date(x.due)}</th><td>${money(x.before)}</td><td>${x.after?money(x.after):"Перенесено"}</td></tr>`).join("")}
    </tbody></table>
    <p>Просрочка станет нулевой. Остаток ${money(p.balance)} сохранится. Новых поступлений нет.</p>
    <form method="post" action="/contracts/${s.id}/reschedule">
      <input type="hidden" name="version" value="${p.version}"><input type="hidden" name="day" value="${p.day}">
      <input type="hidden" name="last" value="${p.last}"><input type="hidden" name="owner" value="${s.ownerId}">
      <button class="btn primary" data-confirm="Заменить график учебного договора? Предыдущая версия сохранится.">Применить новый график</button>
    </form></details>`;
}
module.exports={calculate,preview,apply,panel};
