const { createHash, randomUUID } = require("node:crypto");
const { can } = require("./auth");
const { PIPE } = require("./deal-filter");
const roles = {
  manager: ["Клиентский менеджер", "own", "read edit tasks"],
  head: ["Руководитель подразделения", "unit", "read transfer tasks"],
  sales: ["Коммерческий директор", "company", "read tasks"],
  analyst: ["Андеррайтер", "own", "read review"],
  monitor: ["Специалист мониторинга", "own", "read tasks portfolio upload"],
  spa: ["Специалист СПА", "own", "read tasks portfolio"],
  director: ["Руководитель компании", "company", "read transfer tasks portfolio committee"],
  admin: ["Администратор", "company", "read transfer manage"]
};
const rights = {read:"Просмотр сделок",edit:"Ведение продаж",tasks:"Работа с задачами",transfer:"Передача ответственности",
  review:"Заключение по заявке",portfolio:"Мониторинг",upload:"Загрузка портфеля",map:"Изменение и возврат карты",committee:"Решения по исключениям клиентов",kpa:"Регистрация поручений КПА",manage:"Управление правами"};
const day = () => new Date().toLocaleDateString("sv-SE",{timeZone:"Europe/Moscow"});
const hash = token => createHash("sha256").update(token).digest("hex");
function check(ok, message="Проверьте назначение и срок действия.") {
  if (!ok) throw Object.assign(new Error(message), {status:400});
}
function organization(db, demo=false) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS org_units(id INTEGER PRIMARY KEY, name TEXT UNIQUE NOT NULL, parent INTEGER REFERENCES org_units, branch INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS staff(id INTEGER PRIMARY KEY REFERENCES users, unit INTEGER NOT NULL REFERENCES org_units, synthetic INTEGER DEFAULT 0);
    CREATE TABLE IF NOT EXISTS assignments(id INTEGER PRIMARY KEY, employee INTEGER NOT NULL REFERENCES staff, role TEXT NOT NULL, unit INTEGER NOT NULL REFERENCES org_units,
      position TEXT NOT NULL, scope TEXT NOT NULL, start TEXT NOT NULL, end TEXT NOT NULL, manager INTEGER REFERENCES staff);
    CREATE TABLE IF NOT EXISTS grants(subject TEXT, action TEXT, allowed INTEGER NOT NULL, PRIMARY KEY(subject,action));
    CREATE TABLE IF NOT EXISTS trial_accounts(
      actor INTEGER PRIMARY KEY REFERENCES users ON DELETE CASCADE,
      assignment INTEGER NOT NULL REFERENCES assignments);
    CREATE TABLE IF NOT EXISTS role_views(token TEXT PRIMARY KEY REFERENCES sessions(token_hash) ON DELETE CASCADE, assignment INTEGER NOT NULL REFERENCES assignments);
    CREATE TABLE IF NOT EXISTS org_log(id INTEGER PRIMARY KEY, at TEXT DEFAULT CURRENT_TIMESTAMP, actor INTEGER, employee INTEGER, role TEXT, action TEXT, detail TEXT);
    CREATE TABLE IF NOT EXISTS deal_units(deal INTEGER PRIMARY KEY REFERENCES deals ON DELETE CASCADE, unit INTEGER REFERENCES org_units);
  `);
  const query = sql => db.prepare(sql);
  const all = (sql,...args) => query(sql).all(...args);
  const get = (sql,...args) => query(sql).get(...args);
  const run = (sql,...args) => query(sql).run(...args);
  function atomic(fn) {
    db.exec("SAVEPOINT org_change");
    try {const value=fn(); db.exec("RELEASE org_change"); return value;}
    catch(e){db.exec("ROLLBACK TO org_change; RELEASE org_change"); throw e;}
  }
  const audit = (u,action,detail="") => run("INSERT INTO org_log(actor,employee,role,action,detail) VALUES(?,?,?,?,?)",
    u.actorId || u.id,u.id,u.viewRole || u.role,action,String(detail));
  const active = (d=day()) => all("SELECT a.* FROM assignments a JOIN users u ON a.employee=u.id WHERE u.disabled=0 AND ? BETWEEN start AND end",d);
  function assign(f) {
    const {role,start,end}=f, employee=+f.employee, manager=+f.manager||null;
    const valid = s => /^\d{4}-\d\d-\d\d$/.test(s) && Number.isFinite(Date.parse(s)) && new Date(s).toISOString().slice(0,10)===s;
    check(Object.hasOwn(roles,role) && valid(start) && valid(end) && start<=end);
    check(get("SELECT id FROM staff WHERE id=?",employee) && get("SELECT id FROM org_units WHERE id=?",+f.unit));
    const scope=f.scope || roles[role][1];
    check(["own","unit","branch","company"].includes(scope));
    check(!manager || get("SELECT id FROM staff WHERE id=?",manager));
    const rows=all("SELECT * FROM assignments WHERE start<=? AND end>=?",end,start);
    for(const a of rows.filter(a=>a.employee===employee)) {
      check(a.manager===manager,"У сотрудника уже есть другое подчинение на этот срок.");
      check(a.role!==role || a.unit!==+f.unit,"Такое назначение уже действует.");
    }
    for(const date of new Set([start,...rows.map(a=>a.start).filter(s=>s>=start)])) {
      const links=new Map(rows.filter(a=>a.start<=date && date<=a.end).map(a=>[a.employee,a.manager]));
      const seen=new Set([employee]);
      for(let m=manager;m;m=links.get(m)){check(!seen.has(m),"Цикл подчинения.");seen.add(m);}
    }
    return run("INSERT INTO assignments(employee,role,unit,position,scope,start,end,manager) VALUES(?,?,?,?,?,?,?,?)",employee,role,+f.unit,String(f.position||roles[role][0]).trim(),scope,start,end,manager).lastInsertRowid;
  }
  function seed(deals){
    if(!demo || get("SELECT id FROM staff WHERE synthetic=1"))return;
    atomic(()=>{
      const units=["Восток","Запад"].map(n=>run("INSERT INTO org_units(name,branch) VALUES(?,1)","Демо · "+n).lastInsertRowid);
      for(const [index,role] of [...Object.keys(roles),"manager"].entries()){
        const unit=units[+(index===8)], name=["Анна Демо","Борис Демо","Вера Демо","Глеб Демо","Дарья Демо","Егор Демо","Жанна Демо","Иван Демо","Кира Демо"][index];
        const id=run("INSERT INTO users(name,email,role,pass_hash) VALUES(?,?,'curator','!')",name,randomUUID()+"@demo.invalid").lastInsertRowid;
        run("INSERT INTO staff VALUES(?,?,1)",id,unit);
        assign({employee:id,role,unit,start:"2000-01-01",end:"9999-12-31"});
        // Только исходные условные сделки без владельца на стенде.
        const stages={manager:index===8?"application":"decision",analyst:"assessment",monitor:"monitoring",spa:"overdue_30plus"};
        if(stages[role]){
          const d=deals.list().find(d=>d.demo && !d.owner_id && !d.archived_at && !d.outcome && d.stage===stages[role]);
          if(d){
            deals.setOwner(d.id,id,null,null,name);
            run("INSERT INTO deal_units VALUES(?,?)",d.id,unit);
          }
        }
      }
    });
  }

  function change(u,f) {
    return atomic(()=>{
      const {permission:action,subject,op}=f;
      if(op==="permissions"){
        const changes=Object.keys(f).filter(k=>k.startsWith("right_"));
        check(changes.length,"Выберите права для изменения.");
        let count=0;
        for(const field of changes){
          const permission=field.slice(6);
          check(Object.hasOwn(rights,permission) && ["yes","no","default"].includes(f[field]));
          const previous=f["was_"+permission];
          if(previous===f[field])continue;
          const old=get("SELECT allowed FROM grants WHERE subject=? AND action=?",subject,permission);
          check(previous===(old ? old.allowed?"yes":"no" : "default"),"Права уже изменены другим участником. Обновите страницу и проверьте настройки.");
          change(u,{op:"permission",subject,permission,value:f[field]});
          count++;
        }
        return count;
      }else if(op==="permission"){
        check(Object.hasOwn(rights,action) && ["yes","no","default"].includes(f.value));
        const [type,key]=String(subject).split(":");
        check(subject===type+":"+key && (type==="role" ? Object.hasOwn(roles,key) : type==="staff" && key===String(+key) && get("SELECT id FROM staff WHERE id=?",+key)));
        check(action!=="manage" || type==="staff" || key==="admin","Управление правами делегируется персонально.");
        check(!(action==="manage" && (key==="admin" || +key===u.id)),"Нельзя изменить собственный административный доступ.");
        if(f.value==="default")run("DELETE FROM grants WHERE subject=? AND action=?",subject,action);
        else run("INSERT OR REPLACE INTO grants VALUES(?,?,?)",subject,action,+(f.value==="yes"));
      }else if(op==="unit"){
        check(f.name?.trim(),"Укажите название подразделения.");
        check(!f.parent || f.parent==="0" || get("SELECT id FROM org_units WHERE id=?",+f.parent),"Выберите существующее подразделение.");
        check(!get("SELECT id FROM org_units WHERE name=?",f.name.trim()),"Подразделение с таким названием уже есть. Укажите другое название.");
        run("INSERT INTO org_units(name,parent,branch) VALUES(?,?,?)",f.name.trim(),+f.parent||null,+(f.branch==="1"));
      }else if(op==="assign"){
        check(get("SELECT id FROM users WHERE id=? AND disabled=0",+f.employee));
        run("INSERT OR IGNORE INTO staff(id,unit) VALUES(?,?)",+f.employee,+f.unit);
        assign({...f,end:f.end||"9999-12-31"});
      }else if(op==="end"){
        const a=get("SELECT * FROM assignments WHERE id=?",+f.assignment);
        check(a && a.employee!==u.id && a.end>=day());
        run("UPDATE assignments SET end=? WHERE id=?",new Date(Date.parse(day())-86400000).toISOString().slice(0,10),a.id);
      }else check(false);
      audit(u,op,JSON.stringify({subject,action,value:f.value,employee:f.employee,role:f.role,assignment:f.assignment,unit:f.unit}));
    });
  }
  function context(actor,token) {
    if(!actor)return null;
    // Отдельные входы участников теста закреплены за одним демосотрудником.
    const trial=!!token && actor.email?.toLowerCase().endsWith("@trial.talk.test");
    const fixed=trial && demo && get(`SELECT a.* FROM trial_accounts t JOIN assignments a ON a.id=t.assignment
      JOIN staff s ON s.id=a.employee JOIN users m ON m.id=s.id
      WHERE t.actor=? AND s.synthetic=1 AND m.disabled=0 AND a.role!='admin' AND ? BETWEEN a.start AND a.end`,actor.id,day());
    if(trial&&!fixed)return null;
    const view=fixed || demo && token && get("SELECT a.* FROM role_views v JOIN assignments a ON a.id=v.assignment WHERE v.token=?",hash(token));
    const id=view ? view.employee : actor.id;
    const staff=get("SELECT * FROM staff WHERE id=?",id);
    const full=!!(demo && token && !view);
    const limited=!!staff && !full;
    const rows=active(), assignments=rows.filter(a=>a.employee===id && (!view||a.id===view.id));
    const profile=view ? get("SELECT id,name,email,role FROM users WHERE id=?",id) : actor;
    const u={...profile,actorId:actor.id,full,limited,demo:demo && !!token && !trial,viewRole:view?.role,viewLabel:view && roles[view.role][0]};
    const flags=new Map(all("SELECT * FROM grants").map(g=>[g.subject+"/"+g.action,g.allowed]));
    const units=new Map(all("SELECT * FROM org_units").map(x=>[x.id,x]));
    const people=new Map(all("SELECT u.id,u.disabled,s.unit FROM users u LEFT JOIN staff s ON s.id=u.id").map(x=>[x.id,x]));
    const assigned=new Set(rows.map(a=>a.employee));
    const locations=new Map(all("SELECT * FROM deal_units").map(x=>[x.deal,x.unit]));
    const unitOf=d=>locations.get(d.id)||people.get(d.owner_id)?.unit;
    const chain=unit=>{const out=[];while(unit && units.has(unit) && !out.includes(unit)){out.push(unit);unit=units.get(unit).parent;}return out;};
    function inScope(a,d){
      // Руководитель продаж видит в компании только воронку, включая отказы на её стадиях.
      if(a.role==="sales" && d.stage && !PIPE.includes(d.stage))return false;
      if(a.scope==="company")return true;
      if(a.scope==="own")return d.owner_id===id;
      const root=a.scope==="branch"?chain(a.unit).find(k=>units.get(k).branch):a.unit;
      return !!root && chain(unitOf(d)).includes(root);
    }
    const allow=(a,key)=>!!(flags.get("staff:"+id+"/"+key) ?? flags.get("role:"+a.role+"/"+key) ?? roles[a.role][2].split(" ").includes(key));
    u.hasRole=role=>assignments.some(a=>a.role===role && allow(a,"read"));
    u.unassigned=d=>!d.owner_id || people.get(d.owner_id)?.disabled || (people.get(d.owner_id)?.unit && !assigned.has(d.owner_id));
    u.permits=(key,d)=>{
      if(full)return true;
      if(!limited){
        if(key==="manage")return actor.role==="admin";
        if(key==="upload")return can(actor,"ews.upload");
        if(key==="map")return can(actor,"deals.edit");
        if(key==="kpa"||key==="committee")return false;
        return ["read","portfolio"].includes(key)||can(actor,"deals.edit");
      }
      return assignments.some(a=>allow(a,key) && (key==="read"||allow(a,"read")) &&
        (!["manage","map","committee"].includes(key)||a.scope==="company") &&
        (!d || (inScope(a,d) && (!u.unassigned(d)|| (allow(a,"transfer") && (unitOf(d)||["admin","director"].includes(a.role)))))));
    };
    u.access=key=>{
      const action={"deals.edit":"edit","ews.upload":"upload","users.view":"manage"}[key];
      if(action)return u.permits(action);
      if(!limited)return can(actor,key);
      return key==="pages.view" || (["calc.use","calc.extract"].includes(key) && u.permits("read"));
    };
    u.visible=d=>!!d && u.permits("read",d);
    u.taskVisible=(t,d)=>u.visible(d) && (!limited || t.assignee_id===id || assignments.some(a=>a.scope!=="own" && allow(a,"read") && inScope(a,d)));
    u.allPortfolio= !limited || assignments.some(a=>a.scope==="company" && allow(a,"read") && allow(a,"portfolio"));
    if(limited && !u.allPortfolio) {
      u.codes=new Set(all("SELECT d.id,d.owner_id,d.stage,c.client_code FROM deals d JOIN clients c ON c.id=d.client_id WHERE c.client_code IS NOT NULL").filter(d=>u.permits("portfolio",d)).map(d=>d.client_code));
    }
    u.candidate=(uid,key)=>{
      const p=people.get(uid);
      if(!p||p.disabled)return false;
      if(!p.unit)return !limited && (full || can(get("SELECT role FROM users WHERE id=?",uid),"deals.edit"));
      if(limited && !assignments.some(a=>allow(a,key) && inScope(a,{owner_id:uid})))return false;
      const granted=(a,k)=>flags.get("staff:"+uid+"/"+k) ?? flags.get("role:"+a.role+"/"+k) ?? roles[a.role][2].split(" ").includes(k);
      return rows.some(a=>a.employee===uid && granted(a,"read") && granted(a,key==="transfer"?"edit":"tasks"));
    };
    return u;
  }
  function switchView(u,token,id) {
    check(u.demo);
    if(id){
      const a=active().find(a=>a.id===+id);
      check(a && get("SELECT id FROM staff WHERE id=? AND synthetic=1",a.employee));
      run("INSERT OR REPLACE INTO role_views VALUES(?,?)",hash(token),a.id);
    }else run("DELETE FROM role_views WHERE token=?",hash(token));
    audit(u,"view",id||"full");
  }
  function transfer(u,d,f,deals,tasks) {
    return atomic(()=>{
      const current=deals.get(d.id),to=+f.owner_id;
      check(u.permits("transfer",current) && u.candidate(to,"transfer"),"Выберите доступного владельца.");
      check(current.owner_id===d.owner_id && ((!u.limited && !u.full && f.previous===undefined) || String(current.owner_id||"")===f.previous),"Ответственный изменён. Обновите карточку.");
      const person=get("SELECT * FROM users WHERE id=?",to);
      const pending=tasks.byDeal(d.id).filter(t=>!t.done_at);
      const target=get("SELECT unit FROM staff WHERE id=?",to);
      if(target)run("INSERT OR REPLACE INTO deal_units VALUES(?,?)",d.id,target.unit);
      else run("DELETE FROM deal_units WHERE deal=?",d.id);
      const next={...current,owner_id:to};
      const eligible=(uid,key)=>{
        const account=get("SELECT id,name,email,role FROM users WHERE id=?",uid);
        if(!account || !get("SELECT id FROM staff WHERE id=?",uid))return !!account && !u.limited;
        return context(account).permits(key,next);
      };
      check(eligible(to,"edit"));
      for(const t of pending){
        const uid=+f["task_"+t.id];
        check(u.taskVisible(t,d) && u.candidate(uid,"tasks") && eligible(uid,"tasks"),"Для каждой задачи выберите доступного исполнителя.");
        run("UPDATE tasks SET assignee_id=? WHERE id=?",uid,t.id);
        audit(u,"task:"+t.id,t.assignee_id+" → "+uid);
      }
      audit(u,"owner:"+d.id,d.owner_id+" → "+to);
      return deals.setOwner(d.id,to,u.actorId,d.owner_name||d.owner_email,person.name||person.email);
    });
  }
  return {seed,context,assign,change,active,audit,switchView,transfer,all,day};

}
module.exports={organization,roles,rights,day};
