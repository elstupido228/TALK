const {esc}=require("./http");
const {layout}=require("./views");
const {mln}=require("./format");
const {today}=require("./tasks");
const {date}=require("./servicing");
const plan=require("./review-plan");
const DF=require("./deal-filter");
const sales={lead:"Потенциальная сделка",talk:"Переговоры",offer:"Подготовка КП",sent:"КП у клиента",docs:"Сбор документов",assessment:"Рассмотрение сделки",decision:"Решение",contract:"Подготовка договора",sign:"Подписание"};
const phases=Object.keys(sales).slice(0,5);
const columns={
 sales,
 review:{new:"Поступили",check:"На оценке",wait:"У менеджера",answer:"Получен ответ",approval:"Заключения служб",done:"Результат передан"},
 service:{risk:"Сигналы",service:"Передача договора",payment:"Платежи",debt:"Работа с клиентом",promise:"Обещания",pending:"Передача в СПА",external:"На контроле СПА"},
 spa:{pending:"Ожидают приёма",...require("./spa-progress").columns,promise:"Обещания",back:"К возврату"}
};
const names={sales:"Продажи",review:"Рассмотрение",service:"Сопровождение",spa:"Проблемные активы"};
function boards(u){
  if(u.full||u.hasRole("director")||u.hasRole("admin"))return Object.keys(names);
  const byRole={manager:["sales","service"],head:["sales","review","service"],sales:["sales","review"],analyst:["review"],monitor:["service"],spa:["spa"]};
  return [...new Set(Object.keys(byRole).filter(k=>u.hasRole(k)).flatMap(k=>byRole[k]))];
}
function init(db){
  db.exec("CREATE TABLE IF NOT EXISTS sales_phase(deal INTEGER PRIMARY KEY REFERENCES deals(id), phase TEXT NOT NULL, changed INTEGER NOT NULL)");
}
function phase(db,id){return db.prepare("SELECT * FROM sales_phase WHERE deal=?").get(id);}
function change(db,deals,d,u,f){
  if(!phases.includes(f.phase)||d.stage!=="application"||d.archived_at||d.outcome||!u.permits("edit",d))return false;
  db.exec("BEGIN IMMEDIATE");
  try{
    const prev=phase(db,d.id);
    if(String(prev?.changed||0)!==f.version){db.exec("ROLLBACK");return false;}
    if(f.phase!==(prev?.phase||"lead")){
      db.prepare("INSERT OR REPLACE INTO sales_phase VALUES(?,?,?)").run(d.id,f.phase,Date.now());
      deals.note(d.id,u.id,"Продажи · "+sales[f.phase]);
    }
    db.exec("COMMIT");return true;
  }catch(e){db.exec("ROLLBACK");throw e;}
}
function selector(d,p){
  return `<form class="phase-picker" method="post" action="/deals/${d.id}/phase">
    <input type="hidden" name="version" value="${p?.changed||0}">
    <label>Этап продаж <select name="phase">${phases.map(k=>`<option value="${k}"${k===(p?.phase||"lead")?" selected":""}>${sales[k]}</option>`).join("")}</select></label>
    <button>Сохранить этап</button></form>`;
}
const days=at=>Math.max(0,Math.floor((Date.now()-at)/86400000));
function applications(u,b,ctx){
  const {db,work,rows,f}=ctx;
  const items=[];
  for(const d of rows){
    if(d.signed||d.archived_at||d.outcome||!DF.PIPE.includes(d.stage))continue;
    const events=work.history("deal",d.id),e=events[0],k=e?.kind;
    const active=["request","reply","clarify","route","opinion"].includes(k);
    if(b==="review"&&(!active&&!(d.stage==="assessment"&&!k)&&!["review","ready"].includes(k)||d.paused))continue;
    const p=d.stage==="application"?phase(db,d.id):null;
    const col=b==="sales"?(active?"assessment":p?.phase||({application:"lead",approval:"assessment",contract:k==="handoff"?"sign":"contract"}[d.stage]||d.stage)):
      ({request:"new",clarify:"wait",reply:"answer",route:"approval",opinion:"approval",review:"done",ready:"done"}[k]||"check");
    const tasks=u.inbox.filter(t=>t.href==="/deals/"+d.id+"#work"||t.deal_id===d.id);
    const mine=tasks.some(t=>t.assignee_id===u.id);
    const job=tasks.find(t=>t.href?.endsWith("#work")&&t.assignee_id===u.id)||tasks.find(t=>t.href?.endsWith("#work"))||tasks[0];
    const services=plan.read(db,events);
    const progress=services.length?"Заключения · "+services.filter(r=>r.done).length+" из "+services.length:"";
    const note=k==="clarify"?e.note:"";
    const owner=job?.assignee_name||d.owner_name;
    const waiting=tasks.some(t=>t.assignee_id&&t.assignee_id!==u.id);
    const due=tasks.map(t=>t.due).filter(Boolean).sort()[0];
    items.push({col,title:d.title,amount:d.amount_mln,subtitle:d.asset,href:"/deals/"+d.id+(job?.href?.endsWith("#work")?"#work":job?.deal_id?"#tasks":""),
      drag:b==="sales"&&d.stage==="application"&&!d.paused&&u.permits("edit",d)?{id:d.id,version:p?.changed||0}:null,
      who:owner,action:d.paused?"Отложено":job?.text||({ack:"Заключение рассмотрено",withdraw:"Запрос отозван"}[k]||""),
      actionMine:job?.assignee_id===u.id,
      mine:mine||(!tasks.length&&d.owner_id===u.id&&!d.paused&&u.permits("edit",d)),waiting,due,
      note:[progress,note].filter(Boolean).join(" · "),at:Math.max(p?.changed||0,e?.at||0,d.stage_at||d.created_at),
      unit:["request","reply","route","opinion"].includes(k)||(!k&&d.stage==="assessment")?"Рассмотрение":"Продажи"});
  }
  // Ожидание не даёт права открыть сделку, клиента или вложения.
  if(b==="review"&&u.hasRole("analyst")&&u.permits("review")&&!f.owner&&!f.stage&&!f.set&&["all","active"].includes(f.status)){
    for(const r of db.prepare(`SELECT w.kind,w.at,w.due,d.id,d.title,u.name FROM work_events w JOIN deals d ON d.id=w.deal_id
       LEFT JOIN users u ON u.id=d.owner_id WHERE w.employee=? AND w.kind IN ('clarify','review','ready')
       AND d.archived_at IS NULL AND d.outcome IS NULL AND d.stage IN ('assessment','approval','decision')
       AND NOT EXISTS(SELECT 1 FROM work_events x WHERE x.deal_id=d.id AND x.id>w.id)
       AND NOT EXISTS(SELECT 1 FROM contracts c WHERE c.deal_id=d.id)`).all(u.id)){
      if(ctx.all.some(d=>d.id===r.id)||f.q&&!r.title.toLowerCase().includes(f.q.toLowerCase()))continue;
      const wait=r.kind==="clarify";
      items.push({col:wait?"wait":"done",title:r.title,who:r.name,at:r.at,due:r.due,waiting:wait,
        action:wait?"Ожидаю уточнение":"Передано менеджеру",unit:"Продажи"});
    }
  }
  return items;
}
function servicing(u,b,{contracts,ledger,work,db}){
  const rows=b==="service"?require("./spa-progress").waiting(db,u,work,ledger):[];
  const push=(t,col,at)=>rows.push({col,title:t.label,action:t.text,who:t.assignee_name,due:t.due,at,
    mine:t.assignee_id===u.id,waiting:t.assignee_id!==u.id,unit:b==="spa"?"СПА":"Сопровождение",
    href:t.run?"/tasks?group="+t.group+"&run="+t.job:t.href});
  if(b==="service")for(const t of u.inbox.filter(t=>t.kind==="risk"))push(t,"risk");
  for(const c of contracts.all(u)){
    const l=ledger.read(c,undefined,true),s=work.state(u,"contract",c,l);
    if(b==="spa"?s.status==="normal":s.status==="accepted")continue;
    for(const t of u.inbox.filter(t=>t.href?.startsWith("/contracts/"+c.id+"#"))){
      const col=s.status==="pending"?"pending":s.status==="accepted"&&!l.overdue?"back":
        t.kind==="promise"?"promise":s.status==="accepted"&&s.progress?s.progress.col:t.kind==="service"?"service":t.kind==="payment"?"payment":"debt";
      push(t,col,s.status==="accepted"&&t.kind==="debt"?s.progress?.at||s.route.at:s.events[0]?.at);
      if(s.progress&&t.kind==="debt"&&l.overdue)rows.at(-1).note=s.progress.label;
    }
  }
  return rows;
}
function card(x){
  const tag=x.href?"a":"article";
  const mine=x.actionMine??x.mine;
  const state=x.action&&mine?"Вам":x.action&&x.waiting&&x.href?"У коллег":"";
  const age=x.at?days(x.at):null;
  return `<${tag} class="kcard flow-card"${x.drag?' draggable="true" data-phase-id="'+x.drag.id+'" data-version="'+x.drag.version+'"':""}${x.href?' href="'+esc(x.href)+'"':""}>
    <b>${esc(x.title)}</b>
    ${x.subtitle||x.amount?`<span class="muted">${esc([x.subtitle,x.amount?mln(x.amount):""].filter(Boolean).join(" · "))}</span>`:""}
    ${x.action?`<strong>${state?`<span class="flow-state ${mine?"mine":"waiting"}">${state}</span> `:""}${esc(x.action)}</strong>`:""}
    ${!x.action&&x.mine?`<span><span class="flow-state mine">Ваша сделка</span></span>`:""}
    ${x.note?`<span>${esc(x.note)}</span>`:""}
    <span class="flow-meta muted">${x.who?`<span>${esc(x.who)}</span>`:""}${age!==null?`<span title="С последнего события">${age?age+" дн. назад":"Менее суток"}</span>`:""}</span>
    ${x.due?`<span class="flow-date ${x.late?"ferr":"muted"}">${x.late?"Просрочено · ":"До "}${date(x.due)}</span>`:""}
  </${tag}>`;
}
function page(u,ctx,launch){
  const {url,f}=ctx,allowed=boards(u);
  const b=allowed.includes(url.searchParams.get("board"))?url.searchParams.get("board"):allowed[0];
  const salesView=b==="sales",deals=salesView||b==="review";
  const all=deals?applications(u,b,ctx):servicing(u,b,ctx);
  for(const x of all)x.late=!!x.due&&x.due<today();
  const filters={all:"Все",mine:"Мои действия",waiting:"Ожидаю коллег",late:"Просроченные"};
  const key=url.searchParams.get("focus"),focus=Object.hasOwn(filters,key)?key:"all";
  const pick=k=>all.filter(x=>k==="all"||x[k]);
  const group=url.searchParams.get("unit");
  const filtered=pick(focus);
  const list=filtered.filter(x=>!group||x.unit===group).sort((a,b)=>Number(b.late)-Number(a.late)||(a.due||"~").localeCompare(b.due||"~"));
  const link=(href,label,on)=>`<a href="${esc(href)}"${on?' aria-current="page"':""}>${esc(label)}</a>`;
  const tabs=allowed.map(k=>link("/deals?board="+k,names[k],k===b)).join("");
  const quick=Object.entries(filters).map(([k,title])=>{
    const params=new URLSearchParams(url.search);params.delete("unit");params.set("board",b);params.set("focus",k);
    return link("/deals?"+params,title+" · "+pick(k).length,k===focus);
  }).join("");
  const cols=Object.entries(columns[b]).map(([id,title])=>{
    const cards=list.filter(r=>r.col===id);
    const total=cards.reduce((sum,r)=>sum+(r.amount||0),0);
    return `<section class="kcol" id="${id}" data-count="${cards.length}"><header><h2>${title}</h2><span>${cards.length}${total?" · "+mln(total):""}</span></header>
      ${cards.map(card).join("")||'<p class="muted">Пока пусто</p>'}</section>`;
  }).join("");
  const lead=u.full||["director","head","sales","admin"].some(u.hasRole);
  const summary=lead&&list.length?`<details class="flow-summary"><summary>Загрузка и задержки</summary>${[...new Set(filtered.map(x=>x.unit))].map(unit=>{
    const set=filtered.filter(x=>x.unit===unit),timed=set.filter(x=>x.at);
    const drill=(k,label)=>{const q=new URLSearchParams(url.search);q.set("unit",unit);q.set("focus",k);return link("/deals?"+q,label,false)};
    return `<p><b>${unit}</b> · ${drill(focus,"всего "+set.length)} · ${drill("waiting","у коллег "+set.filter(x=>x.waiting).length)} · ${drill("late","просрочено "+set.filter(x=>x.late).length)} ${timed.length?" · с последнего события в среднем "+(timed.reduce((n,x)=>n+days(x.at),0)/timed.length).toFixed(1)+" дн.":""}</p>`;
  }).join("")}</details>`:"";
  return layout({user:u,title:names[b],active:"deals",body:`<div class="flow">
    <div class="head-row"><h1>${names[b]}</h1>${salesView&&ctx.canEdit?'<button type="button" class="btn primary" data-open="new-deal">Создать сделку</button>':""}</div>
    ${salesView&&ctx.canEdit?`<details class="panel launch-panel" id="new-deal"><summary>Новая сделка</summary>${launch()}</details>`:""}
    <nav class="flow-tabs" aria-label="Доски">${tabs}${link("/tasks/routes","Передачи",false)}${link(deals?"/deals/list":"/contracts",deals?"Список сделок":"Реестр договоров",false)}</nav>
    <nav class="flow-tabs flow-focus" aria-label="Участие">${quick}</nav>
    <div class="flow-tools">
    ${deals?`<details class="flow-search" ${f.q||f.owner||f.stage||f.set||f.status!=="all"?"open":""}><summary>Поиск и отбор</summary>${require("./views-list").filterBar("board",{...f,board:b,focus},ctx.users,ctx.all.length,ctx.rows.length)}</details>`:""}
    ${summary}
    ${list.length?'<label class="flow-empty"><input type="checkbox"> Показать пустые этапы</label>':""}
    </div>
    ${group?`<p>Отбор · ${esc(group)} <a href="/deals?board=${b}">Снять отбор</a></p>`:""}
    ${list.length?`<div class="board flow-board" tabindex="0" aria-label="Этапы работы">${cols}</div>`:'<p class="panel">Нет карточек по этим условиям. <a href="/deals?board='+b+'">Все этапы</a></p>'}
    ${list.some(x=>x.drag)?`<p class="muted">До рассмотрения этап можно сменить в карточке или перетащить сделку между открытыми этапами продаж.</p>
    <script>
    (()=>{
      const board=document.querySelector(".flow-board"),phases=${JSON.stringify(phases)};
      let source;
      board.addEventListener("dragstart",e=>{source=e.target.closest("[data-phase-id]")});
      board.addEventListener("dragend",()=>{source=null});
      for(const col of board.children){
        if(!phases.includes(col.id))continue;
        col.ondragover=e=>{if(source&&!col.contains(source)){e.preventDefault();col.classList.add("over")}};
        col.ondragleave=()=>col.classList.remove("over");
        col.ondrop=e=>{
          e.preventDefault();col.classList.remove("over");
          if(!source||col.contains(source))return;
          const form=document.createElement("form");
          form.method="post";form.action="/deals/"+source.dataset.phaseId+"/phase";
          for(const [name,value] of Object.entries({phase:col.id,version:source.dataset.version})){
            const input=document.createElement("input");input.type="hidden";input.name=name;input.value=value;form.append(input);
          }
          document.body.append(form);form.submit();
        };
      }
    })()
    </script>`:""}
    </div>`});
}
// Ожидание после передачи не расширяет доступ к карточке.
function routes(u,ctx){
  const {url,db,work,ledger}=ctx;
  const rows=[];
  for(const t of u.inbox){
    const deal=t.href?.match(/^\/deals\/(\d+)#/);
    const contract=t.href?.match(/^\/contracts\/(\d+)#/);
    const kind=deal?"deal":contract?"contract":null;
    const id=Number((deal||contract)?.[1]);
    if(!kind||!["review","approval","decision","contract","service","debt","payment"].includes(t.kind))continue;
    const events=work.history(kind,id);
    const last=events.find(e=>kind==="deal"||["assign","refer","accept","return","cancelReferral"].includes(e.kind));
    if(!last&&t.kind!=="service")continue;
    if(contract&&t.kind==="payment"&&last?.kind!=="return")continue;
    const status=({request:"КМ → Рассмотрение",clarify:"Уточнение у КМ",reply:"Ответ КМ → Рассмотрение",review:"Заключение у КМ",
      route:"Согласование служб",opinion:"Согласование служб",ready:"К решению",revise:"Возврат на доработку",
      approved:"Подготовка договора",handoff:"Подписание",assign:"Мониторинг",refer:"Передача в СПА",accept:"На контроле СПА",return:"Возврат в сопровождение",cancelReferral:"Направление отозвано"})[last?.kind];
    if(!status&&t.kind!=="service")continue;
    rows.push({title:t.label,action:t.text,who:t.assignee_name,href:t.href,mine:t.assignee_id===u.id,waiting:t.assignee_id!==u.id,
      unit:status||"Передача договора",due:t.due,at:last?.at});
  }
  if(u.hasRole("analyst")&&u.permits("review"))rows.push(...applications(u,"review",{...ctx,rows:[]}).filter(x=>!x.href));
  for(const x of require("./spa-progress").waiting(db,u,work,ledger)){
    if(!rows.some(y=>y.title===x.title&&y.unit==="На контроле СПА"))rows.push(x);
  }
  const filters={all:"Все",mine:"Мои действия",waiting:"У коллег",late:"Просрочено"};
  const q=url.searchParams;
  const choice=Object.hasOwn(filters,q.get("state"))?q.get("state"):"all";
  for(const x of rows)x.late=!!x.due&&x.due<today();
  const pick=k=>rows.filter(x=>k==="all"||x[k]);
  const list=pick(choice).sort((a,b)=>Number(b.late)-Number(a.late)||(a.due||"~").localeCompare(b.due||"~"));
  const link=require("./control").link;
  const body=`<div class="ctl routes"><a class="ctl-back" href="/tasks">← Задачи</a><h1>Передачи между подразделениями</h1>
    <nav class="ctl-tabs flow-focus" aria-label="Участие в передаче">${Object.entries(filters).map(([k,name])=>link("/tasks/routes",q,{state:k},name+" · "+pick(k).length,choice===k)).join("")}</nav>
    ${list.length?list.map(x=>{
      const tag=x.href?"a":"div";
      return `<article><${tag} class="ctl-line" ${x.href?'href="'+esc(x.href)+'"':""}>
      <span><strong>${esc(x.title)}</strong><span class="route-action">${esc(x.action)}</span><span class="route-unit">${esc(x.unit)}</span></span>
      <span><span class="route-owner">${x.mine?"Ваш шаг":esc(x.who||"Не назначен")}</span><span class="${x.late?"ferr":"muted"}">${x.due?"Срок "+date(x.due):"Без срока"}${x.at?(days(x.at)?" · "+days(x.at)+" дн. с передачи":" · Передано менее суток назад"):""}</span></span></${tag}></article>`;
    }).join(""):"<p>По этому отбору передач нет.</p>"}
    <nav class="ctl-tabs">${boards(u).map(k=>`<a href="/deals?board=${k}">${names[k]}</a>`).join("")}</nav></div>`;
  return layout({user:u,title:"Передачи",active:"tasks",body});
}
module.exports={routes,page,boards,selector,phase,init,change};
