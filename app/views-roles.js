const {layout}=require("./views");
const {esc}=require("./http");
const {roles,rights}=require("./organization");
const options=(items,current)=>items.map(([id,label])=>`<option value="${esc(String(id))}"${String(current)===String(id)?" selected":""}>${esc(label)}</option>`).join("");
const field=(label,name,items,current,aria=label)=>`<label>${label}<select aria-label="${esc(aria)}" name="${name}" required>${options(items,current)}</select></label>`;
const hidden=(key,val)=>`<input type="hidden" name="${key}" value="${esc(String(val))}">`;
const submit=(op,html,title)=>`<form class="inline-form" action="/roles" method="post">${hidden("op",op)}${html}<button type="submit">${title}</button></form>`;
function rolesPage(u,org,url,queue){
  const users=org.all("SELECT id,name,email FROM users WHERE disabled=0 ORDER BY name").map(x=>[x.id,x.name||x.email]);
  const units=org.all("SELECT * FROM org_units").map(x=>[x.id,x.name]);
  const staff=org.all("SELECT * FROM staff");
  const names=new Map(users), places=new Map(units);
  const title=a=>[names.get(a.employee),roles[a.role][0],places.get(a.unit)].join(" · ");
  const active=org.active();
  const views=active.filter(a=>staff.some(s=>s.id===a.employee && s.synthetic)).map(a=>[a.id,title(a)]);
  const chooser=u.demo?`<section class="panel"><h2>Проверить рабочую роль</h2>
  <p>${u.full?"Полный доступ к демонстратору":esc(u.viewLabel+" · "+u.name)}</p>
  ${submit("view",field("Сотрудник и роль","assignment",views),"Открыть в этой роли")}
  ${u.full?"":submit("view","","Вернуть полный доступ")}</section>`:"";
  let admin="";
  if(u.permits("manage")){
    const kinds=Object.entries(roles).map(([k,v])=>[k,v[0]]);
    const subjects=[...kinds.map(([k,v])=>["role:"+k,"Роль · "+v]),...users.filter(([id])=>staff.some(s=>s.id===id)).map(([id,v])=>["staff:"+id,"Сотрудник · "+v])];
    const subject=subjects.find(([id])=>id===url.searchParams.get("subject"))?.[0]||subjects[0][0];
    const list=org.all("SELECT * FROM grants WHERE subject=?",subject);
    const defaults=roles[subject.split(":")[1]]?.[2].split(" ");
    const rules=Object.entries(rights).map(([k,v])=>{
      const g=list.find(r=>r.action===k);
      const base=defaults?(defaults.includes(k)?"По умолчанию · да":"По умолчанию · нет"):"Как у роли";
      if(k==="manage" && (defaults||subject==="staff:"+u.id))return "";
      return `<tr><td>${esc(v)}</td><td>${submit("permission",hidden("subject",subject)+hidden("permission",k)+field("","value",[["default",base],["yes","Разрешить"],["no","Запретить"]],g?(g.allowed?"yes":"no"):"default",v),"Применить")}</td></tr>`;
    }).join("");
    const assignments=org.all("SELECT * FROM assignments WHERE end>=? ORDER BY start",org.day()).map(a=>`<li>${esc(title(a))} · ${esc(a.position)} · ${esc(a.start)} — ${a.end==="9999-12-31"?"бессрочно":esc(a.end)} · ${esc(scopes[a.scope])} · руководитель ${esc(names.get(a.manager)||"не указан")}${a.employee===u.id?"":submit("end",hidden("assignment",a.id),"Завершить")}</li>`).join("");
    admin=`<section class="panel"><h2>Права роли или сотрудника</h2>
    <form class="inline-form" method="get">${field("Настроить","subject",subjects,subject)}<button>Показать права</button></form>
    <h3>${esc(new Map(subjects).get(subject))}</h3>
    <p>Личная настройка действует во всех назначениях сотрудника в пределах их области. Запрет имеет приоритет. Для карты и администрирования нужна область всей компании.</p>
    <div style="overflow:auto"><table><tbody>${rules}</tbody></table></div></section>
    <details class="panel"><summary>Подразделения и назначения</summary>
    ${submit("unit",'<label>Название<input name="name" required maxlength="80"></label>'+field("Входит в","parent",[[0,"Компания"],...units])+field("Тип","branch",[[0,"Подразделение"],[1,"Филиал"]]),"Добавить")}
    ${units.length?submit("assign",field("Сотрудник","employee",users)+field("Подразделение","unit",units)+field("Роль","role",kinds)+field("Область","scope",Object.entries(scopes))+field("Руководитель","manager",[[0,"Без руководителя"],...users.filter(([id])=>staff.some(s=>s.id===id))])+
    `<label>Должность<input name="position" maxlength="80"></label><label>С<input type="date" name="start" value="${org.day()}" required></label><label>По включительно<input type="date" name="end" value="9999-12-31" required></label>`,"Назначить"):""}
    <ul>${assignments}</ul></details>
    <details class="panel"><summary>Журнал действий</summary><ul>${org.all("SELECT * FROM org_log ORDER BY id DESC LIMIT 50").map(a=>`<li>${esc(a.at)} UTC · ${esc(names.get(a.actor)||String(a.actor))} → ${esc(names.get(a.employee)||String(a.employee))} · ${esc(roles[a.role]?.[0]||a.role)} · ${esc(a.action)} ${esc(a.detail)}</li>`).join("")}</ul></details>`;
  }
  return layout({title:"Роли и права",active:"roles",user:u,body:`<h1>Роли и права</h1>${chooser}
    ${u.permits("transfer")?`<section class="panel"><h2>Без ответственного · ${queue.length}</h2>${queue.map(d=>`<p><a href="/deals/${d.id}">${esc(d.title)}</a></p>`).join("")}</section>`:""}${admin}`});
}
const scopes={own:"Свои записи",unit:"Подразделение",branch:"Филиал",company:"Компания"};
module.exports={rolesPage};
