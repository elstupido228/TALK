const {esc}=require("./http");
const {mln,fdate}=require("./format");
const {money}=require("./servicing");
const {today}=require("./tasks");
const {myTasksPanel}=require("./views-tasks");
const {filterDeals,PIPE,STUCK_DAYS,statusOf}=require("./deal-filter");
const stages=require("./stages");

const sum=rows=>mln(rows.reduce((n,d)=>n+(d.amount_mln||0),0));
const tile=(href,label,n,sub)=>`<a class="tile" href="${href}"><span>${esc(label)}</span><b>${n}</b><small>${esc(sub)}</small></a>`;
const row=(href,label,value)=>`<a class="ct-row" href="${href}"><span>${esc(label)}</span><b>${esc(String(value))}</b></a>`;
const section=(title,body)=>`<section class="panel"><h2>${esc(title)}</h2>${body}</section>`;
const tiles=(...items)=>`<div class="tiles4">${items.join("")}</div>`;
function access(a){
  if(!a)return section("Управление доступом","<p>Нет права на изменение назначений.</p>");
  return section("Сотрудники и доступ",
    row("/roles?tab=people","Проверить права сотрудника",a.people+" с назначениями")+
    row("/roles?tab=org","Структура и назначения","Подразделения · "+a.units+" / Назначения · "+a.assignments)+
    row("/roles?tab=roles","Настроить права ролей","Роли")+
    row("/roles?tab=matrix","Сравнить полномочия","Матрица")+
    row("/clients/rating","Коммерческий рейтинг","Веса и ограничения")+
    row("/tasks/rules","Правила трекера","Сроки, вопросы и автозадачи")+
    row("/roles?tab=log","Проверить изменения","Журнал")+
    `<p class="muted">Сотрудников с персональными настройками · ${a.exceptions}</p>`);
}

function workload(user,m,active){
  const people=new Map();
  for(const t of m.queue){
    if(!t.assignee_id)continue;
    const a=people.get(t.assignee_id)||{name:t.assignee_name||t.assignee_email||"Сотрудник",total:0,late:0};
    a.total++;
    if(t.due&&t.due<today())a.late++;
    people.set(t.assignee_id,a);
  }
  const rows=[...people].sort((a,b)=>b[1].late-a[1].late||b[1].total-a[1].total)
    .map(([id,a])=>row("/tasks?all=1&amp;employee="+id,a.name,`${a.total} в работе · ${a.late} просрочено`));
  const free=active.filter(d=>user.unassigned(d)&&user.permits("transfer",d));
  return section("Загрузка подразделения",rows.join("")||"<p>Открытых поручений нет.</p>")+
    (free.length?section("Назначить ответственного · "+free.length,free.map(d=>row("/deals/"+d.id+"#responsible",d.title,"Сделка №"+d.id)).join("")):"");
}

function comparison({day,changes},empty){
  if(!changes.length)return section("Просрочка за неделю","<p>Нет графиков для сравнения.</p>");
  const delta=changes.reduce((n,c)=>n+c.delta,0);
  const signed=n=>(n>0?"+":"")+money(n);
  const rows=changes.filter(c=>c.delta).sort((a,b)=>Math.abs(b.delta)-Math.abs(a.delta));
  return section("Просрочка за неделю",`<p>${fdate(day)} — ${fdate(today())} · <b>${delta?signed(delta):"Без изменений"}</b></p>
    ${rows.length?`<details><summary>По договорам · ${rows.length}</summary>${rows.map(c=>row("/contracts/"+c.id+"#payments","№ "+c.number,signed(c.delta))).join("")}</details>`:""}
    <p class="muted">Расчёт по текущим графикам и поступлениям. Исключено без графика · ${empty}.</p>`);
}

function workspace(user,m){
  const body=()=>{
    if(m.role==="admin")return access(m.access)+(user.exercises?row("/tasks/examples","Учебные примеры","Подготовить или повторить"):"");
    const active=m.deals.filter(d=>statusOf(d)==="active");
    const queue=myTasksPanel(m.queue,user,m.team,true);
    const set=name=>filterDeals(m.deals,{set:name,status:"active"});
    const pipe=set("pipe"),won=set("contract"),stuck=set("stuck");
    const sales=tile("/deals/list?set=pipe","В работе до выдачи",pipe.length,sum(pipe));
    const signed=tile("/deals/list?set=contract","Заключено за месяц",won.length,sum(won)+" · по дате подписи");
    const late=tile("/tasks?all=1","Просроченные задачи",m.lateTasks,"по доступным задачам");
    const debt=tile("/contracts?status=late","В просрочке",m.lateContracts.length,m.debt);
    const long=m.lateContracts.filter(l=>l.dpd>=30);
    const severe=tile("/contracts?status=long","От 30 дней",long.length,money(long.reduce((n,l)=>n+l.overdue,0)));
    const empty=m.portfolio.filter(c=>!c.ledger.version).length;
    const gaps=tile("/contracts?status=empty","Без графика",empty,"Долг неизвестен");
    const rate=m.keyRate?.data;
    const rateLine=rate?`<p class="muted">Ставка ЦБ · ${rate.rate.toLocaleString("ru-RU")}% с ${fdate(rate.since)}${rate.sandbox_note?" · условное значение":""}</p>`:"";
    switch(m.role){
      case "manager":
        return queue+(m.clientCount?section("Мои клиенты",row("/clients?owner=mine","Закреплено за мной",m.clientCount)):"")+tiles(sales,signed,debt,late)+section("Текущие заявки",
          pipe.slice(0,5).map(d=>row("/deals/"+d.id,d.title,stages.find(s=>s.id===d.stage)?.title||d.stage)).join("")||"<p>Новых заявок пока нет.</p>")+rateLine;
      case "head":
        return (m.clientCount?section("Распределение клиентов",row("/clients?owner=free","Без менеджера",m.clientCount)):"")+workload(user,m,active)+queue+tiles(sales,signed,debt);
      case "sales":
        return tiles(sales,signed,tile("/deals/list?set=stuck&amp;sort=days","Дольше "+STUCK_DAYS+" дней",stuck.length,"на одной стадии"))+
          section("Продажи по стадиям",PIPE.map(id=>{
            const ds=pipe.filter(d=>d.stage===id);
            return row("/deals/list?stage="+id,id==="contract"?"Ожидают подписания":stages.find(s=>s.id===id).title,ds.length+" · "+sum(ds));
          }).join(""))+queue+rateLine;
      case "analyst":
        return queue+section("Материалы для оценки",active.filter(d=>require("./underwriting").stages.includes(d.stage)).map(d=>
          row("/deals/"+d.id+"#docs",d.title,d.cls?"Класс "+d.cls+" · Документы":"Документы заявки")).join("")||"<p>Нет заявок на оценку.</p>");
      case "monitor":
        return queue+tiles(debt,severe,gaps)+section("Контроль договоров",
          row("/contracts?status=short","Техническая задержка","1–3 дня")+
          row("/contracts?status=work","Работа с клиентом","4–29 дней")+
          (user.permits("portfolio")?row("/monitoring","Мониторинг портфеля","Открыть карту"):""));
      case "spa": {
        const shown=new Set(m.queue.slice(0,5).map(t=>t.href));
        const other=m.portfolio.filter(c=>!shown.has("/contracts/"+c.id+"#work"));
        const links=other.map(c=>row("/contracts/"+c.id+"#work",c.name+" · № "+c.number,
          !c.ledger.version?"Нет графика":c.ledger.overdue?money(c.ledger.overdue):"Без просрочки")).join("");
        return queue+section("Договоры СПА",links+row("/contracts","Открыть реестр","Всего · "+m.portfolio.length));
      }
      case "director":
        return tiles(tile("/contracts","Договоры",m.portfolio.length,"в портфеле"),debt,severe)+
          comparison(m.comparison,empty)+section("Продажи и исполнение",row("/deals/list?set=contract","Подписано за месяц",won.length+" · "+sum(won))+
            row("/contracts?status=empty","Договоры без графика",empty)+row("/tasks?all=1","Просроченные задачи",m.lateTasks))+queue;
      default:return queue;
    }
  };
  return `<div class="role-home" data-workspace="${esc(m.role)}">${body()}${require("./control").lead(user)?row("/tasks/control","Контроль исполнения","Сроки и результаты"):""}${user.permits("transfer")?row("/handover","Передача дел","Замещение и возврат"):""}</div>`;
}
module.exports={workspace};
