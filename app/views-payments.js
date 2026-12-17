const {esc}=require("./http");
function paymentsPanel({row,ledger:l,write,values={},error},money,date){
  const block=(title,list,key)=>`<details><summary>${title} · ${list.length}</summary>${list.map(r=>`<div class="ct-row"><span>${date(r[key])}${r.id?" · "+esc(r.id):""}</span><b>${money(r.amount)}</b></div>`).join("")}</details>`;
  const rows=(list,k)=>list.map(x=>[date(x[k]),(x.amount/100).toFixed(2),x.id].filter(Boolean).join("\t")).join("\n");
  return `<section class="panel pay" id="payments">
    <div class="ct-head"><h2>График и платежи</h2>${l.version?`<span class="muted">На ${date(l.day)} · версия ${l.version}</span>`:""}</div>
    ${l.version?`<div class="pay-totals">
        <div>Поступило<b>${money(l.paid)}</b></div><div>Остаток по графику<b>${money(l.balance)}</b></div>
        <div>Просрочка<b${l.overdue?' class="ferr"':""}>${l.overdue?money(l.overdue)+" · "+l.dpd+" дн.":"Нет"}</b></div>
      </div>
      ${l.total!==row.amount?`<p>По графику ${money(l.total)}. Сумма отличается от договора.</p>`:""}
      ${l.paid>l.total?`<p>Переплата ${money(l.paid-l.total)}</p>`:""}
      ${block("График",l.schedule,"due")}${block("Поступления",l.payments,"date")}
      <details><summary>Расчёт мониторинга по договору</summary>
      <p>${l.score===null?"Нет активных обязательств по расчёту модели.":"Балл "+l.score+" · просрочка "+l.ewsDpd+" дн."}</p>
      <p class="muted">Карта обучена на условных данных. Расчёт только по этому договору без отчётности и внешних событий. В модели допуск 50 копеек, в остатке выше учтена каждая копейка.</p></details>`:
      '<p class="muted">Графика пока нет. Остаток и просрочка неизвестны.</p>'}
    ${write?`<details class="pay-edit" ${error?"open":""}><summary>${l.version?"Обновить график и поступления":"Добавить график и поступления"}</summary>
      <form class="ct-form" action="/contracts/${row.id}/payments" method="post" data-draft data-snapshot="${esc(String(values.version??l.version))}">
      ${error?`<p class="ferr" role="alert">${esc(error)} <button type="button" class="btn" data-reload-pay>Вернуться к сохранённым данным</button></p>`:""}
      <input type="hidden" name="version" value="${esc(String(values.version??l.version))}">
      <p>Вставьте строки из таблицы. В каждой строке укажите дату и сумму в рублях без пробелов между разрядами.</p>
      <label>График платежей<span class="muted">Например, 15.11.2026 100000,00</span>
      <textarea name="schedule" rows="4" required>${esc(values.schedule??rows(l.schedule,"due"))}</textarea></label>
      <label>Поступления<span class="muted">Если оплат нет, оставьте поле пустым. ID платежа можно добавить третьим столбцом через табуляцию или «;».</span>
      <textarea name="payments" rows="3">${esc(values.payments??rows(l.payments,"date"))}</textarea></label>
      <label class="pay-check"><input type="checkbox" name="full" value="yes" required>${l.version?"Заменить график и поступления целиком":"Внесены весь график и все поступления"}</label>
      <button class="btn primary" data-busy-text="Сохраняю…">Сохранить</button>
      </form></details>`:""}
  </section>`;
}
module.exports={paymentsPanel};
