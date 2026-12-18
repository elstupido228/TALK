const {esc}=require("./http");
const {layout}=require("./views");
const money=n=>new Intl.NumberFormat("ru-RU",{style:"currency",currency:"RUB"}).format(typeof n==="bigint"?String(n/100n)+"."+String(n%100n).padStart(2,"0"):n/100);
const date=d=>d.split("-").reverse().join(".");
function summary(c,m) {
  const rows=m.contracts||[];
  if(!rows.length && !m.register)return "";
  return `<section class="panel wide ct" id="contracts">
    <div class="ct-head"><h2>Договоры${rows.length?" · "+rows.length:""}</h2>
    ${m.register && (c.inn || c.client_code) ? `<a class="btn" href="/clients/${c.id}/contracts">Добавить договор</a>`:""}</div>
    ${m.register && !c.inn && !c.client_code ? '<p>Для регистрации договора укажите ИНН в данных клиента.</p>':""}
    ${rows.length ? `<p>Общая сумма <b>${money(rows.reduce((n,r)=>n+BigInt(r.amount),0n))}</b></p>
    ${rows.map(r=>`<a class="ct-row" href="/contracts/${r.id}"><span>№ ${esc(r.number)} · ${date(r.signed)}</span><b>${money(r.amount)}</b></a>`).join("")}`:
    `<p class="muted">Подписанных договоров пока нет.</p>`}
  </section>`;
}
function page(user,c,m) {
  const {row,items,deal,options=[],values:v={},error}=m;
  const title=row?"Договор № "+row.number:"Регистрация договора";
  const back=`/clients/${c.id}#contracts`;
  return layout({title,user,active:row?"contracts":"clients",body:`<div class="ct ct-page">
    ${row?`<a class="ct-back" href="/contracts${m.back?"?"+esc(m.back):""}">← Договоры</a> · `:""}<a class="ct-back" href="${back}">${row?"Карточка клиента":"← Договоры клиента"}</a>
    <h1>${esc(title)}</h1>
    <p>${esc(c.name)}${c.inn?" · ИНН "+esc(c.inn):""}</p>
    ${row ? `<section class="panel">
      <div class="ct-head"><b>Подписан ${date(row.signed)}</b><strong>${money(row.amount)}</strong></div>
      ${deal?`<a class="ct-back" href="/deals/${deal.id}">Сделка №${deal.id}</a>`:row.deal_id?"":"<p class='muted'>Без исходной сделки</p>"}
      <h2>Предметы лизинга · ${items.length}</h2>
      <ol>${items.map(name=>`<li>${esc(name)}</li>`).join("")}</ol>
    </section>${m.work?.start?require("./views-service").panel(m.work):""}${require("./views-payments").paymentsPanel(m,money,date)}${m.work?.start?"":require("./views-service").panel(m.work)}`:`<form class="panel ct-form" method="post" action="/clients/${c.id}/contracts" data-draft>
      ${error?`<p class="ferr" role="alert">${esc(error)}</p>`:""}
      <label>Исходная сделка<select name="deal" required>
        ${options.length&&!v.deal?'<option value="" disabled selected>Выберите вариант</option>':""}
        ${options.map(d=>`<option value="${d.id}" ${String(d.id)===v.deal?"selected":""}>№${d.id} · ${esc(d.asset||"Договор")}</option>`).join("")}
        <option value="none" ${v.deal==="none"?"selected":""}>Без сделки (портфель)</option>
      </select></label>
      <div class="ct-pair">
        <label>Номер договора<input name="number" maxlength="80" required value="${esc(v.number||"")}"></label>
        <label>Дата подписания<input type="date" name="signed" required value="${esc(v.signed||"")}"></label>
      </div>
      <label>Сумма договора, ₽<input inputmode="decimal" name="amount" required value="${esc(v.amount||"")}"></label>
      <label>Предметы лизинга <span class="muted">По одному в строке</span>
      <textarea name="items" rows="3" required>${esc(v.items||"")}</textarea></label>
      <div class="actions"><button class="btn primary">Зарегистрировать договор</button><a class="btn" href="${back}">Отмена</a></div>
    </form>`}
  </div>`});
}
module.exports={summary,page,registerPage};

function registerPage(user,contracts,ledger,params){
  const q=(params.get("q")||"").trim().slice(0,120), term=q.toLowerCase();
  const filters=new Map([["all","Все договоры"],["ok","Без просрочки"],["late","С просрочкой"],["short","1–3 дня"],["work","4–29 дней"],["long","30 дней и более"],["empty","Без графика"]]);
  const filter=filters.has(params.get("status"))?params.get("status"):"all";
  const rows=[];
  for(const c of contracts){
    if(![c.name,c.inn,c.number].some(s=>s?.toLowerCase().includes(term)))continue;
    const l=ledger.read(c,undefined,true);
    const group=!l.version?"empty":!l.dpd?"ok":l.dpd<=3?"short":l.dpd<30?"work":"long";
    if(filter==="all"||filter===group||(filter==="late"&&l.dpd>0))rows.push({c,l,group});
  }
  rows.sort((a,b)=>(b.l.dpd||0)-(a.l.dpd||0));
  return layout({title:"Договоры",active:"contracts",user,body:`<div class="registry">
    <h1>Договоры</h1>
    <form method="get" action="/contracts" role="search">
      <label>Номер, клиент или ИНН<input type="search" name="q" maxlength="120" value="${esc(q)}"></label>
      <label>Просрочка<select name="status">${Array.from(filters,([id,title])=>`<option value="${id}" ${filter===id?"selected":""}>${title}</option>`).join("")}</select></label>
      <button class="btn primary">Найти</button>${q||filter!=="all"?'<a class="btn" href="/contracts">Сбросить</a>':""}
    </form>
    ${rows.length?`<p>Договоров · <b>${rows.length}</b> &nbsp; С просрочкой · <b>${rows.filter(x=>x.l.dpd).length}</b></p>
    <div class="panel reg-list">
      <div class="reg-line reg-title" aria-hidden="true"><span>Договор и клиент</span><span>Остаток</span><span>Просрочка</span></div>
      ${rows.map(({c,l,group})=>`<a class="reg-line" href="/contracts/${c.id}${params.size?"?back="+encodeURIComponent(params.toString()):""}">
        <span><b>№ ${esc(c.number)}</b> · ${date(c.signed)}<strong>${esc(c.name)}</strong>${c.inn?"ИНН "+esc(c.inn):""}</span>
        <span><span class="reg-label">Остаток</span><strong>${l.version?money(l.balance):"—"}</strong></span>
        <span><span class="reg-label">Просрочка</span>${l.dpd?`<strong class="reg-${group}">${money(l.overdue)}</strong>${l.dpd} дн.`:filters.get(group)}</span></a>`).join("")}
    </div>`:`<p class="panel">${contracts.length?"Нет договоров по этим условиям. Измените поиск или сбросьте фильтр.":"Доступных договоров пока нет."}</p>`}
    ${user.permits("edit")?'<a class="ct-back" href="/clients">Выбрать клиента для регистрации договора</a>':""}
  </div>`});
}
