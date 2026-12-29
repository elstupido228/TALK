const {esc}=require("./http");
const {layout}=require("./views");
const {today,addDays,fmt}=require("./tasks");
const {groups}=require("./tracker");
const lead=u=>u.full||u.permits("transfer")||u.hasRole("sales")||u.hasRole("director");
const caption=t=>t.label||t.deal_title||"Задача";
const target=t=>t.deal_id?"/deals/"+t.deal_id+"#tasks":t.href;
const person=t=>t.assignee_name||"Без исполнителя";
const deadline=t=>t.done_at?t.original_due:t.due;
const day=t=>today(t.done_at);
const overdue=t=>!!deadline(t)&&deadline(t)<(t.done_at?day(t):today());
function link(path,q,changes,label,active=false){
  const p=new URLSearchParams(q);
  for(const [k,v] of Object.entries(changes))if(v)p.set(k,v);else p.delete(k);
  return `<a href="${path}?${esc(p.toString())}"${active?' aria-current="page"':""}>${esc(label)}</a>`;
}
const choices=(pairs,key)=>pairs.map(([value,name])=>`<option value="${esc(String(value))}" ${String(value)===key?"selected":""}>${esc(name)}</option>`).join("");
const groupBy=(rows,key)=>{const result=new Map();for(const t of rows){const k=key(t);if(!result.has(k))result.set(k,[]);result.get(k).push(t);}return result;};
const metrics={
  open:["В работе",t=>!t.done_at],
  late:["Просрочено",t=>!t.done_at&&overdue(t)],
  undated:["Без срока",t=>!t.done_at&&!t.due],
  done:["Завершено",t=>!!t.done_at],
  delayed:["С опозданием",t=>!!t.done_at&&overdue(t)],
  timely:["В срок",t=>!!t.done_at&&!!deadline(t)&&!overdue(t)]
};
function row(t,origin){
  const due=deadline(t);
  const completed=t.done_at?" · Завершено "+fmt(day(t)):"";
  const dest=t.job&&t.run?"/tasks?run="+encodeURIComponent(t.job)+"&from="+encodeURIComponent(origin)+"#execute":target(t);
  return `<article><a class="ctl-line" href="${esc(dest)}"><span><strong>${esc(caption(t))}</strong><br>${esc(t.text)}</span><span>${esc(person(t))}<br>
   <span class="${overdue(t)?"ferr":"muted"}">${due?"Срок "+fmt(due):"Без срока"}${completed}</span></span></a>
   ${t.result?`<p>Результат · ${esc(t.result)}</p>`:""}</article>`;
}
function screen(user,title,body){
  return layout({user,title,active:"tasks",body:`<div class="ctl"><a class="ctl-back" href="/tasks">← Задачи</a><h1>${title}</h1>${body}</div>`});
}
function control(user,url,completed){
  const q=url.searchParams,path="/tasks/control";
  const span=["7","30","90","all"].includes(q.get("days"))?q.get("days"):"30";
  const since=span==="all"?"":addDays(today(),1-Number(span));
  const group=q.get("group")||"",employee=q.get("employee")||"";
  const key=Object.hasOwn(metrics,q.get("metric"))?q.get("metric"):"open";
  const universe=[...user.inbox,...completed.filter(t=>day(t)>=since&&day(t)<=today())];
  const people=groupBy(universe,t=>String(t.assignee_id||0));
  const rows=universe.filter(t=>(!group||t.group===group)&&(!employee||String(t.assignee_id||0)===employee));
  const links=Object.entries(metrics).map(([k,[name,test]])=>link(path,q,{metric:k},name+" · "+rows.filter(test).length,k===key)).join("");
  const matching=rows.filter(metrics[key][1]).sort((a,b)=>a.done_at?b.done_at-a.done_at:(a.due||"~").localeCompare(b.due||"~"));
  const buckets=groupBy(matching,t=>t.assignee_id||0);
  return screen(user,"Контроль исполнения",`<details class="ctl-filters" ${employee||group||span!=="30"?"open":""}><summary>Отбор по сотруднику, направлению и периоду</summary><form class="ctl-filter" method="get">
    <label>Сотрудник<select name="employee"><option value="">Все сотрудники</option>${choices([...people].map(([id,a])=>[id,person(a[0])]),employee)}</select></label>
    <label>Направление<select name="group"><option value="">Все направления</option>${choices(Object.entries(groups),group)}</select></label>
    <label>Завершённые за<select name="days">${choices([["7","7 дней"],["30","30 дней"],["90","90 дней"],["all","Всё время"]],span)}</select></label>
    <input type="hidden" name="metric" value="${esc(key)}"><button>Показать</button>${employee||group||span!=="30"?'<a href="/tasks/control">Сбросить</a>':""}</form></details>
    <p>Открытые задачи на ${fmt(today())}. Завершённые — ${since?"с "+fmt(since):"за всё время"}. Соблюдение срока считаем только для задач с датой.</p>
    <nav class="ctl-tabs" aria-label="Показатели">${links}</nav>
    <h2>${metrics[key][0]} · ${matching.length}</h2>
    ${matching.length?[...buckets].map(([id,a])=>`<section class="panel"><div class="ctl-line"><b>${esc(person(a[0]))} · ${a.length}</b>${employee?link(path,q,{employee:""},"Все сотрудники"):link(path,q,{employee:String(id)},"Только этот сотрудник")}</div>${a.map(t=>row(t,url.pathname+url.search)).join("")}</section>`).join(""):"<p>Нет задач по выбранным условиям.</p>"}`);
}
function decisions(user,url,completed){
  const q=url.searchParams,path="/tasks/decisions",query=(q.get("q")||"").trim().slice(0,100);
  const status=q.get("state")||"all";
  const all=[...user.inbox,...completed].filter(t=>t.group==="kpa");
  const sets=[...groupBy(all,t=>JSON.stringify([target(t),t.ref])).values()].filter(a=>
    !query||a.some(t=>[t.ref,caption(t),person(t),t.text].join(" ").toLowerCase().includes(query.toLowerCase())));
  const flags={all:["Все",()=>true],late:["Просрочены",a=>a.some(t=>!t.done_at&&overdue(t))],
    open:["В работе",a=>a.some(t=>!t.done_at)],done:["Исполнены",a=>a.every(t=>t.done_at)]};
  const key=Object.hasOwn(flags,status)?status:"all";
  const list=sets.filter(flags[key][1]).sort((a,b)=>Number(flags.late[1](b))-Number(flags.late[1](a))||Number(flags.done[1](a))-Number(flags.done[1](b)));
  return screen(user,"Решения КПА",`<form class="ctl-filter"><label>Решение, клиент или сотрудник<input name="q" value="${esc(query)}" maxlength="100"></label>
    <input type="hidden" name="state" value="${key}"><button>Найти</button>${query?'<a href="/tasks/decisions">Сбросить</a>':""}</form>
    <nav class="ctl-tabs">${Object.entries(flags).map(([k,[name,test]])=>link(path,q,{state:k},name+" · "+sets.filter(test).length,key===k)).join("")}</nav>
    ${user.permits("kpa")?'<p>Для нового решения выберите <a href="/clients">клиента</a> и откройте «Зарегистрировать поручение КПА».</p>':""}
    ${list.length?list.map(a=>{
      const first=a[0],left=a.filter(t=>!t.done_at),late=left.filter(overdue);
      return `<section class="panel"><h2>${esc(first.ref)} · ${esc(caption(first))}</h2><p>Исполнено ${a.length-left.length} из ${a.length}${late.length?` · <b class="ferr">Просрочено ${late.length}</b>`:""}</p>
        ${a.map(t=>row({...t,label:t.text.replace("КПА "+t.ref+" ","").replace(/^· /,""),text:t.done_at?"Исполнено":"В работе"},url.pathname+url.search)).join("")}
        ${user.permits("kpa")?`<a href="${target(first).split("#")[0]}?decision=${encodeURIComponent(first.ref)}#kpa">Добавить поручение к решению</a>`:""}</section>`;
    }).join(""):"<p>Нет доступных решений по этим условиям.</p>"}`);
}
module.exports={lead,control,decisions,link};
