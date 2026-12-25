const {esc}=require("./http");
const {randomUUID}=require("node:crypto");
const {titles}=require("./servicing");
const {decisions,pending}=require("./underwriting");
const flow=require("./approval");
const {today}=require("./tasks");
const {mln}=require("./format");

const labels={handoff:"Проект передан сторонам",route:"Передать на согласование",opinion:"Добавить заключение службы",ready:"Передать к решению",revise:"Вернуть на оценку",approved:"Зарегистрировать одобрение",denied:"Зарегистрировать отказ",request:"Запросить заключение",reply:"Ответить андеррайтеру",withdraw:"Отозвать запрос",review:"Дать заключение",clarify:"Запросить уточнение",ack:"Отметить как рассмотренное"};
const hints={opinion:"Замечания или условия, если есть",revise:"Что требуется доработать",approved:"Дополнительные условия, если есть",denied:"Причина отказа",request:"Вопрос андеррайтеру, если есть",reply:"Что уточнили или изменили",withdraw:"Причина отзыва",review:"Основание рекомендации",clarify:"Что менеджеру нужно уточнить"};
const stamp=at=>new Date(at).toLocaleString("ru-RU",{timeZone:"Europe/Moscow",dateStyle:"short",timeStyle:"short"});
const hidden=(key,val)=>`<input type="hidden" name="${key}" value="${esc(String(val))}">`;
function materials(f){
  return `<dl class="uw-facts">
    <div><dt>Организация</dt><dd>${esc(f.status)}${f.example?" · условно":""}</dd></div>
    <div><dt>Годовой отчёт</dt><dd>${f.year?esc(String(f.year))+(f.annualClass?" · предварительный класс "+f.annualClass:""):"Нет данных"}</dd></div>
    <div><dt>Класс в сделке</dt><dd>${f.cls||"Не определён"}</dd></div>
  </dl>${f.note?`<p>${esc(f.note)}</p>`:""}${f.stop?`<p class="ferr">Стоп-фактор · ${esc(f.stop)}</p>`:""}`;
}
function event(e,s){
  const facts=e.evidence&&JSON.parse(e.evidence);
  return `<article class="uw-event">
    <b>${titles[e.kind]}${e.recommendation?" · "+decisions[e.recommendation]:""}</b>
    ${e.department?`<p>${esc(e.department)} · ${flow.results[e.result]}</p>`:""}
    ${e.authority?`<p>${esc(e.authority)} · ${esc(e.reference)} от ${e.decided.split("-").reverse().join(".")}</p>`:""}
    ${e.note?`<p>${esc(e.note)}</p>`:""}
    ${e.conditions?`<p><b>Условия</b> · ${esc(e.conditions)}</p>`:""}
    <span class="muted">${esc(e.name||"Сотрудник")}${e.owner!==e.employee&&e.recipient?" → "+esc(e.recipient):""} · ${stamp(e.at)}${e.due?" · до "+e.due.split("-").reverse().join("."):""}</span>
    ${facts?`<details><summary>Материалы на момент ответа</summary>
      <p>${esc(facts.asset||"Предмет не указан")} · ${facts.amount?mln(facts.amount):"Сумма не указана"}${facts.inn?" · ИНН "+esc(facts.inn):""}</p>
      ${[["Срок, мес.",facts.months],["Аванс, %",facts.advance],["Поставка",facts.delivery],["Стоимость, млн ₽",facts.cost],["Работы",facts.scope],["Фондирование, %",facts.rate],["Маржа, %",facts.margin],["Поручитель",facts.guarantor],["ИНН поручителя",facts.guarantorInn],["Согласование",facts.approval],["Примечание",facts.comment]].filter(([,v])=>v!=null&&v!=="").map(([key,v])=>`<p>${key} · ${esc(String(v))}</p>`).join("")}
      ${materials(facts)}
      ${facts.documents.length?facts.documents.map(f=>`<p>${s.facts.documents.some(x=>x.id===f.id)?`<a href="/files/${f.id}" target="_blank" rel="noopener">${esc(f.name)}</a>`:esc(f.name)+" · удалён"} · ${stamp(f.at)}</p>`).join(""):"<p>Документов не было.</p>"}
    </details>`:""}
  </article>`;
}
function panel(s,d,sign=""){
  if(!s)return "";
  const last=s.events[0],ref=flow.review(s.events),changed=ref?.revision&&ref.revision!==s.revision;
  const actions=s.actions.filter(k=>{
    if(k==="route")return !changed&&s.people.length;
    if(k==="request")return s.people.length;
    if(changed&&["opinion","ready","approved","denied"].includes(k))return false;
    return true;
  });
  if(!actions.length&&!last)return "";
  function form(k){
    const responsible=k==="route"&&s.people.find(p=>p.id===ref?.employee)||s.people[0];
    const select=["request","route"].includes(k)?(s.people.length===1?hidden("owner",responsible.id)+`<p>Андеррайтер · ${esc(responsible.name)}</p>`:
      `<label>Андеррайтер<select name="owner" required><option value="">Выберите сотрудника</option>${s.people.map(p=>`<option value="${p.id}" ${k==="route"&&p.id===ref?.employee?"selected":""}>${esc(p.name)}</option>`).join("")}</select></label>`):"";
    const submit={route:"Начать согласование",opinion:"Сохранить результат",approved:"Перейти к подготовке договора",denied:"Закрыть с отказом",review:pending(last)?"Передать заключение":"Сохранить заключение",reply:"Отправить ответ",request:"Отправить запрос",clarify:"Вернуть на уточнение"};
    const content=`<form class="ct-form" method="post" action="/deals/${d.id}/work" data-draft data-snapshot="uw-${s.employee}-${k}-${last?.id||0}">
      ${hidden("kind",k)}${hidden("token",randomUUID())}${hidden("last",last?.id||0)}${hidden("version",0)}${hidden("revision",s.revision)}
      ${select}
      ${["request","route","clarify"].includes(k)?`<label>Срок ответа, если установлен<input type="date" name="due" min="${today()}"></label>`:""}
      ${k==="route"?`<details><summary>Назначить заключения служб</summary>
        <p>Выберите, кто зарегистрирует результат каждой нужной службы. Для передачи к решению потребуются все выбранные заключения.</p>
        ${Object.entries(require("./review-plan").services).map(([key,name])=>`<label>${name}<select name="${key}"><option value="">Не требуется</option>${s.people.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>`).join("")}</details>`:""}
      ${k==="opinion"&&s.services.length?`<label>Служба<select name="department" required>${s.services.filter(r=>!r.done&&(s.full||r.reviewer===s.employee)).map(r=>`<option>${esc(r.department)}</option>`).join("")}</select></label>`:k==="opinion"?`<label>Служба<input name="department" maxlength="100" required placeholder="Название службы"></label>`:""}
      ${k==="opinion"?`<label>Результат<select name="result" required><option value="">Выберите результат</option>${Object.entries(flow.results).map(([v,title])=>`<option value="${v}">${title}</option>`).join("")}</select></label>`:""}
      ${["approved","denied"].includes(k)?`<label>Кто принял решение<input name="authority" maxlength="120" required></label>
        <label>Основание<input name="reference" maxlength="150" placeholder="Например, протокол № 12" required></label>
        <label>Дата решения<input type="date" name="decided" max="${today()}" required></label>`:""}
      ${k==="review"?`<label>Рекомендация<select required name="recommendation"><option value="">Выберите вывод</option>${Object.entries(decisions).map(([v,title])=>`<option value="${v}">${title}</option>`).join("")}</select></label>
        <label data-conditions>Условия поддержки<textarea name="conditions" maxlength="1000" rows="2"></textarea></label>`:""}
      ${hints[k]?`<label>${hints[k]}<textarea name="note" rows="3" maxlength="1000" ${["request","opinion","approved"].includes(k)?"":"required"}></textarea></label>`:""}
      <button class="btn${["withdraw","ack","revise"].includes(k)?"":k==="denied"?" danger":" primary"}" ${k==="denied"?'data-confirm="Закрыть сделку с отказом по зарегистрированному решению?"':""} data-busy-text="Сохраняю…">${submit[k]||labels[k]}</button>
    </form>`;
    return ["ack","ready","handoff"].includes(k)?content:`<details><summary>${labels[k]}</summary>${content}</details>`;
  }
  const reviewing=actions.includes("review");
  const title=flow.active(last)?"Согласование служб":last?.kind==="ready"?"Решение по заявке":last?.kind==="approved"?"Подготовка договора":last?.kind==="handoff"?(d.outcome?"История договора":d.signed?"Договор подписан":"На подписании"):last?.kind==="revise"?"Заявка на доработке":pending(last)?(reviewing?"Рассмотрение заявки":"На рассмотрении"):last?.kind==="clarify"?"Нужно уточнение":"Заключение по заявке";
  const round=!!last?.review_id&&!!ref;
  const recent=s.events.slice(0,last?.kind==="handoff"||last?.kind==="reply"||last?.kind==="ack"?2:1);
  const old=last?.kind==="opinion"?s.events:s.events.slice(recent.length);
  const opinions=round?s.events.filter(e=>e.review_id===ref.id&&e.kind==="opinion"):[];
  const summary=opinions.map(e=>`<div class="approval-result"><b>${esc(e.department)}</b> · ${flow.results[e.result]}${e.note?`<p>${esc(e.note)}</p>`:""}</div>`).join("");
  return `<section class="panel wide svc uw" id="work"><h2>${title}</h2>
    ${last?.kind==="ready"?'<p>Укажите уже принятое решение уполномоченного органа и его основание.</p>':""}
    ${s.services.length?`<p>Заключения · ${s.services.filter(r=>r.done).length} из ${s.services.length}</p>${s.services.filter(r=>!r.done).map(r=>`<p>${esc(r.department)} · ожидаем ответ · ${esc(r.name)}</p>`).join("")}`:""}
    ${!last&&actions.includes("request")?'<p>Запросите заключение андеррайтера, чтобы передать заявку на согласование служб.</p>':""}
    ${recent.filter(e=>e.kind!=="opinion").map(e=>event(e,s)).join("")}
    ${actions.includes("handoff")?`<p><b>${esc(d.asset)}</b> · ${d.amount_mln?Number(d.amount_mln).toLocaleString("ru-RU")+" млн ₽":"Сумма не указана"}</p><p>После отметки договор появится в задачах на подписание.</p>`:""}
    ${last?.kind==="handoff"?sign:""}
    ${round&&(flow.active(last)||last.kind==="ready")?`<p>Рекомендация · <b>${decisions[ref.recommendation]}</b></p>${ref.conditions?`<p>${esc(ref.conditions)}</p>`:""}${summary}`:""}
    ${changed?'<p class="ferr">После заключения изменились данные заявки или материалы. Сверьте основание.</p>':""}
    ${reviewing?`${materials(s.facts)}
      <nav class="uw-links" aria-label="Материалы заявки">
        ${d.inn?`<a href="/check?inn=${esc(d.inn)}&amp;deal=${d.id}">Проверить клиента</a>`:""}
        <a href="#docs">Документы · ${s.facts.documents.length}</a><a href="/calc#deal=${d.id}">Расчёт класса</a>
      </nav>${!pending(last)?"<p>Менеджер не назначен. После заключения руководителю будет доступно назначение ответственного.</p>":""}`:""}
    ${actions.includes("withdraw")?'<p class="muted">Сменить стадию можно после заключения или отзыва запроса.</p>':""}
    ${actions.includes("ready")?'<p class="muted">Передайте заявку, когда получены все необходимые заключения.</p>':""}
    ${actions.map(form).join("")}
    ${old.length?`<details><summary>История рассмотрения · ${old.length}</summary>${old.map(e=>event(e,s)).join("")}</details>`:""}
  </section>`;
}
module.exports={panel};
