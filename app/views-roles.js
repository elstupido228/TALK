const { layout } = require("./views");
const { esc } = require("./http");
const { roles, rights } = require("./organization");
const { ROLE_TITLES } = require("./auth");

const scopes = { own:"Свои записи", unit:"Подразделение", branch:"Филиал", company:"Компания" };
const roleKeys = Object.keys(roles);
const actions = Object.keys(rights);
const groups = [
  ["Сделки и задачи", ["read","edit","review","tasks","transfer"]],
  ["Мониторинг", ["portfolio","upload","map"]],
  ["Дополнительные права", ["kpa","manage"]]
];
const labels = { default:"Как у роли", yes:"Разрешить", no:"Запретить" };
const hidden = (k,v) => `<input type="hidden" name="${k}" value="${esc(String(v))}">`;
const post = (op,body,attrs="") => `<form method="post" action="/roles" ${attrs}>${hidden("op",op)}${body}</form>`;
const date = d => d.split("-").reverse().join(".");
const choice = (title,key,items,value) => `<label>${title}<select name="${key}" required>${items.map(([id,text]) =>
  `<option value="${esc(String(id))}"${String(id)===String(value)?" selected":""}>${esc(text)}</option>`).join("")}</select></label>`;
const icon = d => `<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const eye = icon('<path d="M2 12Q12 -3 22 12Q12 27 2 12Z"/><circle cx="12" cy="12" r="3"/>');
const arrow = icon('<path d="M5 12h14m-6-6 6 6-6 6"/>');
const tick = icon('<path d="m5 12 4 4L19 6"/>');
const dialog = (id,name,body) => `<dialog id="${id}" aria-labelledby="${id}-title"><div class="ra-line"><h2 id="${id}-title">${name}</h2><button type="button" aria-label="Закрыть" data-role-close>×</button></div>${body}</dialog>`;
const link = (subject,text,active,extra="") => `<a href="/roles?subject=${encodeURIComponent(subject)}"${active?' aria-current="page"':""}>${esc(text)}${extra}</a>`;

function rolesPage(u,org,url,queue,{error="",form={}}={}) {
  const admin=u.permits("manage");
  const people=org.all("SELECT id,name,email,disabled FROM users ORDER BY name");
  const users=people.filter(p=>!p.disabled).map(p=>[p.id,p.name||p.email]);
  const names=new Map(people.map(p=>[p.id,p.name||p.email]));
  const units=org.all("SELECT * FROM org_units ORDER BY name");
  const places=new Map(units.map(x=>[x.id,x.name]));
  const staff=org.all("SELECT * FROM staff");
  const members=users.filter(([id])=>staff.some(s=>s.id===id));
  const active=org.active();
  const views=active.filter(a=>staff.some(s=>s.id===a.employee && s.synthetic));
  const tabs={roles:"Роли",people:"Сотрудники",matrix:"Матрица",org:"Структура",log:"Журнал"};
  const requested=url.searchParams.get("subject");
  const tab=!admin ? (u.demo?"demo":"queue") : requested?.startsWith("staff:")?"people":
    Object.hasOwn(tabs,url.searchParams.get("tab")) ? url.searchParams.get("tab") : "roles";
  const personal=tab==="people";
  const assignments=id=>active.filter(a=>a.employee===id);
  const title=a=>roles[a.role][0]+" · "+places.get(a.unit);
  const ownerList=queue.map(d=>`<a class="ra-item" href="/deals/${d.id}">${esc(d.title)}${arrow}</a>`).join("")||"<p>Все сделки распределены.</p>";
  const demoList=views.map(a=>post("view",hidden("assignment",a.id)+
    `<button class="ra-item"><span><b>${esc(names.get(a.employee))}</b><small>${esc(title(a))}</small></span>${arrow}</button>`)).join("")||"<p>Нет действующих демонстрационных назначений.</p>";
  const nav=admin?`<nav class="ra-nav" aria-label="Управление доступом">${Object.entries(tabs).map(([k,v])=>
    `<a href="/roles?tab=${k}"${tab===k?' aria-current="page"':""}>${v}</a>`).join("")}</nav>`:"";
  const grants=admin?org.all("SELECT * FROM grants"):[];
  function setting(subject,k) {
    const row=grants.find(g=>g.subject===subject && g.action===k);
    return row ? row.allowed?"yes":"no" : "default";
  }
  const base=(r,k)=>roles[r][2].split(" ").includes(k);
  const enabled=(r,k)=>setting("role:"+r,k)==="default"?base(r,k):setting("role:"+r,k)==="yes";

  function editor(){
    const choices=personal ? members : roleKeys.map(r=>[r,roles[r][0]]);
    if(!choices.length)return '<p>Нет сотрудников с назначениями. <a href="/roles?tab=org">Перейти к структуре</a></p>';
    const prefix=personal?"staff:":"role:";
    const [key,name]=choices.find(([id])=>prefix+id===requested)||choices[0];
    const subject=prefix+key;
    const jobs=personal?assignments(key):active.filter(a=>a.role===key);
    const count=new Set(jobs.map(j=>j.employee)).size;
    const sub=personal ? jobs.map(a=>esc(title(a))+" · "+scopes[a.scope]).join("<br>")||"Нет действующих назначений" :
      `Сотрудников с ролью: ${count}`;
    const rail=`<aside class="ra-rail" aria-label="${tabs[tab]}">${personal?'<input type="search" data-person-filter placeholder="Найти сотрудника" aria-label="Найти сотрудника">':""}
      ${choices.map(([id,label])=>link(prefix+id,label,key===id,key===id?arrow:"")).join("")}
      <p hidden data-empty>Совпадений нет</p></aside>`;
    const compact=`<details class="ra-mobile"><summary>${personal?"Сменить сотрудника":"Сменить роль"}</summary>${choices.map(([id,label])=>link(prefix+id,label,key===id)).join("")}</details>`;
    function row(k){
      const current=setting(subject,k);
      const fixed=k==="manage" && (!personal || key===u.id);
      const title=rights[k];
      const inherited=personal?jobs.map(a=>enabled(a.role,k)):[];
      const source=personal ? !jobs.length?"Нет назначений":inherited.every(Boolean)?"По роли разрешено":inherited.some(Boolean)?"Зависит от роли":"По роли запрещено" : "";
      const notes=[source,k==="kpa"?"Регистрация поручений в карточке клиента":"",k==="map"?"Требуется мониторинг в области компании":k==="manage"?"Только в области компании":""].filter(Boolean).join(" · ");
      const caption=`<span>${title}${notes?`<small>${notes}</small>`:""}${k==="read"?'<small class="ra-read-warning">Без просмотра остальные рабочие права не действуют.</small>':""}</span>`;
      if(fixed)return `<div class="ra-row">${caption}<span class="ra-note">${personal?"Свои права защищены":enabled(key,k)?"Разрешено":"Только персонально"}</span></div>`;
      const field="right_"+k;
      const before=hidden("was_"+k,current);
      if(personal){
        const controls=Object.entries(labels).map(([v,t])=>`<label><input type="radio" name="${field}" value="${v}"${v===current?" checked":""}><span>${t}</span></label>`).join("");
        return `<div class="ra-row ra-personal">${caption}${before}<div class="ra-options" role="group" aria-label="${title}">${controls}</div></div>`;
      }
      const on=enabled(key,k);
      return `<label class="ra-row">${caption}${before}${hidden(field,!on?current:base(key,k)?"no":"default")}
        <input type="checkbox" name="${field}" value="${on?current:base(key,k)?"default":"yes"}"${on?" checked":""} aria-label="${title}">
        <span class="ra-toggle" aria-hidden="true"><i></i></span></label>`;
    }
    const rows=groups.map(([label,keys])=>`<h3>${label}</h3>${keys.map(row).join("")}`).join("");
    const controls=`<div class="ra-save"><span role="status" data-change-count></span><button type="reset">Отменить</button><button class="btn primary" data-busy-text="Сохранение…">Сохранить</button></div>`;
    return compact+`<div class="ra-editor">${rail}${post("permissions",hidden("subject",subject)+
      `<div class="ra-heading"><h2>${esc(name)}</h2><small>${sub}</small>${personal?'<small>Личные настройки действуют во всех назначениях.</small>':""}</div>`+rows+controls,'class="ra-settings"')}</div>`;
  }

  function matrix(){
    const labels=["Менеджер","Рук. отдела","Ком. директор","Андеррайтер","Мониторинг","СПА","Рук. компании","Админ"];
    return `<p>Права ролей до личных исключений. Выберите роль, чтобы изменить её настройки.</p>
    <small class="ra-scroll-note">Прокрутите таблицу вправо, чтобы увидеть все роли →</small>
    <div class="ra-matrix" tabindex="0" role="region" aria-label="Сравнение ролей"><table>
    <thead><tr><th scope="col">Право</th>${roleKeys.map((r,i)=>`<th scope="col">${link("role:"+r,labels[i],false)}</th>`).join("")}</tr></thead>
    <tbody>${actions.map(k=>`<tr><th scope="row">${rights[k]}</th>${roleKeys.map(r=>`<td>${enabled(r,k)?'<span aria-label="Разрешено">'+tick+'</span>':'<span aria-label="Не выдано">—</span>'}</td>`).join("")}</tr>`).join("")}</tbody></table></div>`;
  }

  function structure(){
    const upcoming=org.all("SELECT * FROM assignments WHERE end>=? AND end>=start ORDER BY start",org.day());
    const rows=upcoming.map(a=>{
      const who=esc(names.get(a.employee));
      const end=a.end==="9999-12-31"?"бессрочно":"до "+date(a.end)+" включительно";
      return `<div class="ra-row"><span><b>${who}</b> · ${esc(title(a))}<small>${a.position===roles[a.role][0]?"":esc(a.position)+" · "}${scopes[a.scope]} · с ${date(a.start)} · ${end}</small>
        <small>Руководитель — ${esc(names.get(a.manager)||"не указан")}</small></span>
        ${a.employee===u.id?"":post("end",hidden("assignment",a.id)+`<button data-confirm="Завершить назначение «${roles[a.role][0]}» для ${who}?">Завершить</button>`)}</div>`;
    }).join("");
    const addUnit=post("unit",`<label>Название<input name="name" required maxlength="80" value="${esc(form.name||"")}"></label>`+
      choice("Входит в","parent",[[0,"Компания"],...places],form.parent)+choice("Тип","branch",[[0,"Подразделение"],[1,"Филиал"]],form.branch)+
      '<button class="btn primary">Добавить</button>','class="ra-fields"');
    const addJob=post("assign",choice("Сотрудник","employee",users,form.employee)+choice("Подразделение","unit",[...places],form.unit)+
      choice("Роль","role",roleKeys.map(k=>[k,roles[k][0]]),form.role)+choice("Область","scope",Object.entries(scopes),form.scope)+
      choice("Руководитель","manager",[[0,"Без руководителя"],...members],form.manager)+
      `<label>Должность<input name="position" maxlength="80" value="${esc(form.position||"")}"></label>
      <label>С<input type="date" name="start" value="${esc(form.start||org.day())}" required></label>
      <label>По включительно<input type="date" name="end" value="${esc(form.end||"")}" aria-describedby="ra-term"><small id="ra-term">Пусто — бессрочно</small></label>
      <button class="btn primary">Назначить</button>`,'class="ra-fields"');
    return `<div class="ra-block"><details ${form.op==="unit"||!units.length?"open":""}><summary>Добавить подразделение</summary>${addUnit}</details>
      ${units.map(x=>`<p>${esc(x.name)} · ${x.branch?"Филиал":"Подразделение"} · ${esc(places.get(x.parent)||"Компания")}</p>`).join("")}
      ${units.length?`<details ${form.op==="assign"?"open":""}><summary>Назначить роль сотруднику</summary>${addJob}</details>`:""}
      <h3>Назначения · ${upcoming.length}</h3>${rows||"<p>Назначений пока нет</p>"}</div>`;
  }

  function log(){
    const events=org.all("SELECT * FROM org_log ORDER BY id DESC LIMIT 50");
    const assignments=new Map(org.all("SELECT * FROM assignments").map(a=>[a.id,a]));
    const person=id=>names.get(+id)||"Без назначения";
    const describe=a=>{
      let f={};
      try {f=JSON.parse(a.detail)||{};} catch {}
      const [type,id]=a.action.split(":");
      const job=assignments.get(+(type==="view"?a.detail:f.assignment));
      const [kind,key]=String(f.subject).split(":");
      switch(type){
        case "permission":return (kind==="staff"?person(key):roles[key]?.[0])+" · "+rights[f.action]+" · "+(f.value==="default"?"Сброс настройки":labels[f.value]);
        case "unit":return "Добавлено подразделение";
        case "assign":return "Назначена роль · "+person(f.employee)+" · "+roles[f.role]?.[0];
        case "end":return "Завершено назначение · "+(job?person(job.employee)+" · "+roles[job.role][0]:"");
        case "view":return job?"Просмотр · "+person(job.employee)+" · "+roles[job.role][0]:"Возврат к полному доступу";
        case "task":case "owner":return (type==="task"?"Задача":"Сделка")+" №"+id+" · "+a.detail.split(" → ").map(person).join(" → ");
        default:return "Действие в портале · "+a.detail;
      }
    };
    return `<div class="ra-block"><h2>Последние действия</h2>${events.map(a=>`<div class="ra-row"><span>${esc(describe(a))}<small>${esc(person(a.actor))} · ${esc(roles[a.role]?.[0]||ROLE_TITLES[a.role]||"Участник")}${a.employee!==a.actor?" · "+esc(person(a.employee)):""}</small></span>
      <time>${new Date(a.at.replace(" ","T")+"Z").toLocaleString("ru-RU",{timeZone:"Europe/Moscow",dateStyle:"short",timeStyle:"short"})} мск</time></div>`).join("")||"<p>Действий пока нет.</p>"}</div>`;
  }

  const queueTitle="Без ответственного · "+queue.length;
  const showQueue=u.permits("transfer") && tab!=="queue";
  const showDemo=admin && u.demo;
  const content=()=> {
    if(tab==="demo")return '<section class="ra-block"><h2>Проверить роль</h2>'+demoList+'</section>';
    if(tab==="queue")return '<section class="ra-block"><h2>'+queueTitle+'</h2>'+ownerList+'</section>';
    if(tab==="org")return structure();
    if(tab==="log")return log();
    if(tab==="matrix")return matrix();
    return editor();
  };
  return layout({title:"Роли и права",active:"roles",user:u,body:`<div class="ra">
    <div class="ra-line"><h1>Роли и права</h1>${u.permits("transfer")&&(u.full||u.limited)?'<a class="btn" href="/handover">Передача дел</a>':""}
    ${showQueue?`<button data-role-open="ra-queue">${queueTitle}</button>`:""}
    ${showDemo?`<button data-role-open="ra-demo">${eye} Проверить роль</button>`:""}</div>
    ${nav}${error?`<p class="ra-error" role="alert" tabindex="-1">${esc(error)}</p>`:""}
    ${content()}
    ${showQueue?dialog("ra-queue",queueTitle,ownerList):""}
    ${showDemo?dialog("ra-demo","Проверить роль",demoList):""}
  </div>`});
}
module.exports={rolesPage};
