const {esc}=require("./http");
const {layout}=require("./views");
const {today,addDays}=require("./tasks");
const delays={miss:"Повторить звонок",docs:"Проверить документы",later:"Связаться повторно",review:"Проверить результат"};
const signals={yellow:"Жёлтая зона",event:"Внешнее событие за месяц"};
const special={first:"Срок первого звонка",escalate:"Контроль руководителя"};
const defaults=()=>({
  first:0,escalate:0,yellow:true,event:true,miss:1,docs:1,later:1,review:1,
  ...Object.fromEntries(require("./tracker").fields.map(([id,,min])=>[id,min]))
});
const triggered=(rules,zone,event)=>zone==="red"||zone==="yellow"&&rules.yellow||!!event&&rules.event;
const questions=rules=>require("./tracker").fields.filter(([id])=>rules[id]);
const allowed=u=>u.permits("manage");
function store(db){
  db.exec(`CREATE TABLE IF NOT EXISTS tracker_rules(
    id INTEGER PRIMARY KEY, body TEXT NOT NULL, employee INTEGER NOT NULL REFERENCES users(id),
    actor INTEGER NOT NULL REFERENCES users(id), at INTEGER NOT NULL)`);
  const latest=db.prepare("SELECT id,body FROM tracker_rules ORDER BY id DESC LIMIT 1");
  const decode=r=>({version:r?.id||0,...defaults(),...JSON.parse(r?.body||"{}")});
  const read=()=>decode(latest.get());
  const check=(ok,message,status=400)=>{if(!ok)throw Object.assign(Error(message),{status});};
  function save(u,f){
    check(allowed(u),"Нет доступа к настройкам.",403);
    db.exec("BEGIN IMMEDIATE");
    try{
      const current=read();
      check(f.version===String(current.version),"Правила уже изменились. Сверьте действующую версию.",409);
      const next=defaults();
      if(f.restore!==undefined){
        const prev=db.prepare("SELECT id,body FROM tracker_rules WHERE id=?").get(f.restore);
        check(f.restore==="0"||prev,"Версия не найдена.");
        if(prev)Object.assign(next,JSON.parse(prev.body));
      }else{
        for(const [key,value] of Object.entries(next)){
          if(typeof value==="boolean"){
            check(["1","0"].includes(f[key]),"Проверьте правила мониторинга.");
            next[key]=f[key]==="1";
          }else{
            const n=Number(f[key]);
            const valid=Object.hasOwn(delays,key)?n>=0&&n<=90:key==="first"?n===0||n>=4&&n<=29:
              key==="escalate"?n>=0&&n<=90:n===0||n>=4&&n<=365;
            check(/^\d{1,3}$/.test(f[key])&&valid,"Проверьте поле «"+label(key)+"».");
            next[key]=n;
          }
        }
      }
      const changed=Object.keys(next).some(k=>next[k]!==current[k]);
      if(changed)db.prepare("INSERT INTO tracker_rules(body,employee,actor,at) VALUES(?,?,?,?)")
        .run(JSON.stringify(next),u.id,u.actorId,Date.now());
      db.exec("COMMIT");
      return changed;
    }catch(e){db.exec("ROLLBACK");throw e;}
  }
  function page(u,error=""){
    const r=read(),fields=require("./tracker").fields;
    const history=db.prepare("SELECT t.*,u.name FROM tracker_rules t JOIN users u ON u.id=t.employee ORDER BY t.id DESC").all();
    const version=`<input type="hidden" name="version" value="${r.version}">`;
    const number=(id,max)=>`<label class="rule-line">${label(id)}<input type="number" min="0" max="${max}" name="${id}" value="${r[id]}" required></label>`;
    const switcher=id=>`<label class="rule-line">${label(id)}<select name="${id}"><option value="1">Создавать</option><option value="0" ${r[id]?"":"selected"}>Не создавать</option></select></label>`;
    const restore=id=>`<form action="/tasks/rules" method="post">${version}<button class="btn" name="restore" value="${id}" data-confirm="Заменить текущие правила выбранной версией?">${id?"Восстановить версию "+id:"Вернуть исходные правила"}</button></form>`;
    return layout({user:u,active:"tasks",title:"Правила трекера",body:`<div class="rule-editor">
      <a class="ct-back" href="/tasks">← Задачи</a>
      <h1>Правила трекера</h1>${error?`<p class="ferr" role="alert">${esc(error)}</p>`:""}
      <p>Версия ${r.version} · для всех подразделений. Сроки считаются в календарных днях. Назначенные даты сохранятся.</p>
      <form method="post" action="/tasks/rules" data-rule-editor>${version}
      <section class="panel"><h2>Сроки контактов</h2>
      <p>Первый звонок — с 4-го по 29-й день просрочки. Укажите номер дня или 0, чтобы оставить звонок без срока.</p>
      ${number("first",29)}
      <p>Через сколько дней предложить следующее действие. 0 — сегодня. Сотрудник сможет изменить дату.</p>
      ${Object.keys(delays).map(id=>number(id,90)).join("")}
      </section>
      <details class="panel"><summary>Вопросы при просрочке · <span data-rule-count>${questions(r).length}</span> из ${fields.length}</summary>
        <p>С какого дня спрашивать при контакте. 0 — отключить, от 4 до 365 — включить. При недозвоне вопросы не задаются.</p>
        ${fields.map(([id])=>number(id,365)).join("")}
      </details>
      <details class="panel"><summary>Автозадачи мониторинга</summary>
        <p>Красная зона всегда требует проверки. Достаточно одного включённого основания. Изменение сразу обновит очередь сигналов без удаления истории и созданных поручений.</p>
        ${Object.keys(signals).map(switcher).join("")}
      </details>
      <details class="panel"><summary>Контроль руководителя</summary>
        <p>С какого дня задержки выделять задачу в разделе «Все». 0 — выключить. Исполнитель остаётся прежним.</p>
        ${number("escalate",90)}
      </details>
      <div class="rule-save"><button class="btn primary" data-confirm="Применить правила ко всем подразделениям?">Сохранить правила</button>
        <span role="status" data-rule-changes></span></div>
      </form>
      ${history.length?`<details class="panel"><summary>История и восстановление</summary>${history.map((item,i)=>{
        const cur=decode(item),prior=decode(history[i+1]);
        const changes=Object.keys(defaults()).filter(k=>cur[k]!==prior[k]);
        return `<article><b>Версия ${item.id} · ${esc(item.name)}</b> · ${new Date(item.at).toLocaleString("ru-RU",{timeZone:"Europe/Moscow"})}
        ${changes.map(k=>`<p>${label(k)} · ${show(prior[k])} → ${show(cur[k])}</p>`).join("")}${i?restore(item.id):""}</article>`;
      }).join("")}${restore(0)}</details>`:""}
    </div>`});
  }
  return {read,page,save};
}
function label(id){return special[id]||delays[id]||signals[id]||require("./tracker").fields.find(f=>f[0]===id)[1];}
const show=v=>typeof v==="boolean"?(v?"вкл.":"выкл."):v;
const dates=r=>Object.fromEntries(Object.keys(delays).map(k=>[k,addDays(today(),r[k])]));
module.exports={store,defaults,triggered,allowed,dates};
