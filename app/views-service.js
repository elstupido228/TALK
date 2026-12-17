const {esc}=require("./http");
const {titles,money,date}=require("./servicing");
const {randomUUID}=require("node:crypto");
const {today}=require("./tasks");
const actions={request:"Запросить заключение",task:"Поставить себе задачу",complete:"Завершить задачу",contact:"Записать контакт",promise:"Зафиксировать обещание",assign:"Передать в мониторинг",refer:"Направить в СПА",accept:"Принять в СПА",return:"Вернуть в сопровождение",review:"Дать заключение",clarify:"Запросить уточнение"};
function panel(s){
  if(!s||(!s.actions.length&&!s.events.length&&!s.owner))return "";
  function form(k){
    const send=["request","assign","refer"].includes(k);
    if(send&&!s.people.length)return "<p>Нет доступного исполнителя для передачи.</p>";
    const close=s.jobs.length&&["promise","contact","complete"].includes(k);
    return `<details><summary>${actions[k]}</summary>
      <form class="ct-form" method="post" action="/${s.type}s/${s.id}/work" data-draft data-snapshot="${s.employee}-${k}">
      <input type="hidden" name="token" value="${randomUUID()}"><input type="hidden" name="version" value="${s.version}">
      <input type="hidden" name="kind" value="${k}"><input type="hidden" name="last" value="${s.events[0]?.id||0}">
      ${send?`<label>Получатель<select name="owner" required>${s.people.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>`:""}
      ${close?`<label>Завершить задачу<select name="prior" required>${k==="complete"?"":'<option value="0">Без закрытия задачи</option>'}${s.jobs.map(j=>`<option value="${j.id}">${esc(j.note)}</option>`).join("")}</select></label>`:""}
      ${k==="promise"?'<label>Сумма, ₽<input name="amount" inputmode="decimal" required></label>':""}
      ${["task","promise"].includes(k)?`<label>${k==="promise"?"Дата оплаты":"Срок, если нужен"}<input name="due" type="date" min="${today()}" ${k==="promise"?"required":""}></label>`:""}
      ${["accept","return"].includes(k)?"":`<label>${k==="task"?"Что сделать":k==="request"?"Вопрос андеррайтеру":send?"Основание передачи":k==="review"?"Вывод и основание":k==="clarify"?"Что уточнить":"Результат"}<textarea name="note" rows="2" maxlength="1000" required></textarea></label>`}
      <button class="btn primary">${actions[k]}</button></form></details>`;
  }
  return `<section class="panel wide svc" id="work"><h2>${s.type==="deal"?"Заключение по заявке":s.type==="client"?"Задачи клиента":"Сопровождение"}</h2>
    ${s.owner?`<p>${esc(s.owner)}${s.status==="pending"?" · ожидает приёма в СПА":s.status==="accepted"?" · в работе СПА":s.needs?" · нужно связаться с клиентом":""}</p>`:""}
    ${s.promise?`<p>${s.left?"Осталось по обещанию "+money(s.left)+" до "+date(s.promise.due):"Обещание исполнено"}</p>`:""}
    ${s.jobs.map(j=>`<p>${esc(j.note)} ${j.due?"до "+date(j.due):""}</p>`).join("")}
    ${s.actions.map(form).join("")}
    ${s.events.map(e=>`<div class="svc-log"><b>${titles[e.kind]}</b> ${e.amount?money(e.amount):""} ${e.due?"до "+date(e.due):""} ${esc(e.note)}
    <div class="muted">${esc(e.name||"Сотрудник")}${e.recipient&&e.owner!==e.employee?" → "+esc(e.recipient):""} · ${new Date(e.at).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"})}</div></div>`).join("")}</section>`;
}
function queuePanel(list,user,home=false){
  const shortcuts={admin:["/roles","Роли и права"],analyst:["/deals/list","Заявки на оценку"],monitor:["/contracts?status=late","Договоры с просрочкой"],spa:["/contracts","Договоры СПА"],head:["/tasks?all=1","Задачи подразделения"],sales:["/deals/list?set=pipe","Активные продажи"],director:["/contracts","Портфель договоров"]};
  const link=home&&shortcuts[user.viewRole];
  if(!link&&!list.length)return "";
  return `<section class="panel wide svc"><div class="ct-head"><h2>В работе · ${list.length}</h2>${link?`<a class="btn" href="${link[0]}">${link[1]}</a>`:""}</div>
    ${(home?list.slice(0,5):list).map(x=>`<a class="ct-row" href="${x.href}"><span>${esc(x.label)}</span><b>${esc(x.text)}${x.due?" · до "+date(x.due):""}</b></a>`).join("")}
    ${home&&list.length>5?'<a class="btn" href="/tasks?all=1">Открыть всю очередь</a>':""}</section>`;
}
module.exports={panel,queuePanel};
