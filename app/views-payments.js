const {esc}=require("./http");
function paymentsPanel({row,ledger:l,write,demo,error},money,date){
  let i=0,used=0;
  const lines=l.schedule.map(x=>{
    let rest=x.amount;
    const items=[];
    while(rest && i<l.payments.length){
      const p=l.payments[i],part=Math.min(rest,p.amount-used);
      items.push(date(p.date)+" · "+money(part));
      rest-=part;
      used+=part;
      if(used===p.amount){i++;used=0;}
    }
    const status=!rest?"Погашен":x.due<l.day?"Просрочен":x.due===l.day?"Сегодня":"По плану";
    const state=!rest?"settled":x.due<l.day?"late":x.due===l.day?"today":"planned";
    const paid=`<span class="pay-label">Оплачено</span>${money(x.amount-rest)}`;
    return `<div class="pay-line">
      <b>${date(x.due)}</b><span class="pay-status ${state}">${status}</span>
      <span><span class="pay-label">План</span>${money(x.amount)}</span>
      ${items.length?`<details><summary>${paid}</summary>${items.join("<br>")}</details>`:`<span>${paid}</span>`}
      <span><span class="pay-label">Осталось</span>${money(rest)}</span></div>`;
  });
  return `<section class="panel pay" id="payments">
    <div class="ct-head"><h2>График и платежи</h2>${l.version?`<span class="muted">На ${date(l.day)} · версия ${l.version}</span>`:""}</div>
    ${l.version?`<div class="pay-totals">
        <div>Поступило<b>${money(l.paid)}</b></div><div>Остаток по графику<b>${money(l.balance)}</b></div>
        <div>Просрочка<b${l.overdue?' class="ferr"':""}>${l.overdue?money(l.overdue)+" · "+l.dpd+" дн.":"Нет"}</b></div>
      </div>
      ${l.total!==row.amount?`<p>По графику ${money(l.total)}. Сумма отличается от договора.</p>`:""}
      ${l.paid>l.total?`<p>Переплата ${money(l.paid-l.total)}</p>`:""}
      ${lines.length?`<div class="pay-columns" aria-hidden="true"><span>Дата</span><span>Статус</span><span>План</span><span>Оплачено</span><span>Осталось</span></div>`:""}
      ${lines.join("")}
      <details><summary>Расчёт мониторинга по договору</summary>
      <p>${l.score===null?"Нет активных обязательств по расчёту модели.":"Балл "+l.score+" · просрочка "+l.ewsDpd+" дн."}</p>
      <p class="muted">Карта обучена на условных данных. Расчёт только по этому договору без отчётности и внешних событий. В модели допуск 50 копеек, в остатке выше учтена каждая копейка.</p></details>`:
      '<p class="muted">Графика пока нет. Остаток и просрочка неизвестны.</p>'}
    ${error?`<p role="alert" class="ferr">${esc(error)}</p>`:""}
    ${write&&demo?`<details class="pay-edit"><summary>Демо · ${l.version?"добавить оплату":"создать график"}</summary>
      <form class="ct-form" action="/contracts/${row.id}/receipt" method="post" data-draft data-snapshot="receipt-${l.version}">
      <input type="hidden" name="version" value="${l.version}"><input type="hidden" name="token" value="${require("node:crypto").randomUUID()}">
      ${l.version?`<div class="ct-pair"><label>Дата оплаты<input type="date" name="date" min="${row.signed}" max="${l.day}" value="${l.day}" required></label>
        <label>Сумма, ₽<input inputmode="decimal" name="amount" required></label></div>`:"<p>Один условный платёж на полную сумму в день подписания.</p>"}
      <button class="btn">${l.version?"Учесть оплату":"Создать пример"}</button></form></details>`:""}
  </section>`;
}
module.exports={paymentsPanel};
