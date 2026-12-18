const {esc}=require("./http");
const {randomUUID}=require("node:crypto");
const {titles}=require("./servicing");
const {decisions,pending}=require("./underwriting");
const {mln}=require("./format");

const labels={request:"Запросить заключение",reply:"Ответить андеррайтеру",withdraw:"Отозвать запрос",review:"Дать заключение",clarify:"Запросить уточнение",ack:"Отметить как рассмотренное"};
const hints={request:"Вопрос андеррайтеру, если есть",reply:"Что уточнили или изменили",withdraw:"Причина отзыва",review:"Основание рекомендации",clarify:"Что менеджеру нужно уточнить"};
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
    ${e.note?`<p>${esc(e.note)}</p>`:""}
    ${e.conditions?`<p><b>Условия</b> · ${esc(e.conditions)}</p>`:""}
    <span class="muted">${esc(e.name||"Сотрудник")}${e.owner!==e.employee&&e.recipient?" → "+esc(e.recipient):""} · ${stamp(e.at)}</span>
    ${facts?`<details><summary>Материалы на момент ответа</summary>
      <p>${esc(facts.asset||"Предмет не указан")} · ${facts.amount?mln(facts.amount):"Сумма не указана"}${facts.inn?" · ИНН "+esc(facts.inn):""}</p>
      ${[["Срок, мес.",facts.months],["Аванс, %",facts.advance],["Поставка",facts.delivery],["Стоимость, млн ₽",facts.cost],["Работы",facts.scope],["Фондирование, %",facts.rate],["Маржа, %",facts.margin],["Поручитель",facts.guarantor],["ИНН поручителя",facts.guarantorInn],["Согласование",facts.approval],["Примечание",facts.comment]].filter(([,v])=>v!=null&&v!=="").map(([key,v])=>`<p>${key} · ${esc(String(v))}</p>`).join("")}
      ${materials(facts)}
      ${facts.documents.length?facts.documents.map(f=>`<p>${s.facts.documents.some(x=>x.id===f.id)?`<a href="/files/${f.id}" target="_blank" rel="noopener">${esc(f.name)}</a>`:esc(f.name)+" · удалён"} · ${stamp(f.at)}</p>`).join(""):"<p>Документов не было.</p>"}
    </details>`:""}
  </article>`;
}
function panel(s,d){
  if(!s)return "";
  const last=s.events[0],actions=s.actions.filter(k=>k!=="request"||s.people.length);
  if(!actions.length&&!last)return "";
  function form(k){
    const select=k==="request"?(s.people.length===1?hidden("owner",s.people[0].id)+`<p>Андеррайтер · ${esc(s.people[0].name)}</p>`:
      `<label>Андеррайтер<select name="owner" required><option value="">Выберите сотрудника</option>${s.people.map(p=>`<option value="${p.id}">${esc(p.name)}</option>`).join("")}</select></label>`):"";
    const submit={review:pending(last)?"Передать заключение":"Сохранить заключение",reply:"Отправить ответ",request:"Отправить запрос",clarify:"Вернуть на уточнение"};
    const content=`<form class="ct-form" method="post" action="/deals/${d.id}/work" data-draft data-snapshot="uw-${s.employee}-${k}-${last?.id||0}">
      ${hidden("kind",k)}${hidden("token",randomUUID())}${hidden("last",last?.id||0)}${hidden("version",0)}${hidden("revision",s.revision)}
      ${select}
      ${k==="review"?`<label>Рекомендация<select required name="recommendation"><option value="">Выберите вывод</option>${Object.entries(decisions).map(([v,title])=>`<option value="${v}">${title}</option>`).join("")}</select></label>
        <label data-conditions>Условия поддержки<textarea name="conditions" maxlength="1000" rows="2"></textarea></label>`:""}
      ${hints[k]?`<label>${hints[k]}<textarea name="note" rows="3" maxlength="1000" ${k==="request"?"":"required"}></textarea></label>`:""}
      <button class="btn${k==="withdraw"?"":" primary"}" data-busy-text="Сохраняю…">${submit[k]||labels[k]}</button>
    </form>`;
    return k==="ack"?content:`<details><summary>${labels[k]}</summary>${content}</details>`;
  }
  const reviewing=actions.includes("review");
  const title=pending(last)?(reviewing?"Рассмотрение заявки":"На рассмотрении"):last?.kind==="clarify"?"Нужно уточнение":"Заключение по заявке";
  const recent=s.events.slice(0,last?.kind==="reply"||last?.kind==="ack"?2:1);
  const old=s.events.slice(recent.length);
  return `<section class="panel wide svc uw" id="work"><h2>${title}</h2>
    ${recent.map(e=>event(e,s)).join("")}
    ${recent.some(e=>e.kind==="review"&&e.revision&&e.revision!==s.revision)?'<p class="ferr">После заключения изменились данные заявки или материалы. Сверьте основание.</p>':""}
    ${reviewing?`${materials(s.facts)}
      <nav class="uw-links" aria-label="Материалы заявки">
        ${d.inn?`<a href="/check?inn=${esc(d.inn)}&amp;deal=${d.id}">Проверить клиента</a>`:""}
        <a href="#docs">Документы · ${s.facts.documents.length}</a><a href="/calc#deal=${d.id}">Расчёт класса</a>
      </nav>${!pending(last)?"<p>Менеджер не назначен. После заключения руководителю будет доступно назначение ответственного.</p>":""}`:""}
    ${actions.includes("withdraw")?'<p class="muted">Сменить стадию можно после заключения или отзыва запроса.</p>':""}
    ${actions.map(form).join("")}
    ${old.length?`<details><summary>История рассмотрения · ${old.length}</summary>${old.map(e=>event(e,s)).join("")}</details>`:""}
  </section>`;
}
module.exports={panel};
