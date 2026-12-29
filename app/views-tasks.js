// Задачи: блок в карточке сделки, «Мои задачи» на главной, страница «Задачи», отметка на карточке канбана.
const { esc } = require("./http");
const { plural } = require("./format");
const { layout } = require("./views");
const { today, addDays, fmt, status, daysLate } = require("./tasks");

const who = (t) => esc(t.assignee_name || t.assignee_email || "без исполнителя");

// срок задачи словами и цветом: просрочена / сегодня / завтра / дата
function dueBadge(t) {
  const s = status(t);
  if (s === "done") return `<span class="due done">выполнена</span>`;
  if (s === "overdue") { const n = daysLate(t); return `<span class="due overdue">просрочена на ${n} ${plural(n, "день", "дня", "дней")}</span>`; }
  if (s === "today") return `<span class="due today">сегодня</span>`;
  if (s === "soon") return `<span class="due">завтра</span>`;
  return `<span class="due">до ${fmt(t.due)}</span>`;
}

// одна задача; back — куда вернуться после «Выполнено»
function taskItem(t, { canEdit, back, showDeal = false }) {
  const toggle = canEdit&&!(t.paused&&t.done_at) ? `<form method="post" action="/tasks/${t.id}/${t.done_at ? "undo" : "done"}" class="inline"><input type="hidden" name="back" value="${esc(back)}"><button type="submit" class="${t.done_at ? "" : "done-btn"}" data-busy-text="…">${t.done_at ? "Вернуть в работу" : "Выполнено"}</button></form>` : "";
  return `<li class="todo ${status(t)}">${dueBadge(t)}<span class="ttext">${esc(t.text)}${showDeal ? ` <span class="muted small">· <a href="/deals/${t.deal_id}">${esc(t.deal_title)}</a></span>` : ""}<br><span class="muted small">${who(t)}</span></span>${toggle}</li>`;
}

// Блок «Задачи» в карточке сделки. m: {tasks, users, user, canEdit, taskForm: {values, errors}}
function dealTasks(d, m) {
  const open = m.tasks.filter((t) => !t.done_at), done = m.tasks.filter((t) => t.done_at);
  const v = m.taskForm?.values || {}, err = m.taskForm?.errors || {};
  const bad = (k, id) => (err[k] ? ` aria-invalid="true" aria-describedby="err-${id}"` : "");
  const msg = (k, id) => (err[k] ? `<span class="ferr" id="err-${id}">${esc(err[k])}</span>` : "");
  const back = `/deals/${d.id}#tasks`;
  const form = m.canEdit && !d.outcome && !d.archived_at ? `<details class="task-add"${m.taskForm ? " open" : ""}><summary>Поставить задачу</summary>
<form method="post" action="/deals/${d.id}/tasks" class="eform" data-draft>
  <label class="wide" for="tk-text">Что сделать<input id="tk-text" name="task_text" maxlength="300" value="${esc(v.task_text || "")}" placeholder="Например: перезвонить, отправить КП, запросить отчётность"${bad("task_text", "tk-text")}>${msg("task_text", "tk-text")}</label>
  <label for="tk-due">Срок<input id="tk-due" name="due" type="date" min="${today()}" value="${esc(v.due || addDays(today(), 1))}"${bad("due", "tk-due")}>${msg("due", "tk-due")}</label>
  <label for="tk-who">Исполнитель<select id="tk-who" name="assignee_id">${m.users.map((u) => `<option value="${u.id}"${String(u.id) === String(v.assignee_id || m.user.id) ? " selected" : ""}>${esc(u.name || u.email)}</option>`).join("")}</select></label>
  <button type="submit" data-busy-text="Ставлю…">Поставить задачу</button>
</form></details>` : "";
  return `<section class="panel wide" id="tasks">
  <h2>Задачи <span class="muted small">${open.length ? `открыто: ${open.length}` : "открытых нет"}</span></h2>
  ${open.length ? `<ul class="todo-list">${open.map((t) => taskItem(t, { canEdit: m.canEdit, back })).join("")}</ul>` : `<p class="muted">По сделкам открытых задач нет.${form ? " Поставьте следующий шаг, чтобы сделка не потерялась." : ""}</p>`}
  ${form}
  ${done.length ? `<details class="tasks-done"><summary>Выполненные (${done.length})</summary><ul class="todo-list">${done.map((t) => taskItem(t, { canEdit: m.canEdit, back })).join("")}</ul></details>` : ""}
</section>`;
}

function runLink(t,back){
  const path=back.startsWith("/tasks")?back:"/tasks";
  const action=t.kind==="risk"?"Проверить":"Результат";
  return `<a class="btn track-run" href="${esc(path+(path.includes("?")?"&":"?")+"run="+t.job)}#execute" aria-describedby="work-${esc(t.job)}">${action}</a>`;
}
function item(t,back,editing=false){
  if(t.done_at&&t.deal_id)return taskItem(t,{canEdit:t.canToggle,back,showDeal:true});
  if(t.deal_id)t={...t,href:"/deals/"+t.deal_id+"#tasks",label:t.deal_title};
  const label=t.href.startsWith("/clients/")?"Клиент":t.href.startsWith("/contracts/")?"Договор":"Сделка";
  return `<li class="todo ${t.done_at?"done":t.due?status(t):"undated"}">${t.done_at?`<span class="due done">${new Date(t.done_at).toLocaleDateString("ru-RU",{timeZone:"Europe/Moscow"})}</span>`:t.due?dueBadge(t):'<span class="due">Без срока</span>'}
    <a class="work-link"${t.job&&t.run?' id="work-'+esc(t.job)+'"':""} href="${t.href}">${esc(t.text)}<span>${label} · ${esc(t.label)} · ${who(t)}</span>${t.done_at?`<span>${t.employee===t.assignee_id?"":esc(t.author)+" · "}${esc(t.result)}</span>`:""}</a>
    ${editing?'<a class="active-result" href="#execute" aria-current="true">К форме</a>':t.job&&t.run&&(!t.deal_id||back!=="/")?runLink(t,back):t.deal_id&&t.canToggle?`<form method="post" action="/tasks/${t.id}/done" class="inline"><input type="hidden" name="back" value="${esc(back)}"><button type="submit" class="done-btn" data-busy-text="…">Выполнено</button></form>`:""}</li>`;
}
function myTasksPanel(list,user,team,canEdit){
  const href=team?"/tasks?all=1":"/tasks";
  if(!list.length&&!canEdit)return "";
  return `<section class="panel wide my-tasks unified">
    <div class="ct-head"><h2>${team?"Задачи сотрудников":"Мои задачи"} · ${list.length}</h2>
    <a class="btn" href="${href}">Все задачи →</a></div>
    ${list.length?`<ul class="todo-list">${list.slice(0,5).map(t=>item(t,"/")).join("")}</ul>`:'<p class="muted">Открытых задач нет.</p>'}
    </section>`;
}

function tasksPage(user,m){
  const employee=m.mine?user.id:Number.isSafeInteger(m.employee)&&m.employee>0?m.employee:null;
  const groups=require("./tracker").groups;
  const category=m.url.searchParams.get("group");
  const selected=Object.hasOwn(groups,category)?category:"";
  const base=m.mine?"/tasks":"/tasks?all=1"+(employee?"&employee="+employee:"");
  const suffix=base.includes("?")?"&":"?";
  const back=base+(selected?suffix+"group="+selected:"");
  const scopeLink=mine=>mine?"/tasks"+(selected?"?group="+selected:""):"/tasks?all=1"+(selected?"&amp;group="+selected:"");
  const direction=t=>!selected||t.group===selected;
  const counts=m.tasks.filter(direction);
  const matches=t=>(!employee||t.assignee_id===employee)&&direction(t);
  const focus=m.url.searchParams.get("run");
  const current=focus&&m.tasks.find(t=>t.job===focus&&matches(t));
  const from=m.url.searchParams.get("from")||"";
  const returnTo=/^\/tasks\/(control|decisions)(?:\?[^#]*)?$/.test(from)?from:back;
  const panel=current&&m.tracker.panel(user,current,returnTo);
  const people=new Map();
  if(!m.mine&&!employee&&(user.full||user.permits("transfer")||user.hasRole("sales"))){
    for(const t of m.tasks.filter(matches)){
      if(!t.assignee_id)continue;
      if(!people.has(t.assignee_id))people.set(t.assignee_id,[]);
      people.get(t.assignee_id).push(t);
    }
  }
  const visible=m.tasks.filter(matches);
  const limit=user.trackerRules?.escalate;
  const control=limit&&!m.mine&&(user.full||user.permits("transfer")||user.hasRole("sales"));
  const urgent=control?visible.filter(t=>t.due&&t.due<=addDays(today(),-limit)):[];
  const list=urgent.length?visible.filter(t=>!urgent.includes(t)):visible,done=m.done.filter(matches).slice(0,50);
  const group=(title,ts)=>ts.length?`<section class="panel wide"><h2>${title} <span class="muted small">${ts.length}</span></h2><ul class="todo-list">${ts.map(t=>item(t,back,!!panel&&t===current)).join("")}</ul></section>`:"";
  return layout({title:"Задачи",user,active:"tasks",body:`<div class="task-queue"><div class="head-row"><h1>Задачи</h1>${user.permits("manage")?'<a class="btn" href="/tasks/rules">Правила трекера</a>':""}${require("./campaigns").allowed(user)?'<a class="btn" href="/campaigns">Групповые задачи</a>':""}</div>
<nav class="ctl-tabs" aria-label="Рабочие очереди">${require("./control").lead(user)?'<a href="/tasks/control">Контроль исполнения</a>':""}<a href="/tasks/routes">Передачи</a><a href="/tasks/decisions">Решения КПА</a>${user.exercises?'<a href="/tasks/examples">Учебные примеры</a>':""}</nav>
<div class="queue-tools"><p class="seg-links"><a href="${scopeLink(true)}"${m.mine?' aria-current="page"':""}>Мои · ${counts.filter(t=>t.assignee_id===user.id).length}</a><a href="${scopeLink(false)}"${m.mine?"":' aria-current="page"'}>Все · ${counts.length}</a></p>
${!m.mine&&employee?`<p>${visible.length?who(visible[0]):"Сотрудник"} · ${visible.length} <a class="btn" href="${scopeLink(false)}">Снять отбор</a></p>`:""}
<nav class="track-filters" aria-label="Направление">${Object.entries({"":"Все направления",...groups}).map(([k,label])=>`<a href="${esc(base+(k?suffix+"group="+k:""))}" ${selected===k?'aria-current="page"':""}>${label}</a>`).join("")}</nav></div>
${people.size?`<details class="panel tracker"><summary>Контроль исполнения · сотрудников: ${people.size}</summary>${[...people].map(([id,ts])=>`<a class="track-history" href="/tasks?all=1&amp;employee=${id}${selected?"&amp;group="+selected:""}"><b>${who(ts[0])}</b><span>В работе ${ts.length} · просрочено ${ts.filter(t=>t.late).length} · без срока ${ts.filter(t=>!t.due).length} · нарушено обещаний ${ts.filter(t=>t.kind==="promise"&&t.late).length}</span></a>`).join("")}</details>`:""}
${focus&&!panel?'<p role="status">Поручение уже обработано или недоступно. Проверьте очередь.</p>':""}
<div class="track-layout${panel?" expanded":""}"><div class="dash unified">
${visible.length?"":'<p class="panel wide">Открытых задач нет.</p>'}
${group("Контроль руководителя · задержка от "+limit+" дн.",urgent)}
${group("Просрочено",list.filter(t=>t.due&&status(t)==="overdue"))}
${group("Сегодня",list.filter(t=>t.due&&status(t)==="today"))}
${group("Без срока",list.filter(t=>!t.due))}
${group("Дальше",list.filter(t=>t.due&&["soon","later"].includes(status(t))))}
${done.length?`<details class="panel wide tasks-done"><summary><h2>Выполненные · ${done.length}</h2></summary><ul class="todo-list">${done.map(t=>item(t,back)).join("")}</ul></details>`:""}
</div>${panel||""}</div></div>`});
}

// отметка на карточке канбана: ближайшая открытая задача
const cardTask = (t) => (t ? `<span class="small ktask ${status(t)}">${status(t) === "overdue" ? "Задача просрочена" : status(t) === "today" ? "Задача на сегодня" : `Задача до ${fmt(t.due)}`}: ${esc(t.text)}</span>` : "");

module.exports = { dealTasks, myTasksPanel, tasksPage, cardTask, dueBadge };
