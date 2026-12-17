// Явный запуск только для тестового стенда. Без автозапуска при старте портала.
const assert=require("node:assert/strict");
const source="demo-register-v1";
function demoContracts(db,remove=false) {
  const day=new Date().toLocaleDateString("sv-SE",{timeZone:"Europe/Moscow"});
  const date=n=>new Date(Date.parse(day)+n*86400000).toISOString().slice(0,10);
  const defs=[
    ["ДЕМО-101","0000000003","monitor","Седельный тягач",35,40000],
    ["ДЕМО-102","0000000003","monitor","Полуприцеп",0,100000],
    ["ДЕМО-103","0000000002","manager","Экскаватор",12,25000],
    ["ДЕМО-104","0000000001","manager","Фургон",2,0],
    ["ДЕМО-105","0000000001","manager","Погрузчик",null,0]
  ];
  const get=(sql,...args)=>db.prepare(sql).get(...args);
  const run=(sql,...args)=>db.prepare(sql).run(...args);
  const employee=role=>get("SELECT a.employee FROM assignments a JOIN staff s ON s.id=a.employee WHERE s.synthetic=1 AND a.role=? ORDER BY a.id LIMIT 1",role)?.employee;
  const author=employee("admin");
  assert.ok(author,"Нет демонстрационного администратора");
  const ids=[];
  db.exec("BEGIN IMMEDIATE");
  try{
    for(const [number,inn,role,asset,late,paid] of defs){
      const client=get("SELECT id FROM clients WHERE inn=? AND EXISTS(SELECT 1 FROM deals WHERE client_id=clients.id AND demo=1)",inn);
      const owner=employee(role);
      assert.ok(client && owner,"Нет условного клиента или назначения");
      const old=get("SELECT * FROM contracts WHERE source=? AND external_id=?",source,number);
      if(remove){
        if(!old)continue;
        assert.ok(old.author===author && old.client_id===client.id && old.owner_id===owner && old.number===number && !old.deal_id);
        assert.equal(get("SELECT count(*) n FROM contract_snapshots WHERE contract_id=?",old.id).n,late===null?0:1,"Изменённый договор требует сверки");
        run("DELETE FROM contract_snapshots WHERE contract_id=? AND version=1 AND author=?",old.id,author);
        run("DELETE FROM contract_items WHERE contract_id=? AND name=?",old.id,asset);
        run("DELETE FROM contracts WHERE id=? AND source=?",old.id,source);
        continue;
      }
      if(old){ids.push(old.id);continue;}
      assert.ok(!get("SELECT 1 FROM contracts WHERE number=?",number),"Номер договора занят");
      const id=run("INSERT INTO contracts(client_id,source,external_id,number,signed,amount,owner_id,author,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
        client.id,source,number,number,date(-75),30000000,owner,author,Date.now()).lastInsertRowid;
      ids.push(id);
      run("INSERT INTO contract_items(contract_id,name) VALUES(?,?)",id,asset);
      if(late===null)continue;
      const schedule=[date(-late),date(15),date(45)].map(due=>({due,amount:10000000}));
      const payments=paid?[{date:date(-late),amount:paid*100}]:[];
      run("INSERT INTO contract_snapshots VALUES(?,?,?,?,?)",id,1,JSON.stringify({schedule,payments}),author,Date.now());
    }
    db.exec("COMMIT");
    return ids;
  }catch(e){db.exec("ROLLBACK");throw e;}
}
module.exports={demoContracts};
if(require.main===module){
  assert.equal(process.env.TALK_STAGING_DEMO,"1");
  assert.ok(["add","remove"].includes(process.argv[2]));
  const db=require("../app/db").open();
  try{console.log("demo contracts",demoContracts(db,process.argv[2]==="remove"));}
  finally{db.close();}
}
