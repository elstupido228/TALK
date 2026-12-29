const {esc}=require("./http");
const {titles,money,date}=require("./servicing");
const {randomUUID}=require("node:crypto");
const {today}=require("./tasks");
const actions={progress:"Записать результат СПА",task:"Поставить себе задачу",complete:"Завершить задачу",contact:"Записать контакт",promise:"Зафиксировать обещание",assign:"Передать в мониторинг",refer:"Направить в СПА",accept:"Принять в СПА",return:"Вернуть в сопровождение"};
function panel(s){
  if(!s||(!s.actions.length&&!s.events.length&&!s.owner))return "";
  function form(k){
    if(k==="contact"||k==="promise")return "";
    const structured=["outcome","complete"].includes(k);
    const choose=k==="task"&&s.taskPeople.length;
    const label=k==="outcome"?"Записать результат контакта":choose?"Поставить задачу":actions[k];
    const send=["assign","refer"].includes(k)||k==="return"&&!s.recipient;
    const people=k==="return"?s.monitors:s.people;
    if(send&&!people.length)return "<p>Нет доступного исполнителя для передачи.</p>";
    const start=k==="assign"&&s.start;
    const direct=start||k==="accept"||k==="return";
    const jobs=s.jobs.filter(j=>j.category!=="campaign");
    if(k==="complete"&&!jobs.length)return "";
    const close=jobs.length&&["outcome","complete"].includes(k);
    return `${direct?"":`<details><summary>${label}</summary>`}
      <form class="ct-form" method="post" action="/${s.type}s/${s.id}/work" data-draft data-snapshot="${s.employee}-${k}">
      <input type="hidden" name="token" value="${randomUUID()}"><input type="hidden" name="version" value="${s.version}">
      <input type="hidden" name="kind" value="${k}"><input type="hidden" name="last" value="${s.events[0]?.id||0}">
      ${choose?`<label>Исполнитель<select name="owner"><option value="${s.employee}">Я</option>${s.taskPeople.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>`:""}
      ${start&&s.people.length===1?`<p>Специалист мониторинга · <b>${esc(s.people[0].name)}</b></p><input type="hidden" name="owner" value="${s.people[0].id}">`:send?`<label>Получатель<select name="owner" required>${start?'<option value="">Выберите специалиста</option>':""}${people.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>`:""}
      ${close?`<label>Завершить задачу<select name="prior" required>${k==="complete"?"":'<option value="0">Без закрытия задачи</option>'}${jobs.map(j=>`<option value="${j.id}">${esc(j.note)}</option>`).join("")}</select></label>`:""}
      ${k==="promise"?`<label>Сумма обещания, ₽<input name="amount" value="${(s.available/100).toFixed(2)}" inputmode="decimal" required>
        <span class="muted">Без обещаний осталось ${money(s.available)}</span></label>`:""}
      ${["task","promise"].includes(k)?`<label>${k==="promise"?"Дата оплаты":"Срок, если нужен"}<input name="due" type="date" min="${today()}" ${k==="promise"?"required":""}></label>`:""}
      ${k==="progress"?require("./spa-progress").fields():structured?require("./tracker").resultFields(s,k==="outcome"):start||["accept","return"].includes(k)?"":`<label>${k==="task"?"Что сделать":send?"Основание передачи":k==="promise"?"Комментарий, если нужен":"Результат"}<textarea name="note" rows="2" maxlength="1000" ${k==="promise"?"":"required"}></textarea></label>`}
      <button class="btn primary">${label}</button></form>${direct?"":"</details>"}`;
  }
  return `<section class="panel wide svc" id="work"><h2>${s.type==="client"?"Задачи клиента":"Сопровождение"}</h2>
    ${s.owner?`<p>Ответственный · ${esc(s.owner)}${s.status==="pending"?" · ожидает приёма в СПА":s.status==="accepted"?" · в работе СПА":s.needs?" · нужно связаться с клиентом":""}</p>`:""}
    ${s.overdue?`<p><b>Долг ${money(s.overdue)}</b> · ${s.dpd} дн. просрочки</p>`:""}
    ${s.status==="accepted"&&s.overdue?`<p><b>${s.progress?esc(s.progress.label):"Переговоры"}</b>${s.progress?`<br>${s.proposal?"Срок сверки":esc(s.progress.next)} · до ${date(s.progress.due)}`:""}</p>`:""}
    ${require("./reschedule").panel(s,money,date)}
    ${s.route?.kind==="return"?`<p>Договор возвращён из СПА. ${esc(s.route.note)}</p>`:""}
    ${s.events[0]?.kind==="cancelReferral"?`<p>Направление в СПА снято. ${esc(s.events[0].note)}.</p>`:""}
    ${(s.assigned||s.route?.kind==="return")&&s.status==="normal"&&s.next&&!s.overdue?`<p>Ближайший платёж · ${date(s.next.due)} · <b>${money(s.next.remaining)}</b></p>`:""}
    ${s.actions.includes("return")&&!s.recipient?"<p>Прежний специалист недоступен. Для возврата нужен действующий специалист мониторинга.</p>":s.actions.includes("return")?`<p>${s.rescheduled?"По новому графику просрочки нет.":"Просрочка погашена."} Договор снова будет сопровождать <b>${esc(s.recipient||"прежний ответственный")}</b>.</p>`:""}
    ${s.status==="pending"?`<p>Основание направления · ${esc(s.route.note)}</p>`:""}
    ${s.open.map(p=>`<p><b>${p.due<today()?"Срок обещания истёк":"Обещание до"} ${date(p.due)}</b><br>Осталось ${money(p.left)} из ${money(p.amount)}</p>`).join("")}
    ${s.open.length>1?"<p class='muted'>Оплаты засчитываются по порядку записи обещаний.</p>":""}
    ${s.kpa&&s.actions.includes("task")?`<details class="tracker" id="kpa" ${s.decision?"open":""}><summary>Зарегистрировать поручение КПА</summary>
      <form class="ct-form" method="post" action="/clients/${s.id}/work" data-draft data-kpa data-snapshot="kpa-${s.employee}-${s.events[0]?.id||0}-${esc(s.decision||"")}">
      <input type="hidden" name="token" value="${randomUUID()}"><input type="hidden" name="version" value="0">
      <input type="hidden" name="last" value="${s.events[0]?.id||0}"><input type="hidden" name="kind" value="task"><input type="hidden" name="category" value="kpa">
      <label>Номер и дата решения<input name="reference" maxlength="100" required value="${esc(s.decision||"")}"></label>
      <input type="hidden" name="batch" value="1">
      <fieldset class="kpa-part"><legend>Поручение 1</legend>
      <label>Поручение<textarea name="note" required maxlength="500"></textarea></label>
      <label>Исполнитель<select name="owner" required><option value="">Выберите сотрудника</option><option value="${s.employee}">Я</option>${s.taskPeople.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>
      <label>Срок решения<input type="date" name="due" min="${today()}" required></label></fieldset>
      <button type="button" data-more>Добавить поручение</button>
      <button class="btn primary" data-assign>Назначить поручение</button></form></details>`:""}
    ${s.type==="client"&&s.events.some(e=>e.category==="kpa")?`<details class="tracker"><summary>Исполнение решений КПА</summary>${s.events.filter(e=>e.category==="kpa").map(e=>{
      const response=s.events.find(r=>r.prior===e.id);
      return `<p><b>${esc(e.ref)}</b> · ${esc(e.recipient)} · до ${date(e.due)}<br>${esc(e.note)}<br>${response?"Итог · "+esc(response.note):"В работе"}</p>`;
    }).join("")}</details>`:""}
    ${s.openJobs.map(j=>`<p><b>${esc(j.recipient)}</b>${j.category==="kpa"?" · КПА "+esc(j.ref):""} · ${esc(j.note)} ${j.due?"до "+date(j.due):""}${j.category==="campaign"&&s.jobs.some(a=>a.id===j.id)&&s.actions.includes("complete")?`<br><a class="btn" href="/tasks?group=sales&amp;run=job-${j.id}#execute">Записать итог контакта</a>`:""}</p>`).join("")}
    ${s.actions.includes("progress")?form("progress"):""}
    ${s.actions.includes("contact")?form("outcome"):""}${s.actions.filter(k=>k!=="progress").map(form).join("")}
    ${s.type==="contract"&&s.events.length?`<details><summary>История сопровождения · ${s.events.length}</summary>`:""}
    ${s.events.map(e=>`<div class="svc-log" id="result-${e.id}"><b>${titles[e.kind]}</b> ${e.amount?money(e.amount):""} ${e.due?"до "+date(e.due):""} ${e.ref?"КПА "+esc(e.ref)+" · ":""}${esc(e.note)}${e.kind==="promise"&&!s.open.some(p=>p.id===e.id)?" · исполнено":""}
    <div class="muted">${esc(e.name||"Сотрудник")}${e.initialRecipient?" → "+esc(e.initialRecipient)+" · После передачи: "+esc(e.recipient):e.recipient&&e.owner!==e.employee?" → "+esc(e.recipient):""} · ${new Date(e.at).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"})}</div>${require("./corrections").panel(s,e)}</div>`).join("")}${s.type==="contract"&&s.events.length?"</details>":""}</section>`;
}
module.exports={panel};
