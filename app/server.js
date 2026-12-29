// Точка входа портала: маршруты, проверка сессии и прав.
const http = require("node:http");
const fs = require("node:fs");
const path = require("node:path");
const { open } = require("./db");
const { createAuth, can, SESSION_TTL_MS } = require("./auth");
const H = require("./http");
const V = require("./views");
const { calcPage } = require("./calc/build");
const { createGateway } = require("./extract/gateway");
const { monitoringPage } = require("./monitoring/build");
const { portfolioSummary } = require("./monitoring/summary");
const { createEws } = require("./monitoring/ews");
const { createRiskMaps } = require("./monitoring/risk-maps");
const { createDeals } = require("./deals");
const { createClients, norm } = require("./clients");
const W = require("./views-work");
const VC = require("./views-clients");
const VT = require("./views-tasks");
const VL = require("./views-list");
const DF = require("./deal-filter");
const STAGES = require("./stages");
const { createTasks, today: taskToday, addDays: shiftDay } = require("./tasks");
const { createFiles, sizeText } = require("./files");
const { createConnectors } = require("./connectors/core");
const CONNECTORS = [require("./connectors/cbr"), require("./connectors/dadata"), require("./connectors/fin"), ...require("./connectors/sandboxes")];
const { toDocs, annualClasses, annualMargins } = require("./check");

const PUB = path.join(__dirname, "public");
const JS = "text/javascript; charset=utf-8";
// [файл, тип, cache-control]; библиотеки версионированы — кэшируются на сутки
const STATIC = {
  "/static/style.css": [path.join(PUB, "style.css"), "text/css; charset=utf-8", "no-cache"],
  "/static/forms.js": [path.join(PUB, "forms.js"), JS, "no-cache"],
  // значок вкладки; /favicon.ico браузеры запрашивают сами — отдаётся тот же SVG
  "/favicon.svg": [path.join(PUB, "favicon.svg"), "image/svg+xml", "public, max-age=86400"],
  "/favicon.ico": [path.join(PUB, "favicon.svg"), "image/svg+xml", "public, max-age=86400"],
  "/vendor/jszip.min.js": [path.join(PUB, "vendor", "jszip.min.js"), JS, "public, max-age=86400"],
  "/vendor/pdf.min.js": [path.join(PUB, "vendor", "pdf.min.js"), JS, "public, max-age=86400"],
  "/vendor/pdf.worker.min.js": [path.join(PUB, "vendor", "pdf.worker.min.js"), JS, "public, max-age=86400"],
  "/vendor/xlsx.full.min.js": [path.join(PUB, "vendor", "xlsx.full.min.js"), JS, "public, max-age=86400"],
};

// Безопасный адрес возврата после входа: только локальный путь.
const safeNext = (s) => (typeof s === "string" && s.startsWith("/") && !s.startsWith("//") && !s.startsWith("/\\") ? s : "/");

function sessionCookie(req, token, maxAgeSec) {
  return `sid=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${H.isHttps(req) ? "; Secure" : ""}`;
}

function createApp(db, opts = {}) {
  const auth = createAuth(db);
  const recentLog = db.prepare("SELECT * FROM connector_log ORDER BY at DESC LIMIT 100");
  const gateway = opts.gateway || createGateway({ db });
  const connectors = opts.connectors || createConnectors(db, CONNECTORS);
  // Шлюз распознавания — отдельный модуль (POST /api/extract), но на «Источниках данных» показывается рядом с коннекторами
  const sourcesList = () => {
    const g = gateway.status();
    return [...connectors.describe(), { id: "extract", title: "Распознавание PDF (OpenAI)", what: "Страницы отчётности → значения по кодам строк на все даты документа", mode: "live", ops: null, health: g.enabled ? { state: "ready", note: `модель ${g.model}, осталось запросов на сегодня: ${g.remaining}` } : { state: "off", note: g.reason } }];
  };
  const demoInns = (process.env.DEMO_INNS || "").split(",").map((s) => s.trim()).filter((s) => /^\d{10}(\d{2})?$/.test(s));

  // Последние проверки пользователя: ИНН из журнала коннектора отчётности, название и класс — из кэша ответов
  const q = {
    recentFin: db.prepare("SELECT request FROM connector_log WHERE connector = 'fin' AND user_id = ? ORDER BY id DESC LIMIT 50"),
    cache: db.prepare("SELECT value FROM connector_cache WHERE key = ?"),
  };
  function recentChecks(user) {
    const inns = [];
    for (const { request } of q.recentFin.all(user.id)) {
      const inn = (request.match(/"inn":"(\d+)"/) || [])[1];
      if (inn && !inns.includes(inn)) inns.push(inn);
      if (inns.length === 5) break;
    }
    const cached = (key) => { const r = q.cache.get(key); return r ? JSON.parse(r.value) : null; };
    return inns.map((inn) => {
      const party = cached(`dadata:party:${JSON.stringify({ inn })}`);
      const fin = cached(`fin:reports:${JSON.stringify({ inn })}`);
      const y = fin?.reports?.length ? annualClasses(fin)[0] : null;
      return { inn, name: party?.name || fin?.org?.name || null, cls: y ? y.cls : null, year: y?.year || null };
    });
  }
  const clients = createClients(db);
  const ews = opts.ews || createEws();
  const riskMaps = createRiskMaps(db, ews.model);
  ews.setExpertMap(() => riskMaps.active());
  const deals = opts.deals || createDeals(db, { portfolio: portfolioSummary(ews), clients });
  // «Мониторинг» показывает клиента наименованием и ИНН из справочника портала (связь — clients.client_code = ID)
  const byCode = db.prepare("SELECT name, inn FROM clients WHERE client_code = ?");
  ews.setLookup((id) => byCode.get(id) || null);
  const tasks = createTasks(db, deals);
  // просроченные задачи: всего и у пользователя (плитка главной)
  // Одна выборка на запрос для меню, главной и страницы задач.
  function inbox(u){
    const names=new Map(db.prepare("SELECT id,name FROM users").all().map(a=>[a.id,a.name]));
    const workItems=work.queue(u,contracts.all(u),accessibleClient).map(t=>({...t,assignee_name:names.get(t.assignee_id)}));
    const dealItems=openTasks(u).map(t=>({...t,canToggle:u.permits("tasks",deals.get(t.deal_id))}));
    const requests=committee.queue(u,id=>accessibleClient(u,clients.get(id)),id=>{
      const c=clients.get(id),party=rankingSource("dadata","party",c.inn);
      return commercial.decision(commercial.profile(currentReview(c),party,u.ranking),u.ranking,party).eligible;
    });
    return tracker.enrich(u,[...workItems,...dealItems,...requests],names);
  }
  // документы сделок — рядом с базой (DATA_DIR/files); в тестах — отдельный каталог (opts.filesDir)
  const files = createFiles(db, deals, opts.filesDir || path.join(process.env.DATA_DIR || path.join(__dirname, "..", "data"), "files"));
  // исполнители задач — те, кто может вести сделки
  const demoMode=opts.demo ?? process.env.TALK_STAGING_DEMO==="1";
  const org=require("./organization").organization(db,demoMode);
  org.seed(deals);
  const exercises=demoMode?require("./demo-pack").pack(db,deals):null;
  const contracts=require("./contracts").registerStore(db);
  const {paymentsStore,lines}=require("./contract-payments");
  const ledger=paymentsStore(db,ews.model);
  const approval=require("./approval");
  const boards=require("./boards");boards.init(db);
  const commercial=require("./commercial"),profiles=commercial.store(db);
  const committee=require("./committee").store(db);
  const currentReview=c=>committee.latest(profiles.latest(c));
  const ranking=require("./ranking"),rating=ranking.store(db);
  function rankingSource(id,op,inn){
    if(!inn)return null;
    if(/^0{9}[1-3]$/.test(inn))return {source:"sandbox",data:require("./connectors/"+id).ops[op].sandbox({inn})};
    return connectors.peek?.(id,op,{inn});
  }
  const ownership=require("./client-owners").ownership(db,org,deals,contracts);
  const work=require("./servicing").servicing(db,contracts,ledger,org,deals,(u,c)=>accessibleClient(u,c));
  const ruleStore=require("./tracker-rules").store(db);
  const tracker=require("./tracker").create(db,work,deals,contracts,tasks,clients,ews);
  const investments=require("./investments").store(db);
  const handover=require("./handover").handover(db,org,deals,contracts,work);
  const canLoad=(u,row)=>u.permits("upload",{owner_id:row.owner_id,stage:"monitoring"});
  const contractView=require("./views-contracts");
  const clientDeals=(u,c)=>deals.byClient(c.id).filter(u.visible).map(d=>({...d,paused:!!tracker.pause(d.id),preparing:d.stage==="contract"&&contracts.preparing(d.id),signed:!!contracts.byDeal(d.id)}));
  const contractModel=(u,c)=>({
    timeline:tracker.timeline(u,c),events:investments.list(c),ownership:ownership.model(u,c),canLaunch:canLaunch(u,c),work:work.model(u,"client",c),contracts:contracts.list(u,c.id),
    register:u.permits("edit",{owner_id:u.id,stage:"monitoring"}) &&
      (!u.limited || deals.byClient(c.id).some(d=>u.permits("edit",d)))
  });
  const salesInfo=db.prepare("SELECT id,number,signed,amount FROM contracts WHERE deal_id=?");
  const visibleDeals = u => deals.list().filter(u.visible).map(d=>{
    d.paused=!!tracker.pause(d.id);
    const sale=salesInfo.get(d.id);
    return sale?{...d,signed:sale.signed,contractNumber:sale.number,amount_mln:sale.amount/1e8}:d;
  });
  const taskEditors=(u,d)=>editors(u).filter(a=>a.id===u.id || !db.prepare("SELECT id FROM staff WHERE id=?").get(a.id) ||
    org.context(a).permits("tasks",d));
  const accessibleClient = (u,c,write=false) => {
    if(!c)return false;
    if(!u.limited)return !write || u.permits("edit");
    const linked=deals.byClient(c.id);
    return write ? linked.length>0 && linked.every(d=>u.permits("edit",d)) :
      // Запрос заключения открывает только сделку. Для общей истории клиента нужно собственное основание.
      linked.some(d=>u.permits("read",d)) || contracts.list(u,c.id).length>0 || ownership.sees(u,c);
  };
  const canLaunch=(u,c)=>{
    if(!c||!u.permits("edit"))return false;
    if(u.limited&&ownership.current(c.id))return ownership.mine(u,c);
    return accessibleClient(u,c,true);
  };
  const clientsFor=(u,q)=>clients.list(q).filter(c=>accessibleClient(u,c));
  const openTasks=u=>tasks.open().filter(t=>u.taskVisible(t,deals.get(t.deal_id)));
  const editors=(u,key="tasks")=>auth.listUsers().filter(a=>u.candidate(a.id,key));
  const nextTasks = u => { const m=new Map(); for(const t of openTasks(u))if(!m.has(t.deal_id))m.set(t.deal_id,t);return m; };
  // ближайшая открытая задача по каждой сделке (для карточек канбана)

  async function homeModel(user) {
    const assigned=Object.keys(require("./organization").roles).filter(user.hasRole);
    const role=user.full?null:user.viewRole||(assigned.length===1?assigned[0]:null);
    const common={role,canEdit:can(user,"deals.edit")};
    if(role==="admin"&&user.permits("manage")){
      const active=org.active();
      return {...common,access:{people:new Set(active.map(a=>a.employee)).size,assignments:active.length,
        units:org.all("SELECT count(*) n FROM org_units")[0].n,
        exceptions:org.all("SELECT count(DISTINCT subject) n FROM grants WHERE subject LIKE 'staff:%'")[0].n}};
    }
    let keyRate;
    if(!role||role==="manager"||role==="sales"){
      const fresh=connectors.call("cbr","key-rate",{},{userId:user.id}).catch(()=>null);
      keyRate=connectors.peek("cbr","key-rate",{})||await Promise.race([fresh,new Promise(r=>setTimeout(r,1500))]);
    }
    const registered=contracts.all(user);
    const portfolio=registered.map(c=>({...c,ledger:ledger.read(c,undefined,true)}));
    let comparison;
    if(role==="director"){
      const day=shiftDay(taskToday(),-7);
      comparison={day,changes:portfolio.filter(c=>c.ledger.version).map(c=>{
        const before=c.signed<=day?ledger.read(c,day,true).overdue:0;
        return {id:c.id,number:c.number,delta:c.ledger.overdue-before};
      })};
    }
    const lateContracts=portfolio.map(c=>c.ledger).filter(l=>l.overdue);
    const team=user.full||["head","sales","director","admin"].some(user.hasRole);
    const late=user.inbox.filter(t=>t.due&&t.due<taskToday());
    const queue=user.inbox.filter(t=>team||t.assignee_id===user.id);
    const clientCount=["manager","head"].includes(role)?clientsFor(user,"").filter(c=>role==="manager"?ownership.mine(user,c):!ownership.current(c.id)&&ownership.allowed(user,c)).length:0;
    return {...common,clientCount,comparison,portfolio,queue,lateContracts,debt:require("./servicing").money(lateContracts.reduce((a,l)=>a+l.overdue,0)), summary: role?null:portfolioSummary(ews,user), keyRate, deals: visibleDeals(user), team,lateTasks:late.length,myLate:late.filter(t=>t.assignee_id===user.id).length };
  }

  // Поля сделки из формы (запуск и правка). Ошибка — {status: 400, field}
  // Ошибки — все сразу: {status: 400, errors: {поле: текст}}. launch — запуск: нужен ИНН или предмет.
  function dealFields(f, { launch = false } = {}) {
    const errors = {};
    const raw = String(f.inn || ""), inn = raw.replace(/\D/g, "");
    if (/[^\d\s]/.test(raw)) errors.inn = "ИНН — только цифры: 10 для организации, 12 для ИП.";
    else if (inn && !/^(\d{10}|\d{12})$/.test(inn)) errors.inn = "ИНН — 10 или 12 цифр.";
    // число с запятой или точкой; «1e3», «0x10» и подобное — ошибка, а не 1000
    const num = (x) => { const s = String(x ?? "").replace(/\s/g, ""); return s === "" ? null : /^-?\d+([.,]\d+)?$/.test(s) ? Number(s.replace(",", ".")) : NaN; };
    const amount = num(f.amount);
    if (amount !== null && !(amount > 0 && amount < 1e6)) errors.amount = "Сумма — положительное число, млн руб.";
    const term = num(f.term);
    if (term !== null && !(Number.isInteger(term) && term >= 1 && term <= 120)) errors.term = "Срок — целое число месяцев от 1 до 120.";
    const optionalNumber = (key, label, { min = 0, max = 1e6 } = {}) => {
      const value = num(f[key]);
      if (value !== null && !(value >= min && value <= max)) errors[key] = `${label} — число от ${min} до ${max}.`;
      return value;
    };
    const asset_cost_mln = optionalNumber("asset_cost", "Стоимость предмета, млн руб.", { min: 0.01 });
    const advance_pct = optionalNumber("advance_pct", "Аванс, %", { min: 0, max: 100 });
    const funding_rate_pct = optionalNumber("funding_rate_pct", "Ставка фондирования, %", { min: 0, max: 100 });
    const margin_pct = optionalNumber("margin_pct", "Маржа, %", { min: -100, max: 100 });
    const delivery_due = String(f.delivery_due || "").trim() || null;
    if (delivery_due && !/^\d{4}-\d{2}-\d{2}$/.test(delivery_due)) errors.delivery_due = "Срок поставки — дата.";
    const guarantor_inn_raw = String(f.guarantor_inn || ""), guarantor_inn = guarantor_inn_raw.replace(/\D/g, "") || null;
    if (guarantor_inn_raw && (/[^\d\s]/.test(guarantor_inn_raw) || !/^(\d{10}|\d{12})$/.test(guarantor_inn))) errors.guarantor_inn = "ИНН поручителя — 10 или 12 цифр.";
    const approval_status = String(f.approval_status || "").trim() || null;
    const approvalStatuses = new Set(["На согласовании", "Рассмотрено", "Одобрено", "Отклонено", "Передано на мониторинг"]);
    if (approval_status && !approvalStatuses.has(approval_status)) errors.approval_status = "Выберите статус согласования из списка.";
    const asset = W.ASSETS.includes(f.asset) ? f.asset : null;
    const client_name = String(f.client_name || "").trim().slice(0, 200) || null, contact_name = String(f.contact_name || "").trim().slice(0, 120) || null;
    const phone = String(f.phone || "").trim().slice(0, 40) || null;
    if (phone && !/^[+\d\s()-]{5,40}$/.test(phone)) errors.phone = "Телефон — цифры, пробелы, скобки, «+» и «-».";
    // ошибка не одного поля, а формы целиком — показывается над полями (errors.any)
    if (launch && !inn && !asset && !client_name && !errors.inn) errors.any = "Укажите ИНН или наименование клиента либо выберите предмет лизинга.";
    if (Object.keys(errors).length) throw Object.assign(new Error(Object.values(errors).join(" ")), { status: 400, errors });
    return { inn: inn || null, asset, amount_mln: amount, term_months: term, comment: String(f.comment || "").trim().slice(0, 500) || null, asset_cost_mln, delivery_due, advance_pct, works_scope: String(f.works_scope || "").trim().slice(0, 120) || null, funding_rate_pct, margin_pct, guarantor: String(f.guarantor || "").trim().slice(0, 200) || null, guarantor_inn, approval_status, client: { name: client_name, contact_name, phone } };
  }

  // Ответ после успешного действия: перенаправление и короткое сообщение (cookie flash читает скрипт форм)
  const done = (res, to, msg) => H.redirect(res, to, { "set-cookie": `flash=${encodeURIComponent(msg)}; Path=/; Max-Age=60; SameSite=Lax` });
  const FIELD_LABEL = { inn: "ИНН", asset: "предмет", amount_mln: "расчётная сумма договора", term_months: "срок лизинга", asset_cost_mln: "стоимость предмета", delivery_due: "срок поставки", advance_pct: "аванс", works_scope: "ПНР / СМР", funding_rate_pct: "ставка фондирования", margin_pct: "маржа", guarantor: "поручитель", guarantor_inn: "ИНН поручителя", approval_status: "статус согласования", comment: "примечание", client: "клиент" };

  // Одноразовые токены формы запуска: повторная отправка той же формы (двойной клик, повтор после обрыва связи)
  // не создаёт вторую сделку, а ведёт к уже созданной. null — сделка ещё создаётся.
  const onces = new Map();
  async function once(token, run) {
    if (!/^[\w-]{16,64}$/.test(token || "")) return run();
    while (onces.get(token) === null) await new Promise((r) => setTimeout(r, 100));
    if (onces.has(token)) return { id: onces.get(token), repeated: true };
    onces.set(token, null);
    try {
      const id = await run();
      onces.set(token, id);
      if (onces.size > 2000) onces.delete(onces.keys().next().value);
      return { id };
    } catch (e) { onces.delete(token); throw e; }
  }

  // Проверка клиента для сделки: DaData + ГИР БО. Условный ответ песочницы (fallback при недоступном источнике)
  // в сделку с реальным ИНН не подставляется — вместо этого пометка «источник недоступен».
  async function checkClient(user, inn) {
    const call = (id, op) => connectors.call(id, op, { inn }, { userId: user.id }).catch(() => null);
    const [party, fin] = await Promise.all([call("dadata", "party"), call("fin", "reports")]);
    const usable = (r) => (r && !r.fallback ? r : null);
    return { party: usable(party), fin: usable(fin) };
  }
  function checkSummary(inn, { party, fin }) {
    const p = party?.data, f = fin?.data;
    const title = p?.found ? p.name : `ИНН ${inn}`;
    const down = [!party && "DaData", !fin && "ГИР БО"].filter(Boolean);
    if (down.length) return { title, cls: null, note: `${down.length > 1 ? "Источники" : "Источник"} ${down.map((s) => `«${s}»`).join(" и ")} ${down.length > 1 ? "недоступны" : "недоступен"}: проверка не выполнена — «Проверить снова»`, ok: false };
    if (p.found === false) return { title, cls: null, note: "DaData: организация с таким ИНН не найдена", ok: true };
    const y = f.reports?.length ? annualClasses(f)[0] : null;
    let note = y ? (y.cls ? `Предварительный класс по годовой отчётности за ${y.year} (ГИР БО)` : `Отчётность за ${y.year}: нет итоговых строк, класс не рассчитан`) : "Годовая отчётность в ГИР БО не найдена или не раскрыта";
    if (p.status && p.status !== "ACTIVE") note = `Статус: ${p.status_label}. ${note}`;
    return { title, cls: y ? y.cls : null, note, ok: true };
  }

  // Карточка сделки: клиент (DaData, ГИР БО) — из кэша коннекторов, без условных ответов
  async function dealModel(user, deal) {
    const client = deal.inn ? await checkClient(user, deal.inn) : null;
    const classes = client?.fin?.data?.reports?.length ? annualClasses(client.fin.data) : [];
    const documents=files.byDeal(deal.id);
    const basis=require("./underwriting").evidence(deal,client,classes,documents);
    return { phase:boards.phase(db,deal.id),pause:tracker.pause(deal.id),canPause:deal.owner_id===user.id&&user.permits("edit",deal)&&!work.outstanding(deal.id), work:{...work.model(user,"deal",deal),...basis},deal, events: deals.events(deal.id), canEdit: user.permits("edit",deal), canTransfer:user.permits("transfer",deal), owners:editors(user,"transfer"), canTask:user.permits("tasks",deal), client, classes, clientRec: deal.client_id && accessibleClient(user,{id:deal.client_id}) ? clients.get(deal.client_id) : null, tasks: tasks.byDeal(deal.id).filter(t=>user.taskVisible(t,deal)).map(t=>({...t,paused:tracker.isPause(t.id)})), users: taskEditors(user,deal), sale:salesInfo.get(deal.id), saleVisible:contracts.visible(user,contracts.find(salesInfo.get(deal.id)?.id||-1)), user, files:documents };
  }

  async function launchDeal(user, f, selected) {
    const v = dealFields(f, { launch: true });
    // по этому ИНН уже есть сделки в работе — новая создаётся только после явного подтверждения
    // (без ИНН — у клиента с тем же наименованием)
    const known = selected || (v.inn ? clients.byInn(v.inn) : v.client.name ? clients.list(v.client.name).find((c) => !c.inn && norm(c.name) === norm(v.client.name)) : null);
    if(known && !canLaunch(user,known))throw Object.assign(new Error("Клиент недоступен для изменения."),{status:403});
    const dups = f.dup_ok !== "1" ? visibleDeals(user).filter((d) => !d.outcome && (!selected || (!d.archived_at && !contracts.byDeal(d.id))) && ((v.inn && d.inn === v.inn) || (known && d.client_id === known.id))) : [];
    if (dups.length) throw Object.assign(new Error(v.inn ? "По этому ИНН уже есть сделки в работе." : "У клиента с таким наименованием уже есть сделки в работе."), { status: 409, dups, byInn: !!v.inn });
    let sum = { title: null, cls: null, note: v.inn ? null : "ИНН ещё не указан" };
    if (v.inn) sum = checkSummary(v.inn, await checkClient(user, v.inn));
    // наименование: введённое пользователем > DaData > временное «ИНН …»
    const fromSource = v.inn && sum.ok && sum.title !== `ИНН ${v.inn}` ? sum.title : null;
    const existing=selected||(v.inn?clients.byInn(v.inn):known);
    if(existing&&!canLaunch(user,existing))throw Object.assign(new Error("Проверьте закрепление клиента."),{status:403});
    let client = selected || (existing&&ownership.mine(user,existing)?existing:null) || clients.ensure({ inn: v.inn, name: v.client.name || fromSource || (v.inn ? `ИНН ${v.inn}` : null), source: v.client.name ? "manual" : fromSource ? "dadata" : "placeholder", contact_name: v.client.contact_name, phone: v.client.phone });
    if (client && fromSource && accessibleClient(user,client,true)) client = clients.nameFromSource(client.id, fromSource);
    const title = client ? client.name : `Без клиента${v.asset ? ` · ${v.asset}` : ""}`;
    const create=()=>deals.create({ ...v, title, client_id: client?.id ?? null, cls: sum.cls, note: sum.note, userId: user.id });
    return selected&&f.news?investments.launch(selected,f.news,create):create();
  }

  // Повторная проверка клиента сделки (после смены ИНН или когда источник был недоступен)
  async function recheckDeal(user, deal, reason) {
    if (!deal.inn) return deals.setCheck(deal.id, { title: deal.title, cls: null, note: "ИНН ещё не указан" }, user.id, null);
    const sum = checkSummary(deal.inn, await checkClient(user, deal.inn));
    // название сделки — по клиенту: DaData заменяет только временное «ИНН …»
    const linked=deal.client_id ? clients.get(deal.client_id) : null;
    const client = accessibleClient(user,linked,true) && sum.ok && sum.title !== `ИНН ${deal.inn}` ? clients.nameFromSource(deal.client_id, sum.title) : linked;
    if (client) sum.title = client.name;
    deals.setCheck(deal.id, sum, user.id, `${reason}: ${sum.ok ? `${sum.title}${sum.cls ? `, класс ${sum.cls}` : ""}` : "источник недоступен"}`);
  }

  // «Проверка по ИНН»: DaData + отчётность + песочницы; классы — по формулам core.js
  async function checkModel(user, url) {
    const inn = (url.searchParams.get("inn") || "").replace(/\D/g, "");
    const m = { inn, demo: demoInns };
    // пришли из карточки сделки (?deal=…) — ссылка «← К сделке»
    const from = deals.get(Number(url.searchParams.get("deal")) || 0);
    if (user.visible(from)) m.backDeal = { id: from.id, title: from.title };
    if (!inn) return m;
    if (!/^(\d{10}|\d{12})$/.test(inn)) return { ...m, error: "ИНН — 10 или 12 цифр." };
    const call = (id, op) => connectors.call(id, op, { inn }, { userId: user.id }).catch((e) => ({ failed: e.message }));
    const [party, fin, kontur, spark, onec, crm] = await Promise.all([call("dadata", "party"), call("fin", "reports"), call("kontur", "check"), call("spark", "risk"), call("onec", "contracts"), call("crm", "applications")]);
    if (party.failed) return { ...m, error: `DaData: ${party.failed}` };
    const ok = (r) => (r.failed ? null : r);
    const portal = { contracts:contracts.all(user).filter(c=>c.inn===inn), client: accessibleClient(user,clients.byInn(inn))?clients.byInn(inn):null, deals: visibleDeals(user).filter((d) => d.inn === inn) };
    return { ...m, review:currentReview(portal.client), party, fin: ok(fin), classes: fin.data?.reports ? annualClasses(fin.data) : [], margins: fin.data?.reports ? annualMargins(fin.data) : null, docs: fin.data?.reports ? toDocs(fin.data) : [], side: { kontur: ok(kontur), spark: ok(spark), onec: ok(onec), crm: ok(crm) }, portal };
  }

  // Страницы для вошедших: [путь, право, рендер]
  function selection(u,url){
    const q=(url.searchParams.get("q")||"").trim(),filter=url.searchParams.get("profile")||"",owner=url.searchParams.get("owner")||"";
    const list=clientsFor(u,q).map(c=>{
      const cached=rankingSource("dadata","party",c.inn);
      const key=commercial.decision(commercial.profile(currentReview(c),cached,u.ranking),u.ranking,cached).key;
      const rank=["pass","secondary","pending"].includes(key)?ranking.score(u.ranking,cached,rankingSource("fin","reports",c.inn)):null;
      return {...c,key,rank,manager:ownership.current(c.id),deals:clientDeals(u,c)};
    });
    const ranked=url.searchParams.get("sort")==="rating";
    const order={pass:0,secondary:1,pending:2,review:3,blocked:4};
    if(ranked)list.sort((a,b)=>order[a.key]-order[b.key]||(b.rank?.low??0)-(a.rank?.low??0)||(a.rank?.missing??0)-(b.rank?.missing??0));
    return {q,filter,owner,ranked,canEdit:can(u,"deals.edit"),clients:list.filter(c=>
      (!filter||c.key===filter)&&(owner==="free"?!c.manager&&ownership.allowed(u,c):owner==="mine"?c.manager?.manager===u.id:true))};
  }
  const campaign=require("./campaigns"),campaigns=campaign.store(db,org,accessibleClient,selection);
  const control=require("./control");
  const results=u=>[...tracker.completed(u),...work.completed(u),...tasks.recentDone().filter(t=>u.taskVisible(t,deals.get(t.deal_id))).map(t=>({...t,group:"sales",canToggle:!tracker.isPause(t.id)&&u.permits("tasks",deals.get(t.deal_id))}))].sort((a,b)=>b.done_at-a.done_at);
  const PAGES = {
    "/tasks/decisions":["pages.view",(u,url)=>control.decisions(u,url,work.completed(u))],
    "/tasks/routes":["pages.view",(u,url)=>{
      const all=visibleDeals(u),f={...DF.parseFilter(new URL("http://localhost/")),status:"all"};
      return boards.routes(u,{url,db,work,ledger,contracts,all,f,rows:all});
    }],
    "/contracts": ["pages.view",(u,url)=>contractView.registerPage(u,contracts.all(u),ledger,url.searchParams)],
    // Сохранена совместимость со старыми ссылками на главную.
    "/": ["pages.view", async (u, url) => W.dashboardPage(u, { ...(await homeModel(u)), form: url.searchParams.has("client_name") || url.searchParams.has("inn") ? { values: { inn: url.searchParams.get("inn") || "", client_name: url.searchParams.get("client_name") || "" } } : undefined })],
    "/clients": ["pages.view",(u,url)=>VC.clientsPage(u,{...selection(u,url),campaign:campaign.allowed(u)?"/campaigns"+campaign.query(url):null})],
    // канбан: поиск и ответственный (стадия — колонки, отказы — отдельным блоком); список — все условия и сортировка
    "/deals": ["pages.view", (u, url) => { const f = { ...DF.parseFilter(url), status: url.searchParams.has("status") ? DF.parseFilter(url).status : "all" }; const all = visibleDeals(u);
      if((u.demo||u.limited)&&boards.boards(u).length&&!["signed","refused","archived"].includes(f.status)&&f.set!=="contract")return boards.page(u,{url,db,work,ledger,contracts,all,f,rows:DF.filterDeals(all,f,u.id),users:editors(u),canEdit:can(u,"deals.edit")},W.newDealForm);
      return W.dealsBoard(u, { deals: DF.filterDeals(all, f, u.id), f, users: editors(u), total: all.length, canEdit: can(u, "deals.edit"), nextTasks: nextTasks(u) }); }],
    "/deals/list": ["pages.view", (u, url) => { const f = DF.parseFilter(url), all = visibleDeals(u), t = nextTasks(u); return VL.dealsList(u, { deals: DF.sortDeals(DF.filterDeals(all, f, u.id), f, t), f, users: editors(u), total: all.length, tasks: t, canEdit: can(u, "deals.edit") }); }],
    "/search": ["pages.view", (u, url) => { const q = (url.searchParams.get("q") || "").trim().slice(0, 100); return VL.searchPage(u, { q, contracts:q?contracts.all(u).filter(c=>c.number.toLowerCase().includes(q.toLowerCase())||c.name.toLowerCase().includes(q.toLowerCase())||c.inn?.includes(q)).sort((a,b)=>Number(b.number===q.toUpperCase())-Number(a.number===q.toUpperCase())):[], clients: q ? clientsFor(u,q) : [], deals: q ? DF.filterDeals(visibleDeals(u), { q, status: "all" }, u.id) : [] }); }],
    "/tasks": ["pages.view", (u, url) => VT.tasksPage(u, { tracker,url,employee:Number(url.searchParams.get("employee")),tasks:u.inbox, done: results(u), mine: !url.searchParams.has("all"), canEdit: u.permits("tasks"), userId: u.id })],
    "/process": ["pages.view", (u) => V.processPage(u)],
    "/calc": ["calc.use", (u) => calcPage(u)],
    "/monitoring": ["pages.view", (u) => monitoringPage(u)],
    "/sources": ["pages.view", (u) => V.sourcesPage(u, sourcesList(), can(u, "connectors.log") ? recentLog.all() : [])],
    "/check": ["calc.use", async (u, url) => V.checkPage(u, await checkModel(u, url))],
    "/about": ["pages.view", (u) => V.aboutPage(u)],
    "/admin/users": ["users.view", (u) => V.usersPage(u, auth.listUsers())],
  };

  // Раннее предупреждение (/api/ews/*): расчёт на сервере — features.js + model.json, без Python.
  // dataset — «demo» (условный портфель) или id загруженной выгрузки (живёт в памяти 30 мин, виден только загрузившему).
  async function ewsApi(req, res, user, url) {
    const p = url.pathname, q = url.searchParams, ds = q.get("dataset") || "demo";
    try {
      if (p === "/api/ews/model" && req.method === "GET") return H.sendJson(res, 200, { ...ews.modelInfo(user), can_manage:user.permits("map"), can_upload: can(user, "ews.upload") });
      if (p === "/api/ews/risk-map" && req.method === "GET") return H.sendJson(res, 200, { active: riskMaps.active(), versions: riskMaps.list() });
      if (p === "/api/ews/risk-map" && req.method === "POST") {
        if (!H.sameOrigin(req)) return H.sendJson(res, 403, { error: { code: "csrf", message: "Запрос отклонён." } });
        let body; try { body = JSON.parse((await H.readBody(req, 64 * 1024)).toString("utf8") || "{}"); } catch { return H.sendJson(res, 400, { error: { code: "bad_request", message: "Нужен JSON." } }); }
        return H.sendJson(res, 200, { active: riskMaps.save(body, user), versions: riskMaps.list() });
      }
      const rm = p.match(/^\/api\/ews\/risk-map\/(\d+)\/restore$/);
      if (rm && req.method === "POST") {
        if (!H.sameOrigin(req)) return H.sendJson(res, 403, { error: { code: "csrf", message: "Запрос отклонён." } });
        return H.sendJson(res, 200, { active: riskMaps.restore(rm[1], user), versions: riskMaps.list() });
      }
      const mode = q.get("mode") === "expert" ? "expert" : "ai";
      if (p === "/api/ews/portfolio" && req.method === "GET") return H.sendJson(res, 200, ews.portfolio(ds, q.get("date"), user, mode));
      const cm = p.match(/^\/api\/ews\/clients\/([^/]+)$/);
      if (cm && req.method === "GET") return H.sendJson(res, 200, ews.client(ds, decodeURIComponent(cm[1]), { months: q.get("months"), date: q.get("date"), mode }, user));
      if (p === "/api/ews/template" && req.method === "GET") {
        if (q.get("format") === "json") return H.sendJson(res, 200, { sheets: ews.SHEETS, events: ews.modelInfo().events });
        const ex = q.get("example") === "1";
        const name = ex ? "ТАЛК_пример_выгрузки_условные_данные.xlsx" : "ТАЛК_шаблон_выгрузки.xlsx";
        return H.send(res, 200, ews.template({ example: ex }), "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
          { "content-disposition": `attachment; filename="${ex ? "talk_example.xlsx" : "talk_template.xlsx"}"; filename*=UTF-8''${encodeURIComponent(name)}` });
      }
      if (p === "/api/ews/upload" && req.method === "POST") {
        if (!can(user, "ews.upload")) return H.sendJson(res, 403, { error: { code: "forbidden", message: "Загружать выгрузку могут администратор, команда проекта и ТАЛК." } });
        // тело — сам файл xlsx; на диск не пишется и в журнал не попадает (в журнале запросов только факт вызова)
        const buf = await H.readBody(req, 20 * 1024 * 1024);
        if (!buf.length) return H.sendJson(res, 400, { error: { code: "bad_request", message: "Пустой файл." } });
        const date = q.get("date") || undefined;
        return H.sendJson(res, 200, ews.upload(buf, user, { name: q.get("name") || "", date }));
      }
      return H.sendJson(res, 404, { error: { code: "not_found", message: "Нет такого метода." } });
    } catch (e) {
      if (!e.status) throw e;
      return H.sendJson(res, e.status, { error: { code: e.code || "error", message: e.message } });
    }
  }

  async function handle(req, res) {
    const url = new URL(req.url, "http://localhost");
    const p = url.pathname;
    // «/deals/15/» и подобные — тот же адрес без косой черты на конце, а не 404
    if (p.length > 1 && p.endsWith("/") && req.method === "GET") return H.redirect(res, p.replace(/\/+$/, "") + url.search);
    const token = H.parseCookies(req).sid;
    const user = org.context(auth.userByToken(token),token);
    if(user){
      const visible=user.visible;
      user.visible=d=>visible(d)||work.requested(user,d);
      user.trackerRules=ruleStore.read();
      user.ranking=rating.read();
      user.exercises=demoMode&&user.permits("manage");
      user.datasetOwner=user.viewRole ? [user.actorId,user.id,user.viewRole].join("/") : user.id;
      let inboxCache;
      Object.defineProperty(user,"inbox",{get:()=>inboxCache??=inbox(user)});
      Object.defineProperty(user,"tasksDue",{get:()=>user.inbox.filter(t=>t.assignee_id===user.id&&t.due&&t.due<=taskToday()).length});
    }


    if (p === "/healthz") return H.sendJson(res, 200, { ok: true, rss_mb: Math.round(process.memoryUsage().rss / 1048576) });

    if (STATIC[p] && req.method === "GET") {
      const [file, type, cache] = STATIC[p];
      return H.send(res, 200, fs.readFileSync(file), type, { "cache-control": cache });
    }

    if (req.method === "POST" && !H.sameOrigin(req)) return H.send(res, 403, V.errorPage(user, 403, "Запрос отклонён: другой источник."));

    if (p === "/login") {
      if (req.method === "GET") return user ? H.redirect(res, "/") : H.send(res, 200, V.loginPage({ next: safeNext(url.searchParams.get("next")) }));
      if (req.method === "POST") {
        const f = await H.readForm(req);
        const r = auth.login(f.email, f.password, { ip: H.clientIp(req), ua: req.headers["user-agent"] });
        if(r.ok&&!org.context(auth.userByToken(r.token),r.token)){
          auth.logout(r.token);
          return H.send(res,403,V.loginPage({error:"Доступ к тестовой роли закрыт. Обратитесь к организатору."}));
        }
        if (r.ok) return H.redirect(res, safeNext(f.next), { "set-cookie": sessionCookie(req, r.token, SESSION_TTL_MS / 1000) });
        if (r.reason === "locked") {
          const min = Math.ceil(r.retryAfter / 60);
          return H.send(res, 429, V.loginPage({ error: `Слишком много неудачных попыток. Вход заблокирован на ${min} мин.`, email: f.email, next: safeNext(f.next) }), undefined, { "retry-after": String(r.retryAfter) });
        }
        return H.send(res, 401, V.loginPage({ error: "Неверный email или пароль. Пароль — латинские буквы и цифры: проверьте раскладку клавиатуры.", email: f.email, next: safeNext(f.next) }));
      }
    }
    const forbidden=()=>p.startsWith("/api/") ? H.sendJson(res,403,{error:{code:"forbidden",message:"Недостаточно прав."}}) : H.send(res,403,V.errorPage(user,403,"Недостаточно прав."));
    if(p==="/tasks/examples"){
      if(!user?.exercises||!exercises)return forbidden();
      if(req.method==="GET")return H.send(res,200,exercises.page(user));
      if(req.method!=="POST")return forbidden();
      const f=await H.readForm(req);
      try{
        const changed=exercises.prepare(user.actorId||user.id,f.version);
        return done(res,p,changed?"Примеры подготовлены.":"Открытые примеры уже есть. Новые записи не нужны.");
      }catch(e){
        if(!e.status)throw e;
        res.setHeader("X-Work-Error",encodeURIComponent(e.message));
        return H.send(res,e.status,V.errorPage(user,e.status,e.message));
      }
    }
    if(p==="/tasks/control"){
      if(!user)return H.redirect(res,"/login?next=/tasks/control");
      if(req.method!=="GET"||!can(user,"pages.view")||!control.lead(user))return forbidden();
      return H.send(res,200,control.control(user,url,results(user)));
    }
    if(p==="/clients/rating"){
      if(!user)return H.redirect(res,"/login?next=/clients/rating");
      if(!user.permits("manage"))return forbidden();
      if(req.method==="GET")return H.send(res,200,rating.page(user));
      if(req.method!=="POST")return forbidden();
      const f=await H.readForm(req);
      try{
        const changed=rating.save(user,f);
        return done(res,p,changed?"Методика обновлена.":"Настройки не изменились.");
      }catch(e){
        if(!e.status)throw e;
        res.setHeader("X-Work-Error",encodeURIComponent(e.message));
        return H.send(res,e.status,e.message,"text/plain; charset=utf-8");
      }
    }
    if(p==="/tasks/rules"){
      if(!user)return H.redirect(res,"/login?next=/tasks/rules");
      if(!user.permits("manage"))return forbidden();
      if(req.method==="GET")return H.send(res,200,ruleStore.page(user));
      if(req.method!=="POST")return forbidden();
      const f=await H.readForm(req);
      try{
        const changed=ruleStore.save(user,f);
        return done(res,p,changed?"Правила трекера обновлены.":"Правила не изменились.");
      }catch(e){
        if(!e.status)throw e;
        if(e.status===409)return H.send(res,409,ruleStore.page(user,e.message));
        res.setHeader("X-Work-Error",encodeURIComponent(e.message));
        return H.send(res,e.status,V.errorPage(user,e.status,e.message));
      }
    }
    if(p==="/campaigns"){
      if(!user)return H.redirect(res,"/login?next=/campaigns");
      if(!can(user,"pages.view")||!campaign.allowed(user))return forbidden();
      if(req.method==="GET")return H.send(res,200,campaigns.page(user,url));
      if(req.method!=="POST")return forbidden();
      const f=await H.readForm(req);
      try{
        const batch=campaigns.launch(user,url,f);
        return done(res,"/campaigns?batch="+batch+"#g-"+batch,"Задачи поставлены.");
      }catch(e){
        if(!e.status)throw e;
        return H.send(res,e.status,campaigns.page(user,url,f,e.message));
      }
    }
    const pausePath=p.match(/^\/deals\/(\d+)\/pause$/);
    if((pausePath||p==="/tasks/signal")&&req.method==="POST"){
      if(!user)return forbidden();
      const f=await H.readForm(req);
      try{
        if(pausePath){
          tracker.postpone(user,deals.get(+pausePath[1]),f);
          return done(res,"/deals/"+pausePath[1]+"#tasks","Заявка отложена. Задача создана.");
        }
        tracker.closeSignal(user,f);
        return done(res,safeNext(f.back||"/tasks"),"Проверка сохранена в истории клиента.");
      }catch(e){
        if(!e.status)throw e;
        res.setHeader("X-Work-Error",encodeURIComponent(e.message));
        return H.send(res,e.status,V.errorPage(user,e.status,e.message));
      }
    }
    if(p==="/handover"){
      if(!user)return H.redirect(res,"/login");
      if(!handover.allowed(user))return forbidden();
      if(req.method==="POST"){
        const f=await H.readForm(req);
        try{return done(res,p,handover.apply(org.context(auth.userByToken(token),token),f));}
        catch(e){if(!e.status)throw e;return H.send(res,e.status,V.errorPage(user,e.status,e.message));}
      }
      const key=url.searchParams.get("key")||"";
      return H.send(res,200,require("./handover").page(user,key,handover.model(user,key)));
    }
    if(p==="/roles"){
      if(!user)return H.redirect(res,"/login");
      if(req.method==="POST"){
        const f=await H.readForm(req);
        if(f.op==="view" ? !user.demo : !user.permits("manage"))return forbidden();
        try{
          if(f.op==="view"){
            org.switchView(user,token,f.assignment);
            return H.redirect(res,"/");
          }
          const count=org.change(user,f);
          const to=f.subject ? "/roles?subject="+encodeURIComponent(f.subject) : "/roles?tab=org";
          return done(res,to,({permissions:count ? "Права сохранены" : "Нет изменений",unit:"Подразделение добавлено",assign:"Назначение сохранено",end:"Назначение завершено"})[f.op] || "Права сохранены");
        }catch(e){
          if(!e.status && !String(e.code).includes("SQLITE"))throw e;
          const error=e.status?e.message:"Проверьте данные подразделения или назначения.";
          if(["assign","unit","end","permissions"].includes(f.op)){
            const retry=new URL("/roles",url);
            if(f.subject)retry.searchParams.set("subject",f.subject);
            else retry.searchParams.set("tab","org");
            return H.send(res,400,require("./views-roles").rolesPage(user,org,retry,visibleDeals(user).filter(d=>user.unassigned(d)&&user.permits("transfer",d)),{error,form:f}));
          }
          return H.send(res,400,V.errorPage(user,400,error));
        }
      }
      if(!user.demo && !user.permits("manage") && !(user.limited && user.permits("transfer")))return forbidden();
      return H.send(res,200,require("./views-roles").rolesPage(user,org,url,visibleDeals(user).filter(d=>user.unassigned(d)&&user.permits("transfer",d))));
    }
    if(user){
      if(user.viewRole && req.method==="POST")res.once("finish",()=>{
        if(res.statusCode<400)org.audit(user,"POST",p);
      });
      if(p==="/monitoring" || p.startsWith("/api/ews/")){
        if(!user.permits("portfolio"))return forbidden();
        if(p.startsWith("/api/ews/risk-map") && req.method==="POST" && !user.permits("map"))return forbidden();
        if(user.codes && p==="/api/ews/template" && url.searchParams.get("example")==="1")return forbidden();
      }
      const api=p.match(/^\/api\/deals\/(\d+)\/(stage|class|files)$/);
      if(api && user.limited){
        const d=deals.get(+api[1]);
        if(!user.visible(d) || (req.method==="POST" && !(user.permits("edit",d)||api[2]==="class" && (user.permits("review",d)||work.requested(user,d)))))return forbidden();
      }
    }
    const snapshot=p.match(/^\/(api\/)?contracts\/(\d+)\/payments$/);
    if(snapshot && user){
      const api=!!snapshot[1],row=contracts.find(+snapshot[2]);
      if(!row || !contracts.visible(user,row) || !can(user,"pages.view"))
        return api?H.sendJson(res,404,{error:"Договор не найден."}):forbidden();
      if(req.method==="GET" && api)return H.sendJson(res,200,ledger.read(row));
      if(req.method!=="POST" || !canLoad(user,row))return forbidden();
      let values;
      try{
        let input;
        if(api){
          try{input=JSON.parse((await H.readBody(req)).toString("utf8"));}
          catch{return H.sendJson(res,400,{error:"Проверьте JSON."});}
        }else{
          values=await H.readForm(req);
          input={version:Number(values.version),full:values.full==="yes",schedule:lines(values.schedule,"due"),payments:lines(values.payments,"date")};
        }
        const saved=ledger.save(row,user,input);
        if(api)return H.sendJson(res,200,saved);
        return done(res,"/contracts/"+row.id+"?version="+saved.version+"#payments",saved.repeat?"Данные уже учтены.":"График и поступления сохранены.");
      }catch(e){
        if(!e.status)throw e;
        if(api)return H.sendJson(res,e.status,{error:e.message});
        const deal=row.deal_id && deals.get(row.deal_id);
        return H.send(res,e.status,contractView.page(user,clients.get(row.client_id),{
          row,items:contracts.items(row.id),deal:user.visible(deal)?deal:null,
          ledger:ledger.read(row),write:true,values,error:e.message
        }));
      }
    }
    // API: без входа — 401 в JSON, а не перенаправление
    if (p.startsWith("/api/")) {
      if (!user) return H.sendJson(res, 401, { error: { code: "unauthorized", message: "Требуется вход." } });
      if (p === "/api/extract/status" && req.method === "GET") return H.sendJson(res, 200, can(user, "calc.extract") ? gateway.status(user) : { enabled: false, reason: "нет прав" });
      if (p === "/api/extract" && req.method === "POST") {
        if (!can(user, "calc.extract")) return H.sendJson(res, 403, { error: { code: "forbidden", message: "Недостаточно прав." } });
        return gateway.handle(req, res, user);
      }
      const dm = p.match(/^\/api\/deals\/(\d+)\/stage$/);
      if (dm && req.method === "POST") {
        if (!can(user, "deals.edit")) return H.sendJson(res, 403, { error: { code: "forbidden", message: "Недостаточно прав." } });
        let body = {};
        try { body = JSON.parse((await H.readBody(req, 4096)).toString("utf8") || "{}"); } catch { return H.sendJson(res, 400, { error: { code: "bad_request", message: "Нужен JSON." } }); }
        if (salesInfo.get(+dm[1]))return H.sendJson(res,409,{error:{message:"Договор уже подписан."}});
        if (!deals.STAGE_IDS.includes(body.stage)) return H.sendJson(res, 400, { error: { code: "bad_request", message: "Неизвестная стадия." } });
        if (deals.get(+dm[1])?.archived_at) return H.sendJson(res, 409, { error: { code: "archived", message: "Сделка в архиве — сначала верните её из архива." } });
        if (deals.get(+dm[1])?.outcome) return H.sendJson(res, 409, { error: { code: "refused", message: "Сделка закрыта отказом — сначала верните её в работу." } });
        const guard=approval.transitions(user,deals.get(+dm[1]),body.stage);
        if(guard)return H.sendJson(res,409,{error:{message:guard}});
        if(tracker.pause(+dm[1]))return H.sendJson(res,409,{error:{message:"Сначала верните заявку в работу."}});
        if(work.outstanding(+dm[1]))return H.sendJson(res,409,{error:{message:"Закончите рассмотрение или отзовите запрос в сделке."}});
        const d = deals.move(+dm[1], body.stage, user.id);
        return d ? H.sendJson(res, 200, { deal: d }) : H.sendJson(res, 404, { error: { code: "not_found", message: "Нет такой сделки." } });
      }
      // PDF сделки для калькулятора (/calc#deal=…): список файлов и реквизиты клиента
      // результат калькулятора — в сделку: {classes: [{date, cls}], title, sub, stop}
      const dc = p.match(/^\/api\/deals\/(\d+)\/class$/);
      if (dc && req.method === "POST") {
        if (!can(user, "deals.edit") && !user.permits("review")) return H.sendJson(res, 403, { error: { code: "forbidden", message: "Недостаточно прав." } });
        const d = deals.get(+dc[1]);
        if (!d) return H.sendJson(res, 404, { error: { code: "not_found", message: "Нет такой сделки." } });
        let b = null;
        try { b = JSON.parse((await H.readBody(req, 8192)).toString("utf8")); } catch {}
        const freshDeal=deals.get(d.id);
        if(!freshDeal||!(user.permits("edit",freshDeal)||user.permits("review",freshDeal)||work.requested(user,freshDeal)))return forbidden();
        const cl = Array.isArray(b?.classes) ? b.classes.filter((c) => /^\d{4}-\d{2}-\d{2}$/.test(c?.date) && [1, 2, 3].includes(c?.cls)) : [];
        if (!cl.length || cl.length > 5 || typeof b.title !== "string") return H.sendJson(res, 400, { error: { code: "bad_request", message: "Нужны классы по датам и заключение." } });
        const last = [...cl].sort((x, y) => y.date.localeCompare(x.date))[0];
        const dt = (s) => s.split("-").reverse().join(".");
        const title = b.title.slice(0, 100), sub = String(b.sub || "").slice(0, 300);
        const stop = b.stop ? "Класс 3 на всех четырёх датах — п. 14.1.6" : null;
        deals.setClass(d.id, { cls: last.cls, note: `${title} (калькулятор, ${dt(last.date)})`, stop }, user.id,
          `Расчёт класса: ${cl.map((c) => `${dt(c.date)} — ${c.cls}`).join(", ")}. Заключение: ${title}${sub ? `. ${sub}` : ""}`);
        return H.sendJson(res, 200, { ok: true, cls: last.cls, url: `/deals/${d.id}` }, { "set-cookie": `flash=${encodeURIComponent(`Класс ${last.cls} из калькулятора сохранён в сделке`)}; Path=/; Max-Age=60; SameSite=Lax` });
      }
      const df = p.match(/^\/api\/deals\/(\d+)\/files$/);
      if (df && req.method === "GET") {
        if (!can(user, "calc.use")) return H.sendJson(res, 403, { error: { code: "forbidden", message: "Недостаточно прав." } });
        const d = deals.get(+df[1]);
        if (!d) return H.sendJson(res, 404, { error: { code: "not_found", message: "Нет такой сделки." } });
        return H.sendJson(res, 200, { deal: { id: d.id, title: d.title, inn: d.inn }, files: files.byDeal(d.id).map((f) => ({ id: f.id, name: f.name, mime: f.mime, size: f.size, url: `/files/${f.id}` })) });
      }
      if (p.startsWith("/api/ews/")) return ewsApi(req, res, user, url);
      if (p === "/api/connectors" && req.method === "GET") return H.sendJson(res, 200, { connectors: connectors.describe() });
      const m = p.match(/^\/api\/connectors\/([a-z0-9_-]+)\/([a-z0-9_-]+)$/);
      if (m && req.method === "GET" && connectors.has(m[1])) {
        try {
          return H.sendJson(res, 200, await connectors.call(m[1], m[2], Object.fromEntries(url.searchParams), { userId: user.id }));
        } catch (e) {
          if (!e.code) throw e;
          return H.sendJson(res, e.status || 500, { error: { code: e.code, message: e.message } });
        }
      }
      return H.sendJson(res, 404, { error: { code: "not_found", message: "Нет такого метода." } });
    }

    // Сделки: создание (форма с дашборда), смена стадии (форма карточки), карточка
    const fromClient=p.match(/^\/clients\/(\d+)\/deals$/);
    if ((p === "/deals" || fromClient) && req.method === "POST") {
      if (!user) return H.redirect(res, "/login");
      if (!can(user, "deals.edit")) return H.send(res, 403, V.errorPage(user, 403, "Создавать сделки могут администратор, команда проекта и ТАЛК."));
      let f = await H.readForm(req);
      const selected=fromClient && clients.get(+fromClient[1]);
      if(fromClient){
        if(!canLaunch(user,selected))return forbidden();
        f={news:f.news,once:f.once,asset:f.asset,amount:f.amount,dup_ok:f.dup_ok,inn:selected.inn,client_name:selected.name};
      }
      try {
        const scope=selected?"-client-"+selected.id:"";
        const r = await once(f.once ? user.id+scope+'-'+f.once : '', () => launchDeal(user, f, selected));
        const id = r.id ?? r;
        return done(res, `/deals/${id}`, r.repeated ? "Эта сделка уже создана — повторная отправка формы не создала дубль." : `Сделка создана: «${deals.get(id).title}»`);
      } catch (e) {
        if (!e.status) throw e;
        if(selected){
          if(e.status===403)return forbidden();
          return H.send(res,e.status,VC.clientPage(user,{client:selected,...contractModel(user,selected),
            deals:clientDeals(user,selected),canEdit:accessibleClient(user,selected,true),party:selected.inn?(await checkClient(user,selected.inn)).party:null,
            launch:{values:f,errors:e.errors,error:e.message,dups:e.dups}}));
        }
        // ошибка ввода — у полей формы на дашборде, введённые значения сохраняются
        return H.send(res, e.status, W.dashboardPage(user, { ...(await homeModel(user)), form: { values: f, errors: e.errors, error: e.errors ? null : e.message, dups: e.dups, byInn: e.byInn } }));
      }
    }
    const dp = p.match(/^\/deals\/(\d+)(\/phase|\/stage|\/edit|\/recheck|\/refuse|\/reopen|\/comment|\/tasks|\/owner|\/archive|\/unarchive|\/files)?$/);
    if (dp) {
      if (!user) return H.redirect(res, "/login?next=" + encodeURIComponent(p));
      const deal = deals.get(+dp[1]);
      if (!user.visible(deal)) return H.send(res, 404, V.errorPage(user, 404, "Сделка не найдена."));
      if(req.method==="POST" && !user.permits(dp[2]==="/owner"?"transfer":dp[2]==="/tasks"?"tasks":"edit",deal))return forbidden();
      if(req.method==="POST"&&tracker.pause(deal.id)&&["/archive","/refuse"].includes(dp[2]))
        return H.send(res,409,V.errorPage(user,409,"Сначала верните заявку в работу."));
      if(req.method==="POST" && ["/stage","/refuse"].includes(dp[2]) && salesInfo.get(deal.id))
        return H.send(res,409,V.errorPage(user,409,"Договор уже подписан."));
      // адрес действия, открытый заново (обновление страницы после ошибки, закладка) — карточка сделки
      if (dp[2] && req.method === "GET") return H.redirect(res, `/deals/${deal.id}`);
      if(dp[2]==="/phase"){
        const f=await H.readForm(req),current=deals.get(deal.id);
        if(!current||tracker.pause(deal.id)||salesInfo.get(deal.id)||!boards.change(db,deals,current,user,f))
          return H.send(res,409,V.errorPage(user,409,"Этап изменился или недоступен. Обновите сделку."));
        return done(res,"/deals?board=sales","Этап продаж сохранён.");
      }
      if ((dp[2] === "/edit" || dp[2] === "/recheck") && req.method === "POST") {
        if (!can(user, "deals.edit")) return H.send(res, 403, V.errorPage(user, 403, "Недостаточно прав."));
        const f = dp[2] === "/edit" ? await H.readForm(req) : {};
        if (dp[2] === "/recheck") {
          await recheckDeal(user, deal, "Повторная проверка клиента");
          return done(res, `/deals/${deal.id}`, `Клиент проверен заново: ${deals.get(deal.id).note || deals.get(deal.id).title}`);
        }
        try {
          const v = dealFields(f);
          if(approval.managed(user))v.approval_status=deal.approval_status;
          if(user.limited && !deal.client_id && !v.inn && v.client.name){
            const existing=clients.list(v.client.name).find(c=>!c.inn && norm(c.name)===norm(v.client.name));
            if(existing && !accessibleClient(user,existing,true))return forbidden();
          }
          if(user.limited && v.inn && v.inn!==deal.inn && clients.byInn(v.inn) && !accessibleClient(user,clients.byInn(v.inn),true))return forbidden();
          // правка поверх чужой: поле изменил кто-то другой после открытия формы, а в форме другое значение —
          // не перезаписываем молча, а показываем оба значения. В форме уже текущие значения сделки (orig):
          // повторное «Сохранить» запишет значения пользователя осознанно.
          let orig = null; try { orig = JSON.parse(f.orig || "null"); } catch {}
          const clash = orig ? Object.keys(FIELD_LABEL).filter((k) => (deal[k] ?? null) !== (orig[k] ?? null) && (v[k] ?? null) !== (deal[k] ?? null)) : [];
          if (clash.length) {
            const by = deals.events(deal.id)[0];
            return H.send(res, 409, W.dealPage(user, { ...(await dealModel(user, deal)), form: { values: f, conflict: { fields: clash.map((k) => ({ label: FIELD_LABEL[k], key: k, theirs: deal[k], mine: v[k] })), by: by?.user_name || by?.user_email || "другой пользователь", at: by?.at } } }));
          }
          if (v.inn !== deal.inn && v.inn && contracts.byDeal(deal.id))
            return H.send(res,409,V.errorPage(user,409,"Сделка связана с подписанным договором. Изменить клиента нельзя."));
          const changed = deals.edit(deal.id, v, user.id);
          // новый ИНН — другой клиент (найденный или новый); заявке без клиента — клиент по введённому наименованию
          if (changed.includes("inn") && v.inn) deals.setClient(deal.id, clients.ensure({ inn: v.inn, name: `ИНН ${v.inn}`, source: "placeholder" }), user.id);
          if (!deal.client_id && !v.inn && v.client.name) { deals.setClient(deal.id, clients.ensure({ name: v.client.name, contact_name: v.client.contact_name, phone: v.client.phone }), user.id); changed.push("client"); }
          if (changed.includes("inn")) await recheckDeal(user, deals.get(deal.id), "Проверка клиента по новому ИНН");
          return done(res, `/deals/${deal.id}`, changed.length ? `Сохранено: ${changed.map((k) => FIELD_LABEL[k]).join(", ")}` : "Изменений нет — данные сделки те же.");
        } catch (e) {
          if (!e.status) throw e;
          return H.send(res, 400, W.dealPage(user, { ...(await dealModel(user, deal)), form: { values: f, errors: e.errors } }));
        }
      }
      if (dp[2] === "/comment" && req.method === "POST") {
        if (!can(user, "deals.edit")) return H.send(res, 403, V.errorPage(user, 403, "Недостаточно прав."));
        const f = await H.readForm(req);
        const text = String(f.text || "").trim().slice(0, 2000);
        if (!text) return H.send(res, 400, W.dealPage(user, { ...(await dealModel(user, deal)), feed: { error: "Напишите комментарий.", values: f } }));
        // «Следующий контакт» в той же форме — задача автору (результат звонка и следующий шаг одним действием)
        let next = null;
        if(f.next_due && !user.permits("tasks",deal))return forbidden();
        if (f.next_due) { try { next = tasks.fields({ task_text: "Следующий контакт с клиентом", due: f.next_due }, []); } catch (e) { return H.send(res, 400, W.dealPage(user, { ...(await dealModel(user, deal)), feed: { error: e.errors.due, values: f } })); } }
        deals.comment(deal.id, user.id, text);
        if (next) tasks.add(deal.id, { ...next, assignee_id: user.id }, user.id);
        return done(res, `/deals/${deal.id}#feed`, next ? `Комментарий добавлен, задача «Следующий контакт» — на ${next.due.split("-").reverse().join(".")}.` : "Комментарий добавлен.");
      }
      // загрузка документа: тело — сам файл, имя — в заголовке X-File-Name (encodeURIComponent); ответ JSON
      if (dp[2] === "/files" && req.method === "POST") {
        if (!can(user, "deals.edit")) return H.sendJson(res, 403, { error: { code: "forbidden", message: "Недостаточно прав." } });
        if (deal.archived_at) return H.sendJson(res, 409, { error: { code: "archived", message: "Сделка в архиве." } });
        let name = "";
        try { name = decodeURIComponent(req.headers["x-file-name"] || ""); } catch {}
        const pre = files.check(name, Number(req.headers["content-length"]) || 1);
        if (pre.error) return H.sendJson(res, 400, { error: { code: "bad_file", message: pre.error } });
        const body = await H.readBody(req, files.MAX_BYTES).catch((e) => { if (e.status === 413) return null; throw e; });
        if (!body) return H.sendJson(res, 413, { error: { code: "too_large", message: `Файл больше ${sizeText(files.MAX_BYTES)}.` } });
        const ok = files.check(name, body.length);
        if (ok.error) return H.sendJson(res, 400, { error: { code: "bad_file", message: ok.error } });
        const f = files.add(deal.id, { name: ok.name, mime: ok.mime, body }, user.id);
        return H.sendJson(res, 201, { file: { id: f.id, name: f.name, size: f.size } }, { "set-cookie": `flash=${encodeURIComponent(`Файл добавлен: ${f.name}`)}; Path=/; Max-Age=60; SameSite=Lax` });
      }
      if ((dp[2] === "/archive" || dp[2] === "/unarchive") && req.method === "POST") {
        if (!can(user, "deals.edit")) return H.send(res, 403, V.errorPage(user, 403, "Недостаточно прав."));
        const on = dp[2] === "/archive";
        if (!!deal.archived_at !== on) deals.archive(deal.id, user.id, on);
        return done(res, on ? "/deals" : `/deals/${deal.id}`, on ? `Сделка «${deal.title}» перенесена в архив. Вернуть: «Сделки» → «Список» → «Архив».` : "Сделка возвращена из архива.");
      }
      if (dp[2] === "/owner" && req.method === "POST") {

        const f = await H.readForm(req);


        let changed;
        try {changed=org.transfer(user,deal,f,deals,tasks);} catch(e){if(!e.status)throw e;return H.send(res,400,V.errorPage(user,400,e.message));}
        const updated=deals.get(deal.id);
        return done(res, `/deals/${deal.id}`, changed ? `Ответственный за сделку — ${updated.owner_name || updated.owner_email}.` : "Ответственный не изменился.");
      }
      if (dp[2] === "/tasks" && req.method === "POST") {

        const f = await H.readForm(req);
        try {
          const v = tasks.fields(f, taskEditors(user,deal));
          const assignee = v.assignee_id ?? user.id;
          if (assignee !== user.id && db.prepare("SELECT id FROM staff WHERE id=?").get(assignee)) {
            const account=db.prepare("SELECT id,role FROM users WHERE id=?").get(assignee);
            const recipient=org.context(account);
            if(!recipient.permits("tasks",deal))throw Object.assign(new Error(),{status:400,errors:{assignee_id:"Выберите доступного исполнителя."}});
          }
          const t = tasks.add(deal.id, { ...v, assignee_id: v.assignee_id ?? user.id }, user.id); // исполнитель по умолчанию — автор
          return done(res, `/deals/${deal.id}#tasks`, `Задача поставлена: «${t.text}» до ${t.due.split("-").reverse().join(".")}`);
        } catch (e) {
          if (!e.status) throw e;
          return H.send(res, 400, W.dealPage(user, { ...(await dealModel(user, deal)), taskForm: { values: f, errors: e.errors } }));
        }
      }
      if ((dp[2] === "/refuse" || dp[2] === "/reopen") && req.method === "POST") {
        if (!can(user, "deals.edit")) return H.send(res, 403, V.errorPage(user, 403, "Недостаточно прав."));
        const f = await H.readForm(req);
        if (dp[2] === "/reopen") deals.reopen(deal.id, user.id);
        else {
          const why = String(f.comment || "").trim().slice(0, 300);
          const error = !W.REFUSAL_REASONS.includes(f.reason) ? "Выберите причину отказа." : f.reason === "Другое" && !why ? "Для причины «Другое» опишите её в комментарии." : null;
          if (error) return H.send(res, 400, W.dealPage(user, { ...(await dealModel(user, deal)), refuse: { values: f, error } }));
          if (!deal.outcome) deals.refuse(deal.id, f.reason === "Другое" ? why : why ? `${f.reason} — ${why}` : f.reason, user.id);
        }
        return done(res, `/deals/${deal.id}`, dp[2] === "/reopen" ? "Сделка возвращена в работу." : "Отказ оформлен: сделка убрана из воронки и счётчиков.");
      }
      if (dp[2] === "/stage" && req.method === "POST") {
        if (!can(user, "deals.edit")) return H.send(res, 403, V.errorPage(user, 403, "Недостаточно прав."));
        const f = await H.readForm(req);
        const stage = f.stage === "__any" ? f.stage_any : f.stage;
        if (!deals.STAGE_IDS.includes(stage)) return H.send(res, 400, V.errorPage(user, 400, "Неизвестная стадия."));
        if (deal.archived_at) return H.send(res, 409, V.errorPage(user, 409, "Сделка в архиве — сначала верните её из архива."));
        if (deal.outcome) return H.send(res, 409, V.errorPage(user, 409, "Сделка закрыта отказом — сначала верните её в работу."));
        const guard=approval.transitions(user,deal,stage);
        if(guard)return H.send(res,409,V.errorPage(user,409,guard));
        if(tracker.pause(deal.id))return H.send(res,409,V.errorPage(user,409,"Сначала верните заявку в работу."));
        if(work.outstanding(deal.id))return H.send(res,409,V.errorPage(user,409,"Закончите рассмотрение или отзовите запрос в сделке."));
        deals.move(deal.id, stage, user.id);
        return done(res, `/deals/${deal.id}`, stage === deal.stage ? "Стадия не изменилась." : `Стадия изменена: «${deals.stageTitle(deal.stage)}» → «${deals.stageTitle(stage)}»`);
      }
      if (!dp[2] && req.method === "GET") return H.send(res, 200, W.dealPage(user, await dealModel(user, deal)));
    }

    const action=p.match(/^\/(contracts|clients|deals)\/(\d+)\/(work|receipt|reschedule)$/);
    if(action && req.method==="POST"){
      if(!user || !can(user,"pages.view"))return forbidden();
      const f=await H.readForm(req), type=action[1].slice(0,-1),id=Number(action[2]);
      const currentUser=org.context(auth.userByToken(token),token);
      if(!currentUser||currentUser.id!==user.id||!can(currentUser,"pages.view"))return forbidden();
      const row=type==="contract"?contracts.find(id):type==="deal"?deals.get(id):clients.get(id);
      if(!row || !(type==="contract"?contracts.visible(user,row):type==="deal"?user.visible(row):accessibleClient(user,row)))return forbidden();
      const path="/"+action[1]+"/"+id;
      try{
        if(action[3]==="work"&&f.kind==="correct"){
          if(type==="deal"||!(type==="contract"?contracts.visible(currentUser,row):accessibleClient(currentUser,row)))return forbidden();
          require("./corrections").save(db,currentUser,work.model(currentUser,type,row),f);
          return done(res,path+"#result-"+Number(f.event),"Уточнение сохранено.");
        }
        if(action[3]==="reschedule"){
          if(type!=="contract"||!demoMode)return forbidden();
          require("./reschedule").apply({db,ledger,work,demo:demoMode},row,user,f);
          return done(res,path+"#work","График обновлён. Поступления не изменились.");
        }
        if(action[3]==="receipt"){
          if(type!=="contract"||!user.demo||!canLoad(user,row))return forbidden();
          const l=ledger.read(row);
          if(!/^[\w-]{16,64}$/.test(f.token||"") || String(l.version)!==f.version)
            throw Object.assign(new Error("Обновите договор и сверьте поступления."),{status:409});
          const rub=x=>({...x,amount:(x.amount/100).toFixed(2)});
          const schedule=l.version?l.schedule.map(rub):[{due:row.signed,amount:(row.amount/100).toFixed(2)}];
          const payments=l.payments.map(rub);
          if(l.version)payments.push({id:f.token,date:f.date,amount:f.amount});
          ledger.save(row,user,{version:l.version,full:true,schedule,payments});
          return done(res,path+"#payments",l.version?"Оплата учтена.":"Создан условный график.");
        }
        if(type==="deal"&&tracker.pause(id))throw Object.assign(Error("Сначала верните заявку в работу."),{status:409});
        let basis;
        if(type==="deal"&&["clarify","review","route","opinion","ready","approved","denied"].includes(f.kind)){
          const client=row.inn?await checkClient(user,row.inn):null;
          const current=deals.get(id);
          if(!user.visible(current)||current.inn!==row.inn||current.owner_id!==row.owner_id||current.stage!==row.stage)
            throw Object.assign(new Error("Заявка изменилась. Обновите карточку."),{status:409});
          const classes=client?.fin?.data?.reports?.length?annualClasses(client.fin.data):[];
          basis=require("./underwriting").evidence(current,client,classes,files.byDeal(id));
          work.record(user,type,current,f,basis);
        }else work.record(user,type,row,f);
        if(f.job&&f.back)return done(res,safeNext(f.back),"Результат сохранён.");
        return done(res,type==="deal"&&!user.visible(deals.get(id))?"/tasks":type==="contract"&&!contracts.visible(user,contracts.find(id))?"/contracts":path+"#work",({assign:"Договор передан в мониторинг.",accept:"Договор принят в СПА.",return:"Договор возвращён в сопровождение.",refer:"Договор направлен в СПА.",promise:"Обещание записано."})[f.kind]||"Результат сохранён.");
      }catch(e){
        if(!e.status)throw e;
        res.setHeader("X-Work-Error",encodeURIComponent(e.message));
        return H.send(res,e.status,V.errorPage(user,e.status,e.message));
      }
    }
    const detail=p.match(/^\/contracts\/(\d+)$/);
    const registration=p.match(/^\/clients\/(\d+)\/contracts$/);
    if(detail || registration) {
      if(!user)return H.redirect(res,"/login?next="+encodeURIComponent(p));
      if(!can(user,"pages.view"))return forbidden();
      if(detail){
        const row=contracts.find(+detail[1]);
        if(!contracts.visible(user,row) || req.method!=="GET")return forbidden();
        const deal=row.deal_id && deals.get(row.deal_id);
        const state=work.model(user,"contract",row),snapshot=ledger.read(row);
        state.proposal=require("./reschedule").preview(demoMode,row,state,snapshot);
        state.ownerId=row.owner_id;
        return H.send(res,200,contractView.page(user,clients.get(row.client_id),{
          row,items:contracts.items(row.id),deal:user.visible(deal)?deal:null,
          work:state,demo:user.demo,ledger:snapshot,back:url.searchParams.get("back"),write:canLoad(user,row)
        }));
      }
      const values=req.method==="POST"?await H.readForm(req):null;
      const c=clients.get(+registration[1]);
      if(!c || !contractModel(user,c).register)return forbidden();
      const options=deals.byClient(c.id).filter(d=>user.permits("edit",d) && d.stage==="contract" &&
        !d.archived_at && !d.outcome && !contracts.byDeal(d.id) && !contracts.preparing(d.id));
      if(!values){
        const d=options.find(x=>x.id===Number(url.searchParams.get("deal")));
        return H.send(res,200,contractView.page(user,c,{options,values:d?{deal:String(d.id),items:d.asset,amount:d.amount_mln?String(Math.round(d.amount_mln*1e8)/100):""}:{}}));
      }
      try{
        if(!values.deal)throw Object.assign(new Error("Выберите исходную сделку или входящий портфель."),{status:400});
        const result=contracts.register(user,c.id,{...values,deal:values.deal==="none"?null:values.deal});
        return done(res,"/contracts/"+result.id,result.repeat?"Договор уже зарегистрирован.":"Договор зарегистрирован.");
      }catch(e){
        if(!e.status)throw e;
        return H.send(res,e.status,contractView.page(user,c,{options,values,error:e.message}));
      }
    }

    const newsPath=p.match(/^\/clients\/(\d+)\/investments$/);
    if(newsPath&&req.method==="POST"){
      const f=await H.readForm(req),c=clients.get(+newsPath[1]);
      if(!user||!canLaunch(user,c))return forbidden();
      try{
        const result=investments.save(user,c,f);
        return done(res,"/clients/"+c.id+"#news-"+result.id,result.duplicate?"Публикация уже есть. Новая задача не создавалась.":f.due?"Событие и задача сохранены":"Событие сохранено");
      }catch(e){
        if(!e.status)throw e;
        return H.send(res,e.status,VC.clientPage(user,{client:c,...contractModel(user,c),deals:clientDeals(user,c),
          canEdit:accessibleClient(user,c,true),investmentError:e.message,investmentForm:f,review:profiles.latest(c),
          party:c.inn?(await checkClient(user,c.inn)).party:null}));
      }
    }
    const ownerPath=p.match(/^\/clients\/(\d+)\/manager$/);
    if(ownerPath&&req.method==="POST"){
      if(!user||!can(user,"pages.view"))return forbidden();
      const f=await H.readForm(req),c=clients.get(+ownerPath[1]);
      if(!c||!accessibleClient(user,c))return forbidden();
      try{
        const name=ownership.save(user,c,f);
        return done(res,"/clients/"+c.id+"#manager","Клиент закреплён · "+name);
      }catch(e){
        if(!e.status)throw e;
        return H.send(res,e.status,V.errorPage(user,e.status,e.message));
      }
    }
    const committeePath=p.match(/^\/clients\/(\d+)\/committee$/);
    if(committeePath&&req.method==="POST"){
      if(!user)return forbidden();
      const f=await H.readForm(req),c=clients.get(+committeePath[1]);
      if(!c||!accessibleClient(user,c))return forbidden();
      try{
        user.ranking=rating.read();
        committee.save(user,c,currentReview(c),f,rankingSource("dadata","party",c.inn),rankingSource("fin","reports",c.inn),canLaunch(user,c));
        return done(res,"/clients/"+c.id+"#committee","Статус обращения обновлён.");
      }catch(e){
        if(!e.status)throw e;
        res.setHeader("X-Work-Error",encodeURIComponent(e.message));
        return H.send(res,e.status,e.message,"text/plain; charset=utf-8");
      }
    }
    const commercialPath=p.match(/^\/clients\/(\d+)\/commercial$/);
    if(commercialPath&&req.method==="POST"){
      if(!user)return forbidden();
      const c=clients.get(+commercialPath[1]);
      if(!c||!canLaunch(user,c)||!can(user,"deals.edit"))return forbidden();
      const f=await H.readForm(req),party=c.inn&&connectors.peek?.("dadata","party",{inn:c.inn});
      try{
        if(!canLaunch(user,clients.get(c.id)))return forbidden();
        profiles.save(clients.get(c.id),user,f,party);
        return done(res,"/clients/"+c.id+"#commercial","Коммерческий профиль обновлён.");
      }catch(e){
        if(!e.status)throw e;
        if(e.status===409)return H.send(res,409,V.errorPage(user,409,e.message));
        const latest=profiles.latest(c);
        return H.send(res,400,VC.clientPage(user,{client:c,...contractModel(user,c),party,
          review:{...latest,...Object.fromEntries(["region","activity","sector","stop","claims","assets","source"].map(k=>[k,f[k]]))},
          error:e.message,deals:clientDeals(user,c),canEdit:true}));
      }
    }
    // Клиент: карточка и правка
    const cp = p.match(/^\/clients\/(\d+)(\/edit)?$/);
    if (cp) {
      if (!user) return H.redirect(res, "/login?next=" + encodeURIComponent(p));
      if (!can(user, "pages.view")) return H.send(res, 403, V.errorPage(user, 403, "Недостаточно прав для этой страницы."));
      const client = clients.get(+cp[1]);
      if(user.limited && !accessibleClient(user,client,req.method==="POST"))return forbidden();
      if (!client) return H.send(res, 404, V.errorPage(user, 404, "Клиент не найден."));
      // сведения об организации (DaData, из кэша коннектора) — на карточке клиента всегда, не только в проверке по ИНН
      const info = async () => ({review:currentReview(client),...(client.inn?await checkClient(user,client.inn):{})});
      if (!cp[2] && req.method === "GET") return H.send(res, 200, VC.clientPage(user, { client, ...contractModel(user,client), decision:(url.searchParams.get("decision")||"").slice(0,100),news:url.searchParams.get("news"), ...await info(), deals: clientDeals(user,client), canEdit: accessibleClient(user,client,true) }));
      if (cp[2] && req.method === "GET") return H.redirect(res, `/clients/${client.id}`);
      if (cp[2] && req.method === "POST") {
        if (!can(user, "deals.edit")) return H.send(res, 403, V.errorPage(user, 403, "Недостаточно прав."));
        const f = await H.readForm(req);
        try {
          const { changed } = clients.update(client.id, f);
          const L = { name: "наименование", inn: "ИНН", contact_name: "контактное лицо", phone: "телефон", email: "email", note: "примечание" };
          if (changed.length) for (const d of deals.byClient(client.id)) deals.note(d.id, user.id, `Клиент изменён: ${changed.map((k) => L[k]).join(", ")}`);
          return done(res, `/clients/${client.id}`, changed.length ? `Сохранено: ${changed.map((k) => L[k]).join(", ")}` : "Изменений нет — данные клиента те же.");
        } catch (e) {
          if (!e.status) throw e;
          return H.send(res, 400, VC.clientPage(user, { client, ...contractModel(user,client), news:url.searchParams.get("news"), ...await info(), deals: clientDeals(user,client), canEdit: true, form: { values: f, errors: e.errors } }));
        }
      }
    }

    // Документ сделки: просмотр или скачивание; удаление из карточки (мягкое) — с подтверждением на странице
    const fp = p.match(/^\/files\/(\d+)(\/delete)?$/);
    if (fp) {
      if (!user) return H.redirect(res, "/login?next=" + encodeURIComponent(p));
      if (!can(user, "pages.view")) return H.send(res, 403, V.errorPage(user, 403, "Недостаточно прав для этой страницы."));
      const f = files.get(+fp[1]);
      if(f){
        const parent=deals.get(f.deal_id);
        if(!parent||!(req.method==="GET"?user.visible(parent):user.permits("edit",parent)))return forbidden();
      }
      if (!f || f.deleted_at) return H.send(res, 404, V.errorPage(user, 404, "Файл не найден или удалён из карточки сделки."));
      if (!fp[2] && req.method === "GET") {
        const inline = /^(application\/pdf|image\/)/.test(f.mime);
        return H.send(res, 200, files.read(f), f.mime, { "content-disposition": `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(f.name)}`, "x-content-type-options": "nosniff" });
      }
      if (fp[2] && req.method === "POST") {
        if (!can(user, "deals.edit")) return H.send(res, 403, V.errorPage(user, 403, "Недостаточно прав."));
        files.remove(f.id, user.id);
        return done(res, `/deals/${f.deal_id}#docs`, `Файл «${f.name}» убран из карточки сделки.`);
      }
    }

    // Выгрузка сделок для отчёта: CSV для Excel (UTF-8 с BOM, разделитель «;»), условия — как у списка
    if (p === "/deals/export.csv" && req.method === "GET") {
      if (!user) return H.redirect(res, "/login?next=" + encodeURIComponent(p + url.search));
      if (!can(user, "pages.view")) return H.send(res, 403, V.errorPage(user, 403, "Недостаточно прав для этой страницы."));
      const f = DF.parseFilter(url), t = nextTasks(user);
      const rows = DF.sortDeals(DF.filterDeals(visibleDeals(user), f, user.id), f, t);
      const cell = (v) => { const s = v === null || v === undefined ? "" : String(v); return /[";\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
      const num = (v) => (v === null || v === undefined ? "" : String(v).replace(".", ","));
      const date = (ms) => (ms ? new Date(ms).toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow" }) : "");
      const stage = (d) => STAGES.find((s) => s.id === d.stage)?.title || d.stage;
      const STATE = { paused:"отложена", signed:"подписан", active: "в работе", refused: "отказ", archived: "архив" };
      const head = ["№", "Клиент", "ИНН", "Предмет", "Сумма, млн руб.", "Стадия", "Состояние", "Причина отказа", "Ответственный", "На стадии, дней", "Следующая задача", "Срок задачи", "Последняя активность", "Создана"];
      const lines = rows.map((d) => [d.id, d.title, d.inn, d.asset, num(d.amount_mln), d.signed?("Подписан "+d.signed+" №"+d.contractNumber):stage(d), STATE[DF.statusOf(d)], d.outcome_reason, d.owner_name || d.owner_email, Math.floor((Date.now() - (d.stage_at || d.created_at)) / 86400000), t.get(d.id)?.text, t.get(d.id)?.due?.split("-").reverse().join("."), date(d.last_at || d.updated_at), date(d.created_at)].map(cell).join(";"));
      const name = `sdelki-${new Date().toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" })}.csv`;
      return H.send(res, 200, "\uFEFF" + [head.join(";"), ...lines].join("\r\n"), "text/csv; charset=utf-8", { "content-disposition": `attachment; filename="${name}"` });
    }

    // Задача: выполнено / вернуть в работу; back — откуда пришли (только локальный путь)
    const tp = p.match(/^\/tasks\/(\d+)\/(done|undo)$/);
    if (tp && req.method === "POST") {
      if (!user) return H.redirect(res, "/login");

      const t = tasks.get(+tp[1]);
      if (!t) return H.send(res, 404, V.errorPage(user, 404, "Задача не найдена."));
      const target=deals.get(t.deal_id);
      if(!user.taskVisible(t,target)||!user.permits("tasks",target))return forbidden();
      const f=await H.readForm(req),back=safeNext(f.back||`/deals/${t.deal_id}#tasks`);
      try{tracker.finishDeal(user,t,f,tp[2]==="done");}
      catch(e){if(!e.status)throw e;res.setHeader("X-Work-Error",encodeURIComponent(e.message));return H.send(res,e.status,V.errorPage(user,e.status,e.message));}
      return done(res, back, tp[2] === "done" ? `Задача выполнена: «${t.text}»` : `Задача снова в работе: «${t.text}»`);
    }

    if (p === "/logout" && req.method === "POST") {
      auth.logout(token);
      return H.redirect(res, "/login", { "set-cookie": sessionCookie(req, "", 0) });
    }

    const page = PAGES[p];
    if (page && req.method === "GET") {
      if (!user) return H.redirect(res, "/login?next=" + encodeURIComponent(p + url.search));
      const [perm, render] = page;
      if (!can(user, perm)) return H.send(res, 403, V.errorPage(user, 403, "Недостаточно прав для этой страницы."));
      return H.send(res, 200, await render(user, url));
    }

    return H.send(res, 404, V.errorPage(user, 404, "Страница не найдена."));
  }

  return http.createServer((req, res) =>
    handle(req, res).catch((e) => {
      console.error(e);
      if (!res.headersSent) H.send(res, e.status || 500, V.errorPage(null, e.status || 500, e.status ? e.message : "Внутренняя ошибка."));
    })
  );
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 3000;
  const db = open();
  const server = createApp(db).listen(PORT, () => console.log(`talk-proto: порт ${PORT}`));
  for (const sig of ["SIGTERM", "SIGINT"]) process.on(sig, () => server.close(() => (db.close(), process.exit(0))));
}

module.exports = { createApp };
