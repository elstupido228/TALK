// Постоянный реестр. Временные файлы мониторинга в него не поступают.
function registerStore(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS deal_client_key ON deals(id,client_id);
      CREATE TABLE IF NOT EXISTS contracts(
        id INTEGER PRIMARY KEY, client_id INTEGER NOT NULL REFERENCES clients(id),
        deal_id INTEGER UNIQUE, source TEXT NOT NULL, external_id TEXT NOT NULL,
        number TEXT NOT NULL, signed TEXT NOT NULL, amount INTEGER NOT NULL CHECK(amount>0),
        owner_id INTEGER NOT NULL REFERENCES users(id), author INTEGER NOT NULL REFERENCES users(id),
        created_at INTEGER NOT NULL, UNIQUE(source,external_id), UNIQUE(source,number),
        FOREIGN KEY(deal_id,client_id) REFERENCES deals(id,client_id));
      CREATE INDEX IF NOT EXISTS contracts_client ON contracts(client_id);
      CREATE TABLE IF NOT EXISTS contract_items(
        id INTEGER PRIMARY KEY, contract_id INTEGER NOT NULL REFERENCES contracts(id), name TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS client_contacts(
        client_id INTEGER PRIMARY KEY REFERENCES clients(id), name TEXT, phone TEXT, email TEXT);
      INSERT OR IGNORE INTO client_contacts SELECT id,contact_name,phone,email FROM clients
        WHERE contact_name IS NOT NULL OR phone IS NOT NULL OR email IS NOT NULL;
      CREATE TRIGGER IF NOT EXISTS contact_added AFTER INSERT ON clients
        WHEN NEW.contact_name IS NOT NULL OR NEW.phone IS NOT NULL OR NEW.email IS NOT NULL
        BEGIN INSERT INTO client_contacts VALUES(NEW.id,NEW.contact_name,NEW.phone,NEW.email); END;
      CREATE TRIGGER IF NOT EXISTS contact_edited AFTER UPDATE OF contact_name,phone,email ON clients
        BEGIN
          DELETE FROM client_contacts WHERE client_id=NEW.id;
          INSERT INTO client_contacts SELECT NEW.id,NEW.contact_name,NEW.phone,NEW.email
            WHERE NEW.contact_name IS NOT NULL OR NEW.phone IS NOT NULL OR NEW.email IS NOT NULL;
        END;
      COMMIT;`);
  } catch(e) { db.exec("ROLLBACK"); throw e; }

  const get=(sql,...args)=>db.prepare(sql).get(...args);
  const items=id=>db.prepare("SELECT name FROM contract_items WHERE contract_id=? ORDER BY id").all(id).map(r=>r.name);
  const client=id=>get("SELECT * FROM clients WHERE id=?",id);
  const byDeal=id=>get("SELECT id FROM contracts WHERE deal_id=?",id);
  const preparing=id=>get("SELECT kind FROM work_events WHERE deal_id=? ORDER BY id DESC LIMIT 1",id)?.kind==="approved";
  let pending=()=>false;
  const visible=(u,c)=>!!c && (u.permits("read",{owner_id:c.owner_id,stage:"monitoring"}) ||
    ((u.hasRole?.("spa")||u.hasRole?.("manager")) && u.permits("tasks") && pending(u,c)));
  const list=(u,id)=>db.prepare("SELECT * FROM contracts WHERE client_id=? ORDER BY signed DESC,id DESC").all(id).filter(c=>visible(u,c));
  function check(ok,message,status=400) {
    if(!ok) throw Object.assign(new Error(message),{status});
  }
  function register(u,id,f,{source="talk",externalId,inn,code}={}) {
    const number=(f.number||"").trim().toUpperCase(), signed=f.signed||"";
    const key=externalId||number;
    const names=(f.items||"").split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
    const raw=(f.amount||"").trim().replace(",",".");
    const amount=Number(raw.split(".")[0])*100+Number((raw.split(".")[1]||"").padEnd(2,"0"));
    check(number && number.length<=80 && !/[\r\n]/.test(number),"Укажите номер договора до 80 символов.");
    check(/^[1-9]\d{3}-\d\d-\d\d$/.test(signed) && Number.isFinite(Date.parse(signed)) &&
      new Date(signed).toISOString().slice(0,10)===signed && signed<=new Date().toLocaleDateString("sv-SE",{timeZone:"Europe/Moscow"}),
      "Проверьте дату подписания. Она не может быть в будущем.");
    check(/^\d{1,12}(\.\d{1,2})?$/.test(raw) && amount>0,"Укажите положительную сумму в рублях, до двух знаков после запятой.");
    check(names.length && names.length<=100 && names.every(x=>x.length<=200),"Укажите от 1 до 100 предметов, до 200 символов в строке.");
    db.exec("BEGIN IMMEDIATE");
    try {
      const c=client(id);
      check(c && (c.inn || c.client_code) && (!inn || c.inn===inn) && (!code || c.client_code===code),
        "Сверьте идентификаторы клиента перед регистрацией.",409);
      const d=f.deal ? get("SELECT * FROM deals WHERE id=?",f.deal) : null;
      if(f.deal) {
        check(d && d.client_id===id && (!d.inn || d.inn===c.inn) && (!d.client_code || d.client_code===c.client_code),
          "Сверьте клиента и исходную сделку.",409);
      }
      const owner_id=d?.owner_id||u.id;
      check(u.permits("edit",{owner_id,stage:"monitoring"}) && (!d || u.permits("edit",d)),"Недостаточно прав.",403);
      const old=get("SELECT * FROM contracts WHERE source=? AND (external_id=? OR number=?)",source,key,number);
      if(old) {
        check(visible(u,old) && old.client_id===id && old.number===number && (!externalId || old.external_id===key) &&
          (!d || d.id===old.deal_id) && old.signed===signed && old.amount===amount &&
          JSON.stringify(items(old.id))===JSON.stringify(names),"Номер или идентификатор уже используется. Сверьте реквизиты договора.",409);
        db.exec("COMMIT");
        return {id:old.id,repeat:true};
      }
      check(!d || (!byDeal(d.id) && !d.archived_at && !d.outcome && d.stage==="contract"),
        "Выберите свободную сделку на стадии «Договор».",409);
      if(d&&get("SELECT name FROM sqlite_master WHERE type='table' AND name='approval_details'")){
        const approved=get("SELECT a.decided FROM approval_details a JOIN work_events w ON w.id=a.event_id WHERE w.deal_id=? AND w.kind='approved' ORDER BY w.id DESC LIMIT 1",d.id);
        check(!approved||!preparing(d.id),"Сначала отметьте передачу проекта сторонам в карточке сделки.",409);
        check(!approved||signed>=approved.decided,"Дата подписания не может предшествовать решению.",409);
      }
      const result=db.prepare("INSERT INTO contracts(client_id,deal_id,source,external_id,number,signed,amount,owner_id,author,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)")
        .run(id,d?.id??null,source,key,number,signed,amount,owner_id,u.actorId||u.id,Date.now());
      const cid=Number(result.lastInsertRowid);
      const add=db.prepare("INSERT INTO contract_items(contract_id,name) VALUES(?,?)");
      for(const name of names)add.run(cid,name);
      db.exec("COMMIT");
      return {id:cid,repeat:false};
    } catch(e) { db.exec("ROLLBACK"); throw e; }
  }
  const all=u=>db.prepare("SELECT t.*,c.name,c.inn FROM contracts t JOIN clients c ON c.id=t.client_id ORDER BY signed DESC,t.id DESC").all().filter(t=>visible(u,t));
  return {preparing,setPending:fn=>{pending=fn;},register,list,visible,items,byDeal,all,find:id=>get("SELECT * FROM contracts WHERE id=?",id)};
}
module.exports={registerStore};
