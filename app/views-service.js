const {esc}=require("./http");
const {titles,money,date}=require("./servicing");
const {randomUUID}=require("node:crypto");
const {today}=require("./tasks");
const actions={task:"Поставить себе задачу",complete:"Завершить задачу",contact:"Записать контакт",promise:"Зафиксировать обещание",assign:"Передать в мониторинг",refer:"Направить в СПА",accept:"Принять в СПА",return:"Вернуть в сопровождение"};
function panel(s){
  if(!s||(!s.actions.length&&!s.events.length&&!s.owner))return "";
  function form(k){
    const send=["assign","refer"].includes(k);
    if(send&&!s.people.length)return "<p>Нет доступного исполнителя для передачи.</p>";
    const start=k==="assign"&&s.start;
    const close=s.jobs.length&&["promise","contact","complete"].includes(k);
    return `${start?"":`<details><summary>${actions[k]}</summary>`}
      <form class="ct-form" method="post" action="/${s.type}s/${s.id}/work" data-draft data-snapshot="${s.employee}-${k}">
      <input type="hidden" name="token" value="${randomUUID()}"><input type="hidden" name="version" value="${s.version}">
      <input type="hidden" name="kind" value="${k}"><input type="hidden" name="last" value="${s.events[0]?.id||0}">
      ${start&&s.people.length===1?`<p>Специалист мониторинга · <b>${esc(s.people[0].name)}</b></p><input type="hidden" name="owner" value="${s.people[0].id}">`:send?`<label>Получатель<select name="owner" required>${start?'<option value="">Выберите специалиста</option>':""}${s.people.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>`:""}
      ${close?`<label>Завершить задачу<select name="prior" required>${k==="complete"?"":'<option value="0">Без закрытия задачи</option>'}${s.jobs.map(j=>`<option value="${j.id}">${esc(j.note)}</option>`).join("")}</select></label>`:""}
      ${k==="promise"?'<label>Сумма, ₽<input name="amount" inputmode="decimal" required></label>':""}
      ${["task","promise"].includes(k)?`<label>${k==="promise"?"Дата оплаты":"Срок, если нужен"}<input name="due" type="date" min="${today()}" ${k==="promise"?"required":""}></label>`:""}
      ${start||["accept","return"].includes(k)?"":`<label>${k==="task"?"Что сделать":send?"Основание передачи":"Результат"}<textarea name="note" rows="2" maxlength="1000" required></textarea></label>`}
      <button class="btn primary">${actions[k]}</button></form>${start?"":"</details>"}`;
  }
  return `<section class="panel wide svc" id="work"><h2>${s.type==="client"?"Задачи клиента":"Сопровождение"}</h2>
    ${s.owner?`<p>Ответственный · ${esc(s.owner)}${s.status==="pending"?" · ожидает приёма в СПА":s.status==="accepted"?" · в работе СПА":s.needs?" · нужно связаться с клиентом":""}</p>`:""}
    ${s.assigned&&s.status==="normal"&&s.next?`<p>${s.episode?"Старейший долг":"Ближайший платёж"} · ${date(s.next.due)} · <b>${money(s.next.remaining)}</b></p>`:""}
    ${s.promise?`<p>${s.left?"Осталось по обещанию "+money(s.left)+" до "+date(s.promise.due):"Обещание исполнено"}</p>`:""}
    ${s.jobs.map(j=>`<p>${esc(j.note)} ${j.due?"до "+date(j.due):""}</p>`).join("")}
    ${s.actions.map(form).join("")}
    ${s.events.map(e=>`<div class="svc-log"><b>${titles[e.kind]}</b> ${e.amount?money(e.amount):""} ${e.due?"до "+date(e.due):""} ${esc(e.note)}
    <div class="muted">${esc(e.name||"Сотрудник")}${e.recipient&&e.owner!==e.employee?" → "+esc(e.recipient):""} · ${new Date(e.at).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"})}</div></div>`).join("")}</section>`;
}
module.exports={panel};
