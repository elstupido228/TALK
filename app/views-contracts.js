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
  return layout({title,user,active:"clients",body:`<div class="ct ct-page">
    <a class="ct-back" href="${back}">← Договоры клиента</a>
    <h1>${esc(title)}</h1>
    <p>${esc(c.name)}${c.inn?" · ИНН "+esc(c.inn):""}</p>
    ${row ? `<section class="panel">
      <div class="ct-head"><b>Подписан ${date(row.signed)}</b><strong>${money(row.amount)}</strong></div>
      ${deal?`<a class="ct-back" href="/deals/${deal.id}">Сделка №${deal.id}</a>`:row.deal_id?"":"<p class='muted'>Без исходной сделки</p>"}
      <h2>Предметы лизинга · ${items.length}</h2>
      <ol>${items.map(name=>`<li>${esc(name)}</li>`).join("")}</ol>
    </section>${require("./views-payments").paymentsPanel(m,money,date)}`:`<form class="panel ct-form" method="post" action="/clients/${c.id}/contracts" data-draft>
      ${error?`<p class="ferr" role="alert">${esc(error)}</p>`:""}
      <label>Исходная сделка<select name="deal" required>
        ${options.length?'<option value="" disabled selected>Выберите вариант</option>':""}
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
module.exports={summary,page};
