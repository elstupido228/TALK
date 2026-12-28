const F=require("../seed/ews/features");
const today=()=>new Date().toLocaleDateString("sv-SE",{timeZone:"Europe/Moscow"});
function check(ok,message,status=400) {
  if(!ok) throw Object.assign(new Error(message),{status});
}
function lines(text,field) {
  return String(text||"").split(/\r?\n/).filter(s=>s.trim()).map(s=>{
    const columns=/[;\t]/.test(s)?s.trim().split(/[;\t]/).map(x=>x.trim()):s.trim().split(/\s+/);
    check(columns.length===2 || (columns.length===3 && /[;\t]/.test(s) && columns[2]),"Разделяйте столбцы табуляцией или точкой с запятой. В сумме не должно быть пробелов.");
    const [day,amount,id,...extra]=columns;
    check(!extra.length && (!id || field==="date"),"Проверьте число столбцов в строке.");
    const parts=day.split(".");
    return {[field]:parts.length===3?parts.reverse().join("-"):day,amount,...(id?{id}:{})};
  });
}
function normalize(rows,field,row) {
  const pay=field==="date", label=pay?"Поступления":"График";
  check(Array.isArray(rows) && rows.length<=1000 && (pay||rows.length),"Нужен полный график и список поступлений, не более 1000 строк каждый.");
  const result=[],keys=new Map();
  let total=0;
  for(const [i,item] of rows.entries()){
    const line=label+", строка "+(i+1)+". ";
    check(item && typeof item==="object" && Object.keys(item).every(k=>k===field||k==="amount"||(pay&&k==="id")),line+"Проверьте поля.");
    check(["string","number"].includes(typeof item.amount),line+"Проверьте сумму.");
    const day=item[field], amount=String(item.amount).replace(",",".");
    check(typeof day==="string" && /^\d{4}-\d\d-\d\d$/.test(day) && Number.isFinite(Date.parse(day)) &&
      new Date(day).toISOString().slice(0,10)===day && day>=row.signed && (!pay||day<=today()),line+(pay?"Дата оплаты должна быть от даты подписания до сегодняшнего дня.":"Укажите дату в формате ДД.ММ.ГГГГ не раньше подписания."));
    check(/^\d{1,12}(\.\d{1,2})?$/.test(amount),line+"Укажите рубли и до двух знаков после запятой.");
    const [rub,kop=""]=amount.split(".");
    const cents=Number(rub)*100+Number(kop.padEnd(2,"0"));
    check(cents>0,line+"Сумма должна быть больше нуля.");
    const entry={[field]:day,amount:cents};
    if(item.id!==undefined){
      check(typeof item.id==="string" && /^[^\s;]{1,80}$/.test(item.id),line+"Проверьте ID платежа.");
      entry.id=item.id;
      if(keys.has(item.id)){
        check(keys.get(item.id)===JSON.stringify(entry),line+"Один ID у разных платежей.",409);
        continue;
      }
      keys.set(item.id,JSON.stringify(entry));
    }
    total+=cents;
    check(Number.isSafeInteger(total),line+"Слишком большая общая сумма.");
    result.push(entry);
  }
  return result.sort((a,b)=>a[field].localeCompare(b[field])||a.amount-b.amount||String(a.id||"").localeCompare(b.id||""));
}
function paymentsStore(db,model) {
  db.exec("CREATE TABLE IF NOT EXISTS contract_snapshots(contract_id INTEGER NOT NULL REFERENCES contracts(id),version INTEGER NOT NULL,body TEXT NOT NULL,author INTEGER NOT NULL REFERENCES users(id),created_at INTEGER NOT NULL,PRIMARY KEY(contract_id,version))");
  const latest=db.prepare("SELECT version,body FROM contract_snapshots WHERE contract_id=? ORDER BY version DESC LIMIT 1");
  let onSnapshot;
  function save(row,u,input,onSaved) {
    check(input && Number.isSafeInteger(input.version) && input.version>=0 && input.full===true,"Нужен полный снимок с номером версии.");
    const schedule=normalize(input.schedule,"due",row),payments=normalize(input.payments,"date",row);
    const body=JSON.stringify({schedule,payments});
    db.exec("BEGIN IMMEDIATE");
    try {
      const current=latest.get(row.id), version=current?.version||0;
      if(current?.body===body){db.exec("COMMIT");return {version,repeat:true};}
      check(version===input.version,"Данные изменились. Обновите карточку и сверьте поступления.",409);
      const keyed=new Map(payments.filter(p=>p.id).map(p=>[p.id,p]));
      for(const old of current?JSON.parse(current.body).payments:[]){
        if(old.id)check(JSON.stringify(keyed.get(old.id))===JSON.stringify(old),"Поступление с ID нельзя изменить или убрать из снимка.",409);
      }
      db.prepare("INSERT INTO contract_snapshots VALUES(?,?,?,?,?)").run(row.id,version+1,body,u.actorId||u.id,Date.now());
      const snapshot=read(row,undefined,true);
      onSnapshot?.(row,u,snapshot);
      onSaved?.(snapshot);
      db.exec("COMMIT");
      return {version:version+1,repeat:false};
    } catch(e){db.exec("ROLLBACK");throw e;}
  }
  function read(row,day=today(),summary=false){
    const current=latest.get(row.id);
    if(!current)return {version:0,day,schedule:[],payments:[]};
    const {schedule,payments}=JSON.parse(current.body);
    const time=F.dnum(day);
    let sum=0,paid=0,due=0,oldest,next;
    for(const p of payments)if(p.date<=day)paid+=p.amount;
    for(const x of schedule){
      sum+=x.amount;
      if(sum>paid && (!next||next.due===x.due))next={due:x.due,remaining:sum-paid};
      if(x.due<day){
        due=sum;
        if(!oldest && sum>paid)oldest=x.due;
      }
    }
    const totals={...(summary&&next?{next}:{}),oldest:oldest||null,version:current.version,day,total:sum,paid,overdue:Math.max(0,due-paid),balance:Math.max(0,sum-paid),dpd:oldest?time-F.dnum(oldest):0};
    if(summary)return totals;
    const rub=x=>({...x,contract:row.id,amount:x.amount/100});
    const idx=F.prepare({today:day,clients:[{client:row.client_id,since:row.signed}],
      contracts:[{client:row.client_id,contract:row.id,date:row.signed}],
      schedule:schedule.map(rub),payments:payments.map(rub),events:[],reports:[]});
    const cl=idx.clients.get(row.client_id), f=F.features(idx,cl,time);
    return {...totals,schedule,payments,ewsDpd:F.contractDpd(cl.contracts[0],time),
      score:f?F.score(model,f).score:null};
  }
  return {read,save,setSnapshotHook:fn=>{onSnapshot=fn;}};
}
module.exports={paymentsStore,lines};
