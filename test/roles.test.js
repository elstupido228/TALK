const {test}=require("node:test");
const assert=require("node:assert/strict");
const {open}=require("../app/db");
const {createAuth,ROLES}=require("../app/auth");
const {organization,roles}=require("../app/organization");
const {createApp}=require("../app/server");
const password=require("node:crypto").randomUUID();
async function setup(t,demo,filesDir){
  const db=open(":memory:"), auth=createAuth(db);
  for(const role of ROLES)auth.upsertUser({email:role+"@example.test",name:role,password,role});
  const all=[require("../app/connectors/cbr"),require("../app/connectors/dadata"),require("../app/connectors/fin"),...require("../app/connectors/sandboxes")];
  const env=Object.fromEntries(all.map(x=>["CONNECTOR_"+x.id.toUpperCase()+"_MODE","sandbox"]));
  const app=createApp(db,{demo,filesDir,connectors:require("../app/connectors/core").createConnectors(db,all,{env}),gateway:require("../app/extract/gateway").createGateway({db,env:{}})}).listen(0,"127.0.0.1");
  await new Promise(resolve=>app.once("listening",resolve));
  t.after(()=>{app.close();db.close();});
  const base="http://127.0.0.1:"+app.address().port;
  const query=(sql,...args)=>db.prepare(sql).all(...args);
  const one=(...a)=>query(...a)[0];
  const org=organization(db,demo);
  const login=async(role="curator")=>{
    const r=await fetch(base+"/login",{method:"POST",redirect:"manual",headers:{origin:base},body:new URLSearchParams({email:role.includes("@")?role:role+"@example.test",password})});
    assert.equal(r.status,303);
    const cookie=r.headers.get("set-cookie").split(";")[0];
    return async(path,body)=>{
      const r=await fetch(base+path,{redirect:"manual",headers:{cookie,origin:base},...(body?{method:"POST",body:typeof body==="string"?body:new URLSearchParams(body)}:{})});
      return {code:r.status,text:await r.text()};
    };
  };
  return {db,query,one,org,login,base};
}

test("Из карточки клиента — ошибка, дубль и новая сделка с исходной связью",async t=>{
  const {db,one,login,org}=await setup(t,true);
  const req=await login();
  db.exec("UPDATE clients SET name='Одинаковые' WHERE id IN (1,2)");
  const id=2,path="/clients/"+id+"/deals";
  const data={asset:"Оборудование",amount:"-1",client_name:"Подмена",inn:"0000000003",once:"client-test-token-123"};
  const err=await req(path,data);
  assert.equal(err.code,400);
  assert.match(err.text,/client-launch.*open/);
  assert.doesNotMatch(err.text,/<h1>Главная/);
  data.amount="5";
  const dup=await req(path,data);
  assert.equal(dup.code,409);
  assert.match(dup.text,/Создать ещё одну/);
  data.dup_ok="1";
  const before=one("SELECT count(*) n FROM deals").n;
  for(let i=0;i<2;i++)assert.equal((await req(path,data)).code,303);
  assert.equal(one("SELECT count(*) n FROM deals").n,before+1);
  assert.equal(one("SELECT client_id FROM deals ORDER BY id DESC LIMIT 1").client_id,id);
  await req("/roles",{op:"view",assignment:org.active().find(x=>x.role==="director").id});
  assert.equal((await req(path,data)).code,403);
});

test("Реестр — демонстрационные договоры, фильтры, права и обратимость",async t=>{
  const {db,one,login,org}=await setup(t,true);
  const seed=require("../scripts/demo-contracts").demoContracts,req=await login();
  const ids=seed(db);
  assert.deepEqual(seed(db),ids);
  for(const [q,n] of [["",5],["q=0000000003",2],["q=101",1],["status=late",3],["status=short",1],["status=work",1],["status=long",1],["status=ok",1],["status=empty",1],["q=105&status=late",0]]){
    const r=await req("/contracts?"+q);
    assert.equal(r.code,200);
    assert.equal((r.text.match(/<a class="reg-line"/g)||[]).length,n,q);
  }
  await req("/roles",{op:"view",assignment:org.active().find(x=>x.role==="monitor").id});
  const page=(await req("/contracts")).text;
  assert.match(page,/ДЕМО-101/);
  assert.doesNotMatch(page,/ДЕМО-103/);
  assert.equal((await req("/contracts/"+ids[2])).code,403);
  seed(db,true);
  assert.equal(one("SELECT count(*) n FROM contracts").n,0);
  assert.equal(one("SELECT count(*) n FROM contract_snapshots").n,0);
  assert.equal(one("SELECT count(*) n FROM pragma_foreign_key_check").n,0);
});

test("График и платежи — атомарность, кратность, полномочия и сверка EWS",async t=>{
  const {db,one,login,org}=await setup(t,true);
  const req=await login();
  const f={number:"Д-1",signed:"2025-12-10",deal:"none",items:"Тягач",amount:"100000"};
  for(const number of ["Д-1","Д-2"])assert.equal((await req("/clients/3/contracts",{...f,number})).code,303);
  const path="/api/contracts/1/payments";
  const first={date:"2025-12-17",amount:"20000.00"};
  const payload={version:0,full:true,schedule:[{due:"2025-12-15",amount:"100000.00"}],payments:[first,first]};
  const post=patch=>req(path,JSON.stringify({...payload,...patch}));
  assert.equal((await req("/api/contracts/9999/payments",JSON.stringify(payload))).code,404);
  assert.equal((await post({full:false})).code,400);
  assert.equal((await post({})).code,200);
  assert.deepEqual(JSON.parse((await post({})).text),{version:1,repeat:true});
  const before=JSON.parse((await req(path)).text);
  assert.equal(before.balance,6000000);
  assert.equal(before.payments.length,2);
  assert.equal(JSON.parse((await req("/api/contracts/2/payments")).text).version,0);
  assert.equal((await post({version:1,payments:[first,{...first,amount:"1.012"}]})).code,400);
  assert.equal((await post({payments:[]})).code,409);
  assert.deepEqual(JSON.parse((await req(path)).text),before);
  const model=require("../seed/ews/data/model.json"), F=require("../seed/ews/features");
  const ledger=require("../app/contract-payments").paymentsStore(db,model);
  const day="2025-12-31",time=F.dnum(day);
  const snapshot=ledger.read(one("SELECT * FROM contracts WHERE id=1"),day);
  const idx=F.prepare({today:day,clients:[{client:"X",since:f.signed}],contracts:[{client:"X",contract:"A",date:f.signed}],
    schedule:[{contract:"A",due:"2025-12-15",amount:100000}],payments:[first,first].map(p=>({...p,contract:"A"})),events:[],reports:[]});
  const cl=idx.clients.get("X");
  assert.equal(snapshot.dpd,16);
  assert.equal(snapshot.ewsDpd,F.clientDpd(cl,time));
  assert.equal(snapshot.score,F.score(model,F.features(idx,cl,time)).score);
  const keyed={...first,id:"P-3"};
  assert.equal((await post({version:1,payments:[first,first,keyed,keyed]})).code,200);
  assert.equal(JSON.parse((await req(path)).text).balance,4000000);
  assert.equal((await post({version:2,payments:[{...keyed,amount:"1"}]})).code,409);
  assert.equal(one("SELECT count(*) n FROM contract_snapshots").n,2);
  const form={version:"0",full:"yes",schedule:"15.12.2025 100000,00",payments:"17.12.2025 99999,99"};
  assert.equal((await req("/contracts/2/payments",{...form,payments:"17.12.2025 20 000"})).code,400);
  assert.equal((await req("/contracts/2/payments",form)).code,303);
  const tiny=JSON.parse((await req("/api/contracts/2/payments")).text);
  assert.equal(tiny.balance,1);
  assert.equal(tiny.ewsDpd,0);
  assert.equal((await req("/contracts/2/payments",{...form,schedule:"не дата"})).code,400);
  await req("/roles",{op:"view",assignment:org.active().find(a=>a.role==="director").id});
  assert.equal((await req(path)).code,200);
  assert.equal((await post({})).code,403);
  assert.equal((await req("/contracts/2/payments",form)).code,403);
});

test("Два договора, два предмета, новая заявка и повтор регистрации",async t=>{
  const {db,one,login,org}=await setup(t,true);
  const req=await login();
  const [east,west]=org.active().filter(a=>a.role==="manager");
  db.prepare("UPDATE deals SET stage='contract',owner_id=? WHERE id=3").run(east.employee);
  db.exec("UPDATE deals SET client_id=3,inn='0000000003',stage='application' WHERE id=4");
  const sales=one("SELECT count(*) n FROM deals").n;
  await req("/roles",{op:"view",assignment:east.id});
  const post=f=>req("/clients/3/contracts",f);
  const f={number:"Д-1",signed:"2025-12-10",deal:"3",items:"Тягач\nПрицеп",amount:"4000000,01"};
  assert.equal((await post({...f,amount:"0"})).code,400);
  assert.equal((await post({...f,signed:"2025-02-29"})).code,400);
  assert.equal((await post(f)).code,303);
  assert.equal((await post(f)).code,303);
  assert.equal((await post({...f,deal:"none"})).code,303);
  assert.equal((await post({...f,amount:"200"})).code,409);
  assert.equal((await post({...f,number:"Д-2",deal:"none",amount:"100",items:"Кран"})).code,303);
  assert.equal(one("SELECT count(*) n FROM deals").n,sales);
  assert.equal(one("SELECT count(*) n FROM contracts").n,2);
  assert.equal(one("SELECT sum(amount) n FROM contracts").n,400010001);
  assert.equal(one("SELECT count(*) n FROM contract_items").n,3);
  assert.match((await req("/contracts/1")).text,/Тягач.*Прицеп/);
  await req("/roles",{op:"view",assignment:west.id});
  assert.equal((await req("/contracts/1")).code,403);
  assert.equal((await post(f)).code,403);
  await req("/roles",{op:"view",assignment:""});
  const html=(await req("/clients/3")).text.replaceAll("\u00a0"," ");
  assert.match(html,/4 000 100,01/);
  assert.match(html,/В работе: <b>1/);
  assert.equal(one("SELECT stage FROM deals WHERE id=4").stage,"application");
  assert.equal(one("SELECT count(*) n FROM pragma_foreign_key_check").n,0);
});

test("Одноимённые клиенты, черновик без клиента, конфликт ключей и повтор схемы",async t=>{
  const {db,one}=await setup(t,true);
  const {registerStore}=require("../app/contracts");
  const store=registerStore(db);
  const u={id:1,permits:()=>true};
  const f={number:"Д-3",signed:"2025-12-10",items:"Кран",amount:"100"};
  db.exec("UPDATE clients SET name='Пример',phone='123456' WHERE id IN (3,4); UPDATE clients SET client_code='S4' WHERE id=4; UPDATE deals SET client_id=NULL WHERE id=1");
  assert.throws(()=>store.register(u,3,{...f,deal:1}),/Сверьте/);
  assert.throws(()=>store.register(u,3,f,{code:"S4"}),/Сверьте/);
  assert.throws(()=>store.register(u,4,f,{inn:"0000000003"}),/Сверьте/);
  store.register(u,3,f,{externalId:"A"});
  assert.throws(()=>store.register(u,4,{...f,number:"Д-4"},{externalId:"A"}),/используется/);
  store.register(u,4,{...f,number:"Д-4"});
  registerStore(db);
  assert.equal(store.list(u,3).length,1);
  assert.equal(store.list(u,4)[0].number,"Д-4");
  assert.equal(one("SELECT count(*) n FROM client_contacts WHERE phone='123456'").n,2);
  assert.equal(one("SELECT client_id FROM deals WHERE id=1").client_id,null);
});

test("Дважды применённая схема, пять категорий, права вне демонстратора",async t=>{
  const {db,org,login,base}=await setup(t,false);
  organization(db,false);
  assert.equal((await fetch(base+"/roles",{redirect:"manual"})).status,303);
  for(const role of ROLES){
    const req=await login(role);
    assert.equal((await req("/")).code,200);
    assert.equal((await req("/roles?demo=1",{op:"view",assignment:1})).code,403);
    assert.equal((await req("/roles")).code,role==="admin"?200:403);
    if(["curator","sber2b"].includes(role)){
      assert.equal((await req("/deals?demo=1",{amount:"3"})).code,403);
      assert.equal((await req("/api/ews/risk-map/1/restore",{})).code,403);
    }
  }
  assert.equal(org.active().length,0);
});

test("Назначения, срок замещения, подчинение и сочетание областей",async t=>{
  const {db,org}=await setup(t,false);
  db.exec("INSERT INTO org_units VALUES (1,'A',NULL,1),(2,'B',NULL,1); INSERT INTO staff(id,unit) VALUES (1,1),(2,2),(3,2)");
  const base={role:"manager",employee:1,unit:1,start:"2000-01-01",end:"9999-12-31",manager:2};
  org.assign(base);
  assert.throws(()=>org.assign({...base,role:"sales",manager:3}),/подчинение/);
  assert.throws(()=>org.assign({...base,employee:2,manager:1}),/Цикл/);
  org.assign({...base,role:"head",unit:2,end:"2010-01-01"});
  assert.equal(org.active("2008-05-01").length,2);
  assert.equal(org.active().length,1);
  org.assign({...base,role:"director",unit:2});
  const u=org.context({id:1,role:"admin"});
  assert.ok(u.permits("edit",{owner_id:1}));
  assert.ok(u.permits("read",{owner_id:2}));
  assert.ok(!u.permits("edit",{owner_id:2}));
  assert.ok(!u.permits("manage"));
});

test("Стенд, восемь ролей, изоляция сеансов, персональные исключения и журнал",async t=>{
  const {login,org,one,db,base}=await setup(t,true);
  const a=await login(), b=await login();
  assert.equal((await fetch(base+"/roles",{redirect:"manual"})).status,303);
  assert.equal((await a("/roles")).code,200);
  assert.doesNotMatch((await a("/roles")).text,/name="action"/);
  assert.equal(JSON.parse((await a("/api/ews/model")).text).can_upload,true);
  assert.equal((await a("/deals",{client_name:"Стенд",asset:"Тест",amount:"4"})).code,303);
  const view=id=>a("/roles",{op:"view",assignment:id||""});
  for(const role of Object.keys(roles)){
    const row=org.active().find(x=>x.role===role);
    assert.equal((await view(row.id)).code,303);
    const home=await a("/");
    assert.equal(home.code,200,role);
    assert.ok(home.text.includes("Вернуть полный доступ"),role);
    const list=await a("/deals/list");
    assert.equal(list.code,200);
    if(role==="sales"){
      const ids=[...list.text.matchAll(/href="\/deals\/(\d+)"/g)].map(m=>Number(m[1]));
      assert.ok(ids.length>0);
      for(const id of ids)assert.ok(require("../app/deal-filter").PIPE.includes(one("SELECT stage FROM deals WHERE id=?",id).stage));
    }
    const p=await a("/api/ews/portfolio");
    assert.equal(p.code,["director","monitor","spa"].includes(role)?200:403,role);
    if(["monitor","spa"].includes(role))assert.equal(JSON.parse(p.text).clients.length,1);
    assert.equal((await a("/api/ews/risk-map/1/restore",{})).code,403);
    assert.equal((await a("/api/ews/risk-map",{})).code,403);
    assert.equal((await a("/roles",{op:"permission",subject:"role:manager",permission:"edit",value:"yes"})).code,role==="admin"?303:403);
  }
  const [east,west]=org.active().filter(x=>x.role==="manager");
  const own=one("SELECT * FROM deals WHERE owner_id=?",east.employee);
  const foreign=one("SELECT * FROM deals WHERE owner_id=?",west.employee);
  await view(east.id);
  for(const path of ["/deals","/deals/list","/deals/export.csv","/search?q="+encodeURIComponent("Пример"),"/clients"]){
    const out=await a(path);
    assert.equal(out.code,200,path);
    assert.ok(!out.text.includes(foreign.title),path);
    assert.ok(out.text.includes(own.title),path);
  }
  assert.equal((await a("/deals/"+foreign.id)).code,404);
  assert.equal((await a("/api/deals/"+foreign.id+"/files")).code,403);
  assert.equal((await a("/clients/"+foreign.client_id)).code,403);
  assert.equal((await a("/deals/"+foreign.id+"/comment",{text:"Нельзя"})).code,404);
  assert.equal((await b("/deals/"+foreign.id)).code,200);
  const permission=(subject,value)=>b("/roles",{op:"permission",subject,permission:"edit",value});
  const comment=()=>a("/deals/"+own.id+"/comment",{text:"Тест"});
  assert.equal((await comment()).code,303);
  const actor=one("SELECT id FROM users WHERE role='curator' ORDER BY id").id;
  assert.ok(one("SELECT id FROM org_log WHERE actor=? AND employee=? AND role='manager' AND action='POST'",actor,east.employee));
  assert.equal((await permission("role:manager","no")).code,303);
  assert.equal((await comment()).code,403);
  assert.equal((await permission("staff:"+east.employee,"yes")).code,303);
  assert.equal((await comment()).code,303);
  await permission("staff:"+east.employee,"no");
  await permission("role:manager","yes");
  assert.equal((await comment()).code,403);
  await permission("staff:"+east.employee,"default");
  assert.equal((await comment()).code,303);
  await view();
  assert.equal((await a("/deals/"+foreign.id)).code,200);
  assert.equal((await a("/api/ews/risk-map/1/restore",{})).code,200);
});

test("Передача с двумя поручениями, отказ без частичных изменений, два отдела и очередь",async t=>{
  const {db,query,one,org,login}=await setup(t,true);
  const a=await login();
  const [east,west]=org.active().filter(x=>x.role==="manager");
  const head=org.active().find(x=>x.role==="head");
  const own=one("SELECT * FROM deals WHERE owner_id=?",east.employee);
  const foreign=one("SELECT * FROM deals WHERE owner_id=?",west.employee);
  const insert=db.prepare("INSERT INTO tasks(deal_id,text,due,assignee_id,created_at) VALUES(?,?,?,?,1)");
  const first=insert.run(own.id,"Оставить","2031-02-01",head.employee).lastInsertRowid;
  const second=insert.run(own.id,"Передать","2031-02-02",east.employee).lastInsertRowid;
  const other=insert.run(foreign.id,"ЗападнаяЗадача","2031-02-02",west.employee).lastInsertRowid;
  const file=db.prepare("INSERT INTO deal_files(deal_id,name,mime,size,at) VALUES(?,'other.pdf','application/pdf',11,1)").run(foreign.id).lastInsertRowid;
  const view=assignment=>a("/roles",{op:"view",assignment});
  await view(head.id);
  assert.equal((await a("/files/"+file)).code,403);
  assert.equal((await a("/files/"+file+"/delete",{})).code,403);
  assert.equal((await a("/tasks/"+other+"/done",{})).code,403);
  assert.equal(one("SELECT done_at FROM tasks WHERE id=?",other).done_at,null);
  assert.doesNotMatch((await a("/tasks?all=1")).text,/ЗападнаяЗадача/);
  assert.match((await a("/tasks?all=1")).text,/Оставить/);
  const queue=one("SELECT id,title FROM deals WHERE owner_id IS NULL");
  assert.ok(!(await a("/roles")).text.includes(queue.title));
  db.prepare("INSERT INTO deal_units VALUES(?,?)").run(queue.id,east.unit);
  assert.ok((await a("/roles")).text.includes(queue.title));
  await view("");
  const send=body=>a("/deals/"+own.id+"/owner",body);
  const args={previous:east.employee,owner_id:west.employee,["task_"+first]:head.employee,["task_"+second]:west.employee};
  const snapshot=()=>JSON.stringify([one("SELECT owner_id FROM deals WHERE id=?",own.id),query("SELECT * FROM tasks"),query("SELECT * FROM deal_units"),query("SELECT * FROM org_log")]);
  const before=snapshot();
  assert.equal((await send({...args,["task_"+second]:""})).code,400);
  assert.equal(snapshot(),before);
  db.prepare("UPDATE users SET disabled=1 WHERE id=?").run(east.employee);
  assert.equal((await send({...args,["task_"+second]:east.employee})).code,400);
  assert.equal(snapshot(),before);
  db.prepare("UPDATE users SET disabled=0 WHERE id=?").run(east.employee);
  args["task_"+first]=west.employee;
  args["task_"+second]=head.employee;
  assert.equal((await send(args)).code,400);
  assert.equal(snapshot(),before);
  const director=org.active().find(x=>x.role==="director");
  db.prepare("UPDATE tasks SET assignee_id=? WHERE id=?").run(director.employee,first);
  args["task_"+first]=director.employee;
  args["task_"+second]=west.employee;
  assert.equal((await send(args)).code,303);
  assert.deepEqual(query("SELECT * FROM tasks WHERE deal_id=? ORDER BY id",own.id).map(t=>[t.assignee_id,t.due]),[[director.employee,"2031-02-01"],[west.employee,"2031-02-02"]]);
  assert.equal(one("SELECT owner_id FROM deals WHERE id=?",own.id).owner_id,west.employee);
  assert.equal((await send(args)).code,400);
});

test("Роли и права: пакетное сохранение, личные исключения и конфликт правок",async t=>{
  const {login,org,query}=await setup(t,true);
  const admin=await login();
  const manager=org.active().find(a=>a.role==="manager");
  const role="role:manager", person="staff:"+manager.employee;
  const save=(subject,fields)=>admin("/roles",{op:"permissions",subject,...fields});
  const toggles={right_edit:"no",was_edit:"default",right_tasks:"no",was_tasks:"default"};
  const list=subject=>query("SELECT * FROM grants WHERE subject=? ORDER BY action",subject).map(g=>[g.action,g.allowed]);
  assert.equal((await save(role,toggles)).code,303);
  assert.deepEqual(list(role),[["edit",0],["tasks",0]]);
  assert.equal((await save(role,{right_read:"no",was_read:"default",...toggles})).code,400);
  assert.deepEqual(list(role),[["edit",0],["tasks",0]]);
  const page=(await admin("/roles?subject="+person)).text;
  assert.match(page,/По роли запрещено/);
  assert.doesNotMatch(page,/Показать права/);
  assert.equal((await save(person,{right_edit:"yes",was_edit:"default",right_tasks:"yes",was_tasks:"default"})).code,303);
  assert.deepEqual(list(person),[["edit",1],["tasks",1]]);
  assert.equal((await save(role,{right_edit:"default",was_edit:"no",right_manage:"yes",was_manage:"default"})).code,400);
  assert.deepEqual(list(role),[["edit",0],["tasks",0]]);
  assert.equal((await save(person,{right_edit:"default",was_edit:"yes"})).code,303);
  assert.deepEqual(list(person),[["tasks",1]]);
  assert.match((await admin("/roles?tab=matrix")).text,/Сравнение ролей/);
  assert.doesNotMatch((await admin("/roles?tab=log")).text,/&quot;subject&quot;/);
  await admin("/roles",{op:"view",assignment:manager.id});
  assert.equal((await save(role,toggles)).code,403);
  assert.doesNotMatch((await admin("/roles")).text,/ra-settings/);
});

test("Администратор назначает сотрудника, меняет его права и завершает назначение",async t=>{
  const {login,one}=await setup(t,false);
  const admin=await login("admin"),worker=await login("team");
  const save=f=>admin("/roles",f);
  assert.equal((await save({op:"unit",name:"Север",parent:"0",branch:1})).code,303);
  const duplicate=await save({op:"unit",name:"Север",parent:"0",branch:1});
  assert.equal(duplicate.code,400);
  assert.match(duplicate.text,/Подразделение с таким названием уже есть/);
  const unit=one("SELECT id FROM org_units").id;
  const employee=one("SELECT id FROM users WHERE role='team'").id;
  assert.equal((await save({op:"assign",employee,unit,role:"manager",scope:"own",start:"2020-01-01",end:"9999-12-31"})).code,303);
  const create=()=>worker("/deals",{client_name:"Север",asset:"Тест",amount:"4"});
  assert.equal((await create()).code,303);
  assert.equal((await save({op:"permission",subject:"staff:"+employee,permission:"edit",value:"no"})).code,303);
  assert.equal((await create()).code,403);
  assert.equal((await save({op:"permission",subject:"staff:"+employee,permission:"edit",value:"default"})).code,303);
  assert.equal((await save({op:"end",assignment:one("SELECT id FROM assignments").id})).code,303);
  assert.equal((await create()).code,403);
  assert.equal((await worker("/api/ews/risk-map/1/restore",{})).code,403);
});

test("Договоры — очередь, обещание, приём СПА, оплата и возврат",async t=>{
  const {db,one,login}=await setup(t,true),req=await login();
  require("../scripts/demo-contracts").demoContracts(db);
  const day=require("../app/tasks").today();
  const view=async assignment=>assert.equal((await req("/roles",{op:"view",assignment})).code,303);
  const spa=one("select employee from assignments where role='spa'").employee;
  const token=()=>require("node:crypto").randomUUID();
  const post=(id,kind,fields={})=>req("/contracts/"+id+"/work",{kind,note:"Проверка",token:token(),last:one("select max(id) n from work_events where contract_id=?",id).n||0,version:1,...fields});
  await view(1);
  assert.match((await req("/")).text,/Связаться с клиентом/);
  assert.match((await req("/search?q=ДЕМО-103")).text,/href="\/contracts\/3/);
  assert.equal((await post(3,"promise",{amount:80000,due:day})).code,400);
  const key=token();
  for(let i=0;i<2;i++)assert.equal((await post(3,"promise",{token:key,amount:50000,due:day})).code,303);
  assert.equal(one("SELECT count(*) n FROM work_events").n,1);
  assert.match((await req("/tasks")).text,/Проверить обещание/);
  assert.equal((await post(3,"refer",{owner:spa})).code,403);
  await view(6);
  assert.equal((await req("/contracts/1")).code,403);
  await view(5);
  const prev=one("select owner_id from contracts where id=1").owner_id;
  assert.equal((await post(1,"refer",{owner:spa})).code,303);
  assert.equal((await post(1,"accept")).code,403);
  await view(6);
  const pending=(await req("/")).text;
  assert.match(pending,/Подтвердить приём в СПА · 60\s000/);
  assert.equal(pending.split("ДЕМО-101").length,2);
  assert.equal((await post(1,"accept")).code,303);
  assert.equal((await post(1,"return")).code,403);
  assert.equal(one("select owner_id from contracts where id=1").owner_id,spa);
  await view("");
  const pay={token:token(),version:1,amount:60000,date:day};
  assert.equal((await req("/contracts/1/receipt",pay)).code,303);
  assert.equal((await req("/contracts/1/receipt",pay)).code,409);
  assert.equal((await req("/contracts/3/receipt",{...pay,token:token(),amount:20000})).code,303);
  await view(6);
  db.prepare("INSERT INTO grants VALUES(?, 'portfolio',0)").run("staff:"+prev);
  assert.match((await req("/contracts/1")).text,/Прежний специалист недоступен/);
  assert.equal((await post(1,"return",{version:2,owner:prev})).code,409);
  assert.equal(one("select owner_id from contracts where id=1").owner_id,spa);
  db.prepare("DELETE FROM grants WHERE subject=?").run("staff:"+prev);
  assert.equal((await post(1,"return",{version:2})).code,303);
  assert.equal(one("select owner_id from contracts where id=1").owner_id,prev);
  assert.equal((await req("/contracts/1")).code,403);
  await view(1);
  assert.match((await req("/tasks")).text,/Проверить обещание · 30\s000/);
});
test("Продажи — учитывается сумма подписи, смена стадии не создаёт продажи",async t=>{
  const {req,step,view,one}=await approvalFixture(t);
  await view(1);
  assert.equal((await req("/deals/5/stage",{stage:"contract"})).code,409);
  assert.equal((await req("/api/deals/5/stage",JSON.stringify({stage:"contract"}))).code,409);
  assert.equal((await step("approved",{authority:"Демо",reference:"Решение 12",decided:require("../app/tasks").today()})).code,303);
  assert.equal(one("SELECT stage FROM deals WHERE id=5").stage,"contract");
  assert.match((await req("/tasks")).text,/Подготовить договор/);
  assert.doesNotMatch((await req("/deals/5")).text,/Подтвердить подписание/);
  assert.equal((await req("/clients/5/contracts",{deal:5,number:"QA-06",signed:require("../app/tasks").today(),amount:58000000,items:"Техника"})).code,409);
  const token=require("node:crypto").randomUUID();
  for(let i=0;i<2;i++)assert.equal((await step("handoff",{token})).code,303);
  assert.equal(one("SELECT count(*) n FROM work_events WHERE deal_id=5 AND kind='handoff'").n,1);
  assert.match((await req("/tasks")).text,/Проверить подписание/);
  assert.equal((await req("/clients/5/contracts",{deal:5,number:"QA-00",signed:"2020-01-01",amount:58000000,items:"Техника"})).code,409);
  assert.match((await req("/")).text,/Заключено за месяц<\/span><b>0/);
  assert.match((await req("/clients/5/contracts?deal=5")).text,/value="60000000"/);
  assert.equal((await req("/clients/5/contracts",{deal:5,number:"QA-06",signed:require("../app/tasks").today(),amount:58000000,items:"Техника"})).code,303);
  assert.doesNotMatch((await req("/tasks")).text,/Проверить подписание/);
  assert.match((await req("/")).text,/Заключено за месяц<\/span><b>1<\/b><small>58/);
  assert.doesNotMatch((await req("/deals/list?set=pipe")).text,/href="\/deals\/5"/);
  assert.match((await req("/deals/list?set=contract")).text,/QA-06/);
  assert.equal((await req("/deals/5/stage",{stage:"monitoring"})).code,409);
});

test("Заключение — доступ на срок запроса и передача менеджеру",async t=>{
  const {one,login}=await setup(t,true),req=await login();
  const view=assignment=>req("/roles",{op:"view",assignment});
  const owner=one("select employee from assignments where role='analyst'").employee;
  const post=async(kind,last)=>req("/deals/5/work",{kind,owner,last,note:"Проверка условий",version:0,
    revision:(await req("/deals/5")).text.match(/name="revision" value="([a-f0-9]+)"/)?.[1],
    recommendation:"support",token:require("node:crypto").randomUUID()});
  await view(4);
  assert.equal((await req("/deals/5")).code,404);
  await view(1);
  assert.equal((await post("request",0)).code,303);
  await view(4);
  assert.equal((await req("/deals/5")).code,200);
  assert.equal((await post("review",1)).code,303);
  assert.equal((await req("/deals/5")).code,404);
  await view(1);
  assert.match((await req("/tasks")).text,/Рассмотреть заключение/);
  assert.match((await req("/deals/5")).text,/Проверка условий/);
});

test("Границы очереди по договору и задача клиента без сделки",async t=>{
  const {db,one,login}=await setup(t,true),req=await login();
  require("../scripts/demo-contracts").demoContracts(db);
  await req("/roles",{op:"view",assignment:1});
  const day=Date.parse(require("../app/tasks").today());
  for(const days of [3,4,29,30,31]){
    const due=new Date(day-days*86400000).toISOString().slice(0,10);
    db.prepare("UPDATE contract_snapshots SET body=json_set(body,'$.schedule[0].due',?) WHERE contract_id=3").run(due);
    const page=(await req("/tasks")).text;
    assert.equal(page.split("Связаться с клиентом").length-1,Number(days>=4&&days<30));
    assert.equal(page.split("Проверить направление в СПА").length-1,Number(days>=30));
  }
  const id=one("select client_id from contracts where id=3").client_id;
  const post=(kind,last,prior)=>req("/clients/"+id+"/work",{kind,last,prior,version:0,note:"Сверка адреса",token:require("node:crypto").randomUUID()});
  assert.equal((await post("task",0,0)).code,303);
  assert.match((await req("/tasks")).text,/Сверка адреса/);
  assert.equal((await post("complete",1,1)).code,303);
  const [active,history]=(await req("/tasks")).text.split('class="panel wide tasks-done"');
  assert.doesNotMatch(active,/Сверка адреса/);
  assert.match(history,/Сверка адреса/);
});

test("Единая очередь — сроки клиента и сделки, договор без срока и изоляция ролей",async t=>{
  const {db,one,login}=await setup(t,true),req=await login();
  require("../scripts/demo-contracts").demoContracts(db);
  const {today,addDays}=require("../app/tasks");
  const uid=one("select employee from assignments where id=1").employee;
  db.prepare("INSERT INTO tasks(deal_id,text,due,assignee_id,created_by,created_at) VALUES(5,?,?,?,?,?)").run("Согласовать условия",today(),uid,uid,Date.now());
  db.prepare("INSERT INTO work_events(client_id,kind,note,due,actor,employee,owner,at,token) VALUES(4,'task',?,?,?,?,?,?,?)").run("Уточнить адрес выдачи",addDays(today(),-1),uid,uid,uid,Date.now(),"test01");
  const view=assignment=>req("/roles",{op:"view",assignment});
  await view(1);
  for(const path of ["/","/tasks"]){
    const html=(await req(path)).text;
    assert.match(html,/class="sh-badge"[^>]*>2</);
    assert.ok(html.indexOf("Уточнить адрес выдачи")<html.indexOf("Согласовать условия"));
    assert.equal(html.split("Связаться с клиентом").length,2);
    assert.match(html,/Без срока/);
    assert.doesNotMatch(html,/ДЕМО-101/);
  }
  assert.match((await req("/")).text,/Просроченные задачи<\/span><b>1/);
  await view(2);
  assert.doesNotMatch((await req("/tasks")).text,/Уточнить адрес выдачи/);
  assert.match((await req("/tasks?all=1")).text,/Уточнить адрес выдачи/);
  await view(6);
  assert.doesNotMatch((await req("/tasks?all=1")).text,/Уточнить адрес выдачи|Согласовать условия/);
});

test("Восемь рабочих мест — переходы, загрузка, состав и доступ",async t=>{
  const {db,login,one}=await setup(t,true),req=await login();
  require("../scripts/demo-contracts").demoContracts(db);
  const view=assignment=>req("/roles",{op:"view",assignment});
  const names=["Текущие заявки","Загрузка подразделения","Продажи по стадиям","Материалы для оценки","Контроль договоров","Договоры СПА","Продажи и исполнение","Сотрудники и доступ"];
  for(let i=0;i<8;i++){
    await view(i+1);
    const home=await req("/");
    assert.equal(home.code,200);
    assert.ok(home.text.includes(names[i]),names[i]);
    assert.doesNotMatch(home.text,/Сделки по стадиям/);
    const body=home.text.split('class="role-home"')[1].split('</main>')[0];
    if(i===6){
      assert.match(body,/Просрочка за неделю/);
      assert.match(body,/Исключено без графика · 1/);
      assert.match(body,/\+100\s000,00/);
    }
    if(i===7)assert.doesNotMatch(body,/ДЕМО-|В просрочке/);
    if([3,5].includes(i))assert.doesNotMatch(body,/Заключено за месяц|ДЕМО-103|ДЕМО-101/);
    if(i===4)assert.doesNotMatch(body,/ДЕМО-103/);
    for(const [,raw] of body.matchAll(/href="(\/[^"]+)"/g)){
      const path=raw.replaceAll("&amp;","&").split("#")[0];
      assert.equal((await req(path)).code,200,names[i]+" "+path);
    }
  }
  await view(2);
  const id=one("select owner_id from contracts where number='ДЕМО-103'").owner_id;
  const filtered=await req("/tasks?all=1&employee="+id);
  assert.match(filtered.text,/ДЕМО-103/);
  assert.doesNotMatch(filtered.text,/ДЕМО-101/);
  await view(6);
  assert.doesNotMatch((await req("/tasks?all=1&employee="+id)).text,/ДЕМО-103/);
  await view("");
  assert.match((await req("/")).text,/Сделки по стадиям/);
});

test("Уточнение, документы, повторная отправка и неизменяемое основание",async t=>{
  const fs=require("node:fs"),path=require("node:path"),dir=fs.mkdtempSync(path.join(require("node:os").tmpdir(),"talk-review-"));
  t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const {db,one,login}=await setup(t,true,dir),req=await login();
  const view=assignment=>req("/roles",{op:"view",assignment});
  const owner=one("select employee from assignments where role='analyst'").employee;
  const manager=one("select owner_id from deals where id=5").owner_id;
  const file=require("../app/files").createFiles(db,{note(){}},dir).add(5,{name:"Отчёт.pdf",mime:"application/pdf",body:Buffer.from("synthetic")},manager);
  const post=(kind,last,extra={})=>req("/deals/5/work",{kind,owner,last,note:"Проверка",version:0,token:require("node:crypto").randomUUID(),...extra});
  const revision=async()=> (await req("/deals/5")).text.match(/name="revision" value="([a-f0-9]+)"/)[1];
  await view(1);
  assert.equal((await post("request",0)).code,303);
  assert.equal((await req("/deals/5/stage",{stage:"contract"})).code,409);
  assert.equal((await req("/api/deals/5/stage",JSON.stringify({stage:"contract"}))).code,409);
  await view(4);
  assert.equal((await req("/files/"+file.id)).text,"synthetic");
  assert.equal((await req("/files/"+file.id+"/delete",{})).code,403);
  const first=await revision();
  assert.equal((await post("clarify",1,{revision:first})).code,303);
  assert.match((await req("/deals?focus=waiting")).text,/Ожидаю уточнение/);
  assert.doesNotMatch((await req("/deals?focus=mine")).text,/Ожидаю уточнение/);
  assert.equal((await req("/deals/5")).code,404);
  assert.equal((await req("/files/"+file.id)).code,403);
  await view(1);
  assert.match((await req("/")).text,/Ответить на уточнение/);
  assert.match((await req("/deals?focus=mine")).text,/Ответить на уточнение/);
  assert.equal((await post("reply",2,{owner:manager})).code,303);
  assert.equal(one("SELECT owner FROM work_events WHERE id=3").owner,owner);
  await view(4);
  assert.match((await req("/deals?focus=mine")).text,/Проверить ответ менеджера/);
  assert.equal((await req("/files/"+file.id)).code,200);
  db.prepare("UPDATE deals SET advance_pct=30 WHERE id=5").run();
  assert.equal((await post("review",3,{revision:first,recommendation:"support"})).code,409);
  const fields={revision:await revision(),recommendation:"conditional"};
  assert.equal((await post("review",3,fields)).code,400);
  assert.equal((await post("review",3,{...fields,conditions:"Аванс <30% исключён"})).code,303);
  assert.equal((await req("/files/"+file.id)).code,403);
  assert.equal(one("SELECT stage FROM deals WHERE id=5").stage,"decision");
  await view(1);
  db.prepare("UPDATE deals SET cls=3 WHERE id=5").run();
  const page=(await req("/deals/5")).text;
  assert.match(page,/Аванс &lt;30% исключён/);
  assert.match(page,/После заключения изменились/);
  assert.match(page,/Аванс, % · 30/);
  assert.equal((await post("ack",4)).code,303);
  assert.doesNotMatch((await req("/tasks")).text,/Рассмотреть заключение/);
  assert.equal((await post("request",5)).code,303);
  assert.equal((await post("withdraw",6)).code,303);
  await view(4);
  assert.equal((await req("/deals/5")).code,404);
});

test("У заявки андеррайтера без запроса руководитель назначает менеджера",async t=>{
  const {login,one}=await setup(t,true),req=await login();
  const view=assignment=>req("/roles",{op:"view",assignment});
  await view(4);
  const html=(await req("/deals/3")).text;
  const revision=html.match(/name="revision" value="([a-f0-9]+)"/)[1];
  assert.equal((await req("/deals/3/work",{kind:"review",last:0,version:0,revision,recommendation:"decline",note:"Риск",token:require("node:crypto").randomUUID()})).code,303);
  assert.doesNotMatch((await req("/tasks")).text,/Рассмотреть заключение/);
  await view(2);
  assert.match((await req("/")).text,/Назначить менеджера/);
  const previous=one("select owner_id from deals where id=3").owner_id;
  const owner_id=one("select owner_id from deals where id=5").owner_id;
  assert.equal((await req("/deals/3/owner",{previous,owner_id})).code,303);
  await view(1);
  assert.match((await req("/tasks")).text,/Рассмотреть заключение/);
  const result=(await req("/deals/3")).text;
  assert.match(result,/Не поддерживать/);
  assert.doesNotMatch(result,/После заключения изменились/);
  assert.equal(one("select outcome from deals where id=3").outcome,null);
});

async function approvalFixture(t,finish=true,parallel=false){
  const {db,one,login}=await setup(t,true),req=await login();
  const view=assignment=>req("/roles",{op:"view",assignment});
  const owner=one("select employee from assignments where role='analyst'").employee;
  const step=async(kind,extra={})=>{
    const html=(await req("/deals/5")).text;
    const revision=html.match(/name="revision" value="([a-f0-9]+)"/)?.[1];
    const last=one("select max(id) id from work_events where deal_id=5").id||0;
    return req("/deals/5/work",{kind,owner,last,version:0,revision,token:require("node:crypto").randomUUID(),...extra});
  };
  await view(1);
  assert.equal((await req("/deals/5/stage",{stage:"contract"})).code,409);
  assert.equal((await step("request")).code,303);
  await view(4);
  assert.equal((await step("review",{note:"Условия проверены",recommendation:"support"})).code,303);
  await view(1);
  assert.equal((await step("route",parallel?{legal:owner,risk:owner,due:"2099-01-02"}:{})).code,303);
  assert.equal(one("SELECT stage FROM deals WHERE id=5").stage,"approval");
  if(finish){
    await view(4);
    assert.equal((await step("opinion",{department:"Служба А",result:"clear"})).code,303);
    assert.equal((await step("ready")).code,303);
  }
  return {db,one,req,view,step};
}
test("Доска — одновременные заключения, срок и защита решения",async t=>{
  const {req,view,step}=await approvalFixture(t,false,true);
  assert.match((await req("/deals?focus=waiting")).text,/Заключения · 0 из 2/);
  await view(4);
  assert.match((await req("/deals?focus=mine")).text,/02.01.2099/);
  assert.equal((await step("opinion",{department:"Финансы",result:"clear"})).code,403);
  assert.equal((await step("opinion",{department:"Риски",result:"clear"})).code,303);
  assert.equal((await step("ready")).code,403);
  assert.match((await req("/deals")).text,/Заключения · 1 из 2/);
  assert.equal((await step("opinion",{department:"Юридическая служба",result:"clear"})).code,303);
  assert.equal((await step("ready")).code,303);
  await view(1);
  assert.match((await req("/deals?focus=mine")).text,/Зарегистрировать решение/);
});
test("Доски — этап КП, проверка версии, границы ролей",async t=>{
  const {login}=await setup(t,true),req=await login();
  const view=assignment=>req("/roles",{op:"view",assignment});
  await view(9);
  const phase=()=>req("/deals/1/phase",{phase:"offer",version:0});
  assert.equal((await phase()).code,303);
  assert.equal((await phase()).code,409);
  assert.match((await req("/deals")).text,/id="offer" data-count="1"/);
  await view(1);
  assert.equal((await phase()).code,404);
  assert.doesNotMatch((await req("/deals?board=spa")).text,/id="back" data-count/);
  await view(5);
  assert.match((await req("/deals")).text,/<h1>Сопровождение/);
  await view(6);
  assert.match((await req("/deals")).text,/<h1>Проблемные активы/);
});
test("Службы — права, замечания, повторы, отказ без продажи",async t=>{
  const {one,req,view,step}=await approvalFixture(t,false);
  assert.equal((await step("opinion",{department:"Служба",result:"clear"})).code,403);
  await view(4);
  assert.match((await req("/")).text,/Собрать заключения служб/);
  assert.equal((await step("ready")).code,403);
  const a={department:"Служба А",result:"remarks"};
  assert.equal((await step("opinion",a)).code,400);
  const token=require("node:crypto").randomUUID();
  for(let i=0;i<2;i++)assert.equal((await step("opinion",{...a,note:"Сверить",token})).code,303);
  assert.equal((await step("opinion",{department:"служба  а",result:"clear"})).code,409);
  assert.equal((await step("opinion",{department:"Служба Б",result:"clear"})).code,303);
  assert.equal(one("SELECT count(*) n FROM approval_details WHERE department IS NOT NULL").n,2);
  assert.equal((await step("ready")).code,303);
  assert.equal((await req("/deals/5")).code,404);
  await view(1);
  assert.match((await req("/")).text,/Зарегистрировать решение/);
  assert.equal((await step("approved")).code,400);
  const basis={authority:"Демо",reference:"№ 8",decided:"2999-01-01"};
  assert.equal((await step("approved",basis)).code,400);
  basis.decided=require("../app/tasks").today();
  assert.equal((await step("denied",basis)).code,400);
  assert.equal((await step("denied",{...basis,note:"Риск"})).code,303);
  assert.equal(one("SELECT outcome FROM deals WHERE id=5").outcome,"refused");
  assert.equal(one("SELECT count(*) n FROM contracts WHERE deal_id=5").n,0);
  assert.doesNotMatch((await req("/tasks")).text,/Зарегистрировать решение/);
});
test("Изменение условий требует возврата на оценку, предыдущие ответы сохранены",async t=>{
  const {db,one,req,view,step}=await approvalFixture(t);
  await view(1);
  db.prepare("UPDATE deals SET advance_pct=45 WHERE id=5").run();
  assert.equal((await step("approved",{authority:"Демо",reference:"№ 8",decided:require("../app/tasks").today()})).code,409);
  assert.equal((await step("revise",{note:"Пересчитать аванс"})).code,303);
  assert.equal(one("SELECT stage FROM deals WHERE id=5").stage,"assessment");
  assert.match((await req("/tasks")).text,/Доработать заявку/);
  assert.equal((await step("request")).code,303);
  await view(4);
  assert.match((await req("/deals/5")).text,/Служба А/);
});

test("Подписанный договор — передача, контроль графика и смена платежа",async t=>{
  const {db,one,req,view,step}=await approvalFixture(t);
  const today=require("../app/tasks").today(),token=()=>require("node:crypto").randomUUID();
  await view(1);
  assert.equal((await step("approved",{authority:"Демо",reference:"Решение 17",decided:today})).code,303);
  assert.equal((await step("handoff")).code,303);
  assert.equal((await req("/clients/5/contracts",{deal:5,number:"QA-17",signed:today,amount:60000,items:"Техника"})).code,303);
  const id=one("select id from contracts where deal_id=5").id,path="/contracts/"+id;
  const owner=one("select employee from assignments where role='monitor'").employee;
  const assign={kind:"assign",last:0,version:0,owner,token:token()};
  assert.match((await req("/tasks")).text,/Передать в мониторинг/);
  assert.equal((await req(path+"/work",{...assign,owner:one("select employee from assignments where role='analyst'").employee})).code,400);
  await view(5);
  assert.equal((await req(path)).code,403);
  await view(1);
  assert.equal((await req(path+"/work",assign)).code,303);
  assert.equal((await req(path)).code,403);
  assert.match((await req("/deals/list?set=contract")).text,/QA-17/);
  await view(5);
  assert.match((await req("/tasks")).text,/Проверить поступление графика/);
  const schedule=[{due:today,amount:10000},{due:today,amount:20000},{due:"2099-12-01",amount:30000}];
  const pay=async(version,amount)=>assert.equal((await req("/api"+path+"/payments",JSON.stringify({
    version,full:true,schedule,payments:[{date:today,amount}]
  }))).code,200);
  await pay(0,12000);
  const tasks=async()=>(await req("/tasks")).text.replace(/\s/g,"");
  assert.doesNotMatch(await tasks(),/Проверитьпоступлениеграфика/);
  assert.match(await tasks(),/Проверитьплатёж·18000,00/);
  await pay(1,30000);
  assert.match(await tasks(),/Проверитьплатёж·30000,00/);
  await pay(2,60000);
  assert.doesNotMatch(await tasks(),/Проверитьплатёж/);
  const ago=n=>new Date(Date.parse(today)-n*86400000).toISOString().slice(0,10);
  db.prepare("UPDATE contracts SET signed=? WHERE id=?").run(ago(60),id);
  let version=3;
  for(const days of [3,4,29,30,5]){
    await view(5);
    assert.equal((await req("/api"+path+"/payments",JSON.stringify({
      version:version++,full:true,schedule:[{due:ago(days),amount:60000}],payments:[]
    }))).code,200);
    assert.doesNotMatch(await tasks(),/Связатьсясклиентом/);
    if(days===30)assert.match(await tasks(),/ПроверитьнаправлениевСПА/);
    await view(1);
    const needs=days>=4&&days<30;
    assert.equal((await tasks()).includes("Связатьсясклиентом"),needs);
    assert.equal((await req(path)).code,needs?200:403);
  }
  const last=one("select max(id) id from work_events where contract_id="+id).id;
  assert.equal((await req(path+"/work",{kind:"contact",note:"Обсудили оплату",version,last,token:token()})).code,303);
  assert.equal((await req(path)).code,403);
  assert.doesNotMatch(await tasks(),/Связатьсясклиентом/);
});

test("Два обещания — без повторного зачёта, оплата до приёма отменяет направление",async t=>{
  const {db,one,login}=await setup(t,true),req=await login();
  require("../scripts/demo-contracts").demoContracts(db);
  const day=require("../app/tasks").today(),token=()=>require("node:crypto").randomUUID();
  const view=assignment=>req("/roles",{op:"view",assignment});
  const spa=one("select employee from assignments where role='spa'").employee;
  const post=(kind,fields={})=>req("/contracts/1/work",{kind,token:token(),last:one("select max(id) n from work_events where contract_id=1").n||0,version:1,...fields});
  const pay=(amount,version)=>req("/contracts/1/receipt",{amount,version,token:token(),date:day});
  await view(5);
  assert.equal((await post("promise",{amount:20000,due:day})).code,303);
  assert.equal((await post("promise",{amount:40001,due:day})).code,400);
  assert.equal((await post("promise",{amount:40000,due:day})).code,303);
  assert.equal((await post("refer",{owner:spa,note:"Просрочка"})).code,303);
  await view(6);
  assert.equal((await req("/contracts/1")).code,200);
  await view(5);
  assert.equal((await pay(25000,1)).code,303);
  const tasks=(await req("/tasks")).text;
  assert.equal(tasks.split("Проверить обещание").length,2);
  assert.match(tasks,/Проверить обещание · 35\s000/);
  await view(6);
  assert.equal((await post("accept")).code,409);
  assert.match((await req("/tasks")).text,/Подтвердить приём в СПА · 35\s000/);
  await view(5);
  assert.equal((await pay(35000,2)).code,303);
  assert.match((await req("/contracts/1")).text,/Просрочка погашена до приёма/);
  assert.doesNotMatch((await req("/tasks")).text,/Проверить обещание|Ожидает приёма/);
  await view(6);
  assert.equal((await post("accept",{version:3})).code,403);
  assert.equal((await req("/contracts/1")).code,403);
  assert.equal(one("SELECT count(*) n FROM work_events WHERE kind='cancelReferral'").n,1);
});

test("Оплата старейшего срока снимает направление, остаток обещания сохраняется",async t=>{
  const {db,one,login}=await setup(t,true),req=await login();
  require("../scripts/demo-contracts").demoContracts(db);
  const day=require("../app/tasks").today(),token=()=>require("node:crypto").randomUUID();
  const due=n=>new Date(Date.parse(day)-n*86400000).toISOString().slice(0,10);
  const view=assignment=>req("/roles",{op:"view",assignment});
  const owner=one("select employee from assignments where role='spa'").employee;
  const post=(kind,fields)=>req("/contracts/1/work",{kind,token:token(),last:one("select max(id) n from work_events where contract_id=1").n||0,version:2,...fields});
  await view(5);
  const schedule=[{due:due(35),amount:60000},{due:due(10),amount:40000}];
  const snapshot=(version,amount)=>req("/api/contracts/1/payments",JSON.stringify({
    version,full:true,schedule,payments:amount?[{date:day,amount}]:[]
  }));
  assert.equal((await snapshot(1,0)).code,200);
  assert.equal((await post("promise",{amount:80000,due:day})).code,303);
  assert.equal((await post("refer",{owner,note:"35 дней"})).code,303);
  assert.equal((await snapshot(2,60000)).code,200);
  assert.match((await req("/tasks")).text,/Проверить обещание · 20\s000/);
  assert.match((await req("/contracts/1")).text,/Просрочка менее 30 дней · 10 дн/);
  await view(6);
  assert.equal((await req("/contracts/1")).code,403);
  await view(5);
  assert.equal((await snapshot(3,0)).code,200);
  assert.match((await req("/tasks")).text,/Проверить направление в СПА/);
  await view(6);
  assert.equal((await req("/contracts/1")).code,403);
});

test("Руководитель поручает работу по клиенту и договору, видит результат в задачах",async t=>{
  const {db,one,login}=await setup(t,true),req=await login();
  require("../scripts/demo-contracts").demoContracts(db);
  const view=assignment=>req("/roles",{op:"view",assignment});
  const owner=one("select employee from assignments where id=1").employee;
  const outsider=one("select employee from assignments where id=6").employee;
  const client=one("select client_id from contracts where id=3").client_id;
  for(const [path,version] of [["/contracts/3",1],["/clients/"+client,0]]){
    const send=(fields)=>req(path+"/work",{kind:"task",note:"Сверка "+path,last:0,version,owner,token:require("node:crypto").randomUUID(),...fields});
    await view(2);
    assert.ok((await req(path)).text.includes('value="'+owner+'">Анна Демо'));
    assert.equal((await send({owner:outsider})).code,403);
    assert.equal((await send({})).code,303);
    const id=one("select max(id) id from work_events").id;
    const finish={kind:"complete",prior:id,last:id,note:"Готово "+path,owner:""};
    assert.equal((await send(finish)).code,403);
    await view(1);
    assert.ok((await req("/tasks")).text.includes("Сверка "+path));
    assert.equal((await send(finish)).code,303);
    await view(2);
    assert.ok((await req("/tasks?all=1&employee="+owner)).text.includes("Готово "+path));
    assert.ok(!(await req("/tasks")).text.includes("Готово "+path));
    await view(6);
    assert.ok(!(await req("/tasks?all=1")).text.includes("Готово "+path));
  }
});

test("Коммерческий профиль — исключения, граница исков и отсутствие данных",()=>{
  const {decision,regionOf,profile,panel}=require("../app/commercial");
  const f={region:"ok",sector:"ok",activity:"ok",stop:"ok",claims:"100",assets:"1000"};
  assert.equal(decision(f).key,"pass");
  assert.equal(decision({...f,claims:"101"}).key,"review");
  assert.equal(decision({...f,assets:"0"}).key,"review");
  assert.equal(decision({...f,assets:""}).key,"pending");
  assert.equal(decision({...f,claims:""}).key,"pending");
  assert.equal(decision({...f,claims:"0",assets:""}).key,"pass");
  for(const key of ["sector","activity","stop"])assert.equal(decision({...f,[key]:"block"}).key,"blocked");
  for(const code of ["DA","IN","KB","KC","SE","CE","STA"]){
    const party={data:{regionCode:"RU-"+code}};
    assert.equal(decision(profile(f,party)).key,"blocked");
    assert.equal(regionOf({...party,stale:true}),"");
  }
  assert.equal(regionOf({data:{regionCode:"RU-KDA"}}),"ok");
  assert.equal(regionOf({data:{address:"Москва"}}),"");
  const fin={data:{reports:[{year:2025,pnl:{current:{2110:200000}},balance:{current:{1520:100000}}}]}};
  assert.match(panel({fin}),/50%<\/dd>/);
  fin.data.reports[0].pnl.current[2110]=0;
  assert.doesNotMatch(panel({fin}),/Infinity|NaN/);
});
test("Профиль клиента — сохранение, права, фильтр и отсутствие кредитного решения",async t=>{
  const {one,login}=await setup(t,true),req=await login();
  const view=assignment=>req("/roles",{op:"view",assignment});
  const path="/clients/5/commercial";
  const f={version:0,inn:"0000000001",source:"Выписка <демо>",sector:"ok",region:"ok",activity:"ok",stop:"ok",claims:"110000",assets:"1000000"};
  const before=one("select * from deals where id=5");
  await view(1);
  assert.match((await req("/clients/5")).text,/Проверить ограничения/);
  assert.equal((await req(path,{...f,claims:"3.5"})).code,400);
  assert.equal((await req(path,f)).code,303);
  assert.equal((await req(path,f)).code,409);
  assert.match((await req("/clients?profile=review")).text,/href="\/clients\/5#commercial"/);
  assert.doesNotMatch((await req("/clients?profile=blocked")).text,/href="\/clients\/5#commercial"/);
  const check=(await req("/check?inn="+f.inn)).text;
  assert.match(check,/Индивидуальный разбор/);
  assert.match(check,/Выписка &lt;демо&gt;/);
  assert.deepEqual(one("select * from deals where id=5"),before);
  await view(6);
  assert.equal((await req(path,f)).code,403);
  assert.doesNotMatch((await req("/check?inn="+f.inn)).text,/Выписка &lt;демо&gt;/);
});

test("Закрепление — подразделения, история, продажа и независимость портфеля",async t=>{
  const {db,one,login}=await setup(t,true),req=await login();
  require("../scripts/demo-contracts").demoContracts(db);
  const view=assignment=>req("/roles",{op:"view",assignment});
  const manager=id=>one("SELECT employee||':'||unit AS v FROM assignments WHERE id=?",id).v;
  const path="/clients/5",assign=(id,version=0)=>req(path+"/manager",{manager:manager(id),version});
  const old=one("select * from deals where id=5"),contracts=db.prepare("select * from contracts").all();
  await view(1);
  assert.equal((await assign(1)).code,403);
  await view(2);
  assert.match((await req("/clients?owner=free")).text,/clients\/5#manager/);
  assert.equal((await assign(9)).code,403);
  assert.equal((await assign(4)).code,403);
  assert.equal((await assign(1)).code,303);
  assert.equal((await assign(1)).code,409);
  assert.doesNotMatch((await req("/clients?owner=free")).text,/clients\/5#manager/);
  await view(9);
  assert.equal((await req(path)).code,403);
  await view(7);
  assert.equal((await assign(9,1)).code,303);
  await view(1);
  assert.equal((await req(path+"/deals",{asset:"Станок",dup_ok:"1"})).code,403);
  await view(9);
  assert.match((await req("/clients?owner=mine")).text,/clients\/5#manager/);
  assert.equal((await req("/deals/5")).code,404);
  assert.match((await req(path)).text,/Проверить ограничения/);
  assert.equal((await req(path+"/deals",{asset:"Станок",dup_ok:"1"})).code,303);
  assert.equal(one("SELECT owner_id FROM deals WHERE client_id=5 ORDER BY id DESC").owner_id,Number(manager(9).split(":")[0]));
  assert.deepEqual(one("select * from deals where id=5"),old);
  assert.deepEqual(db.prepare("select * from contracts").all(),contracts);
  await view(7);
  assert.match((await req(path)).text,/История закрепления · 2/);
  await view(9);
  assert.equal((await req(path+"/work",{kind:"task",note:"Уточнить адрес",last:0,version:0,token:require("node:crypto").randomUUID()})).code,303);
  await view(7);
  assert.match((await req(path)).text,/открытые поручения по клиенту/);
  assert.equal((await assign(1,2)).code,409);
});

test("Замещение · область руководителя, отзыв, поручения и выборочный возврат",async t=>{
  const {db,one,login}=await setup(t,true),req=await login();
  require("../scripts/demo-contracts").demoContracts(db);
  const view=assignment=>req("/roles",{op:"view",assignment});
  const employee=id=>one("SELECT employee FROM assignments WHERE id=?",id).employee;
  const from=employee(1),to=employee(9),key=from+"-manager";
  const packet=async(key,to)=>({key,to,mode:"cover",version:(await req("/handover?key="+key)).text.match(/name="version" value="([^"]+)"/)?.[1]});
  await view(1);
  assert.equal((await req("/handover")).code,403);
  await view(2);
  assert.equal((await req("/handover",await packet(key,to))).code,409);
  await view(7);
  const client=one("select employee||':'||unit v from assignments where id=1").v;
  assert.equal((await req("/clients/5/manager",{manager:client,version:0})).code,303);
  db.prepare("INSERT INTO tasks(deal_id,text,due,assignee_id,created_by,created_at) VALUES(5,'Сверить акт','2027-01-01',?,?,1)").run(from,from);
  const v=await packet(key,to);
  assert.ok(v.version);
  db.prepare("INSERT INTO grants VALUES(?, 'tasks',0)").run("staff:"+to);
  assert.equal((await req("/handover",v)).code,409);
  db.prepare("DELETE FROM grants WHERE subject=?").run("staff:"+to);
  assert.equal((await req("/handover",v)).code,303);
  assert.equal((await req("/handover",v)).code,409);
  assert.equal(one("SELECT owner_id FROM deals WHERE id=5").owner_id,to);
  await view(9);
  assert.match((await req("/tasks")).text,/Сверить акт/);
  assert.match((await req("/clients?owner=mine")).text,/clients\/5#manager/);
  const contact={title:"Закупка техники",url:"https://example.test/transfer",due:require("../app/tasks").today()};
  assert.equal((await req("/clients/5/investments",contact)).code,303);
  db.prepare("UPDATE tasks SET done_at=1 WHERE text='Сверить акт'").run();
  await view(7);
  assert.equal((await req("/handover",await packet("back-1",from))).code,303);
  assert.equal(one("SELECT owner_id FROM deals WHERE id=5").owner_id,from);
  assert.equal(one("SELECT assignee_id FROM tasks WHERE text='Сверить акт'").assignee_id,to);
  assert.equal(one("SELECT manager FROM client_owners ORDER BY id DESC").manager,from);
  assert.match((await req("/process")).text,/href="\/handover"/);
  await view(1);
  assert.match((await req("/tasks")).text,/Закупка техники/);
  await view(9);
  assert.doesNotMatch((await req("/tasks")).text,/Закупка техники/);
  await view(7);
  const move=await packet(key,to);
  assert.equal((await req("/handover",{...move,mode:"move"})).code,303);
  assert.doesNotMatch((await req("/handover")).text,/Проверить возврат/);
});

test("Инвестиционная новость · задача, повторная продажа и неизменные договоры",async t=>{
  const {db,one,login}=await setup(t,true),req=await login();
  require("../scripts/demo-contracts").demoContracts(db);
  const view=assignment=>req("/roles",{op:"view",assignment});
  const path="/clients/5",save=f=>req(path+"/investments",f);
  const contracts=db.prepare("SELECT * FROM contracts").all();
  const data={title:"Расширение парка",url:"https://example.test/news?id=1",due:require("../app/tasks").today()};
  await view(9);
  assert.equal((await save(data)).code,403);
  await view(1);
  assert.equal((await save({...data,url:"javascript:alert(1)"})).code,400);
  assert.equal((await save({...data,due:"2026-02-31"})).code,400);
  assert.equal((await save(data)).code,303);
  assert.equal((await save({...data,url:data.url+"&utm_source=talk#test"})).code,303);
  assert.equal(one("SELECT count(*) n FROM investments").n,1);
  assert.equal(one("SELECT count(*) n FROM work_events WHERE client_id=5 AND kind='task'").n,1);
  assert.match((await req("/tasks")).text,/Расширение парка/);
  assert.match((await req(path+"?news=1")).text,/По событию · Расширение парка/);
  const sale=dup_ok=>req(path+"/deals",{news:"1",asset:"Станок",dup_ok});
  assert.equal((await sale("0")).code,409);
  assert.equal((await sale("1")).code,303);
  assert.equal((await sale("1")).code,409);
  const deal=one("SELECT deal FROM investments").deal;
  assert.ok(deal);
  assert.match((await req(path)).text,new RegExp("Сделка №"+deal));
  assert.deepEqual(db.prepare("SELECT * FROM contracts").all(),contracts);
});

test("Гостевой вход закреплён за одной ролью и не переходит в полный доступ",async t=>{
  const {db,login,one}=await setup(t,true);
  db.prepare("UPDATE users SET email=? WHERE email=?").run("test@trial.talk.test","curator@example.test");
  const actor=one("select id from users where email='test@trial.talk.test'").id;
  const org=organization(db,true);
  const u={id:actor,email:"test@trial.talk.test"};
  assert.equal(org.context(u,"token"),null);
  db.prepare("INSERT INTO trial_accounts VALUES(?,1)").run(actor);
  const ctx=org.context(u,"token");
  assert.ok(ctx.hasRole("manager")&&!ctx.demo&&!ctx.full&&ctx.limited);
  assert.throws(()=>org.switchView(ctx,"token",7));
  assert.equal(organization(db,false).context(u,"token"),null);
  const req=await login("team");
  assert.match((await req("/")).text,/Полный доступ/);
  const trial=await login("test@trial.talk.test");
  assert.doesNotMatch((await trial("/")).text,/Вернуть полный доступ/);
  assert.equal((await trial("/roles",{op:"view",assignment:""})).code,403);
  assert.equal((await trial("/roles",{op:"view",assignment:8})).code,403);
  assert.equal((await trial("/deals/1")).code,404);
  db.prepare("UPDATE trial_accounts SET assignment=8 WHERE actor=?").run(actor);
  assert.equal((await trial("/")).code,303);
  db.prepare("DELETE FROM trial_accounts WHERE actor=?").run(actor);
  assert.equal(org.context(u,"token"),null);
});

test("Трекер · недозвон сохраняет контроль, обязательные ответы, обещание, история",async t=>{
  const {db,one,login}=await setup(t,true),req=await login();
  require("../scripts/demo-contracts").demoContracts(db);
  await req("/roles",{op:"view",assignment:1});
  const due=require("../app/tasks").today();
  const post=fields=>req("/contracts/3/work",{kind:"outcome",version:1,due,last:one("select max(id) n from work_events where contract_id=3").n||0,token:require("node:crypto").randomUUID(),...fields});
  assert.match((await req("/tasks?run=call-3")).text,/Причина просрочки/);
  assert.equal((await post({result:"miss",due:""})).code,400);
  const token=require("node:crypto").randomUUID();
  for(let i=0;i<2;i++)assert.equal((await post({result:"miss",token})).code,303);
  assert.equal(one("SELECT count(*) n FROM work_events WHERE contract_id=3").n,1);
  assert.match((await req("/tasks")).text,/Повторить звонок/);
  assert.equal((await post({result:"promise",amount:"75000"})).code,400);
  assert.equal((await post({result:"promise",amount:"75000",reason:"Задержка поступлений",source:"Подтверждён",documents:"Получены"})).code,303);
  const q=(await req("/tasks?group=debt")).text;
  assert.match(q,/Проверить обещание/);
  const [active,finished]=q.split('class="panel wide tasks-done"');
  assert.doesNotMatch(active,/Повторить звонок/);
  assert.match(finished,/Не удалось связаться/);
  const client=one("select client_id from contracts where id=3").client_id;
  assert.match((await req("/clients/"+client)).text,/Не удалось связаться/);
});
test("Трекер · пауза сохраняет стадию и выполняется один раз",async t=>{
  const {db,one,login}=await setup(t,true),req=await login();
  const due=require("../app/tasks").today(),body={due,next:"Запросить баланс"};
  await req("/roles",{op:"view",assignment:1});
  assert.equal((await req("/deals/1/pause",body)).code,403);
  await req("/roles",{op:"view",assignment:9});
  assert.equal((await req("/deals/1/pause",body)).code,303);
  assert.equal((await req("/deals/1/pause",body)).code,409);
  assert.equal((await req("/deals/1/stage",{stage:"assessment"})).code,409);
  assert.match((await req("/tasks?group=sales")).text,/Запросить баланс/);
  const id=one("select task from sale_pauses").task;
  assert.equal((await req("/tasks/"+id+"/done",{result:"later",due})).code,303);
  assert.equal(one("select count(*) n from tasks where deal_id=1 and done_at is null").n,1);
  assert.equal(one("select stage from deals where id=1").stage,"application");
  assert.equal((await req("/deals/1/stage",{stage:"assessment"})).code,303);
});
test("Трекер · отдельное право КПА, видимость и передача результата руководителю",async t=>{
  const {db,one,login}=await setup(t,true),req=await login();
  const due=require("../app/tasks").today(),view=assignment=>req("/roles",{op:"view",assignment});
  const owner=one("select employee from assignments where id=1").employee;
  const job={kind:"task",category:"kpa",reference:"Решение №7",owner,due,version:0,last:0,note:"Получить акт",token:require("node:crypto").randomUUID()};
  await view(2);
  assert.equal((await req("/clients/5/work",job)).code,403);
  db.exec("insert into grants values('role:head','kpa',1)");
  assert.equal((await req("/clients/5/work",job)).code,303);
  const id=one("select max(id) id from work_events").id;
  await view(9);
  assert.doesNotMatch((await req("/tasks?all=1")).text,/Получить акт/);
  await view(1);
  assert.match((await req("/tasks?group=kpa")).text,/Решение №7/);
  assert.equal((await req("/clients/5/work",{kind:"complete",prior:id,last:id,version:0,result:"done",note:"Акт получен",token:require("node:crypto").randomUUID()})).code,303);
  await view(2);
  assert.match((await req("/clients/5")).text,/Акт получен/);
  assert.match((await req("/tasks?all=1&group=kpa")).text,/Акт получен/);
});
test("Трекер · сигнал модели только в области сотрудника, без дублей",async t=>{
  const {login}=await setup(t,true),req=await login();
  const view=assignment=>req("/roles",{op:"view",assignment});
  await view(5);
  const path="/tasks?group=risk&run=risk-7";
  const page=(await req(path)).text;
  assert.ok(page.includes("Проверить сигнал"));
  const ref=page.match(/name="ref" value="([^"]+)"/)[1];
  const result={job:"risk-7",ref,result:"done",note:"Сверены сведения"};
  await view(1);
  assert.equal((await req("/tasks/signal",result)).code,409);
  await view(5);
  assert.equal((await req("/tasks/signal",result)).code,303);
  assert.equal((await req("/tasks/signal",result)).code,409);
  assert.doesNotMatch((await req("/tasks?group=risk")).text,/run=risk-7/);
});
