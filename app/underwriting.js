const {createHash}=require("node:crypto");

const decisions={support:"Поддержать",conditional:"Поддержать с условиями",decline:"Не поддерживать"};
const stages=["assessment","approval","decision"];
const pending=e=>e?.kind==="request"||e?.kind==="reply";
const blocked=e=>pending(e)||e?.kind==="clarify";

// Фиксируем сведения на момент ответа. Сам файл остаётся в хранилище сделки.
function evidence(d,client,classes,files){
  const party=client?.party?.data;
  const annual=classes[0];
  const facts={
    inn:d.inn,amount:d.amount_mln,asset:d.asset,months:d.term_months,
    advance:d.advance_pct,delivery:d.delivery_due,cost:d.asset_cost_mln,scope:d.works_scope,
    rate:d.funding_rate_pct,margin:d.margin_pct,guarantor:d.guarantor,guarantorInn:d.guarantor_inn,
    approval:d.approval_status,comment:d.comment,
    status:!d.inn?"Нет ИНН":!party?"Нет ответа":party.found===false?"Не найдена":party.status_label||"Статус неизвестен",
    example:!!(party?.sandbox_note||client?.fin?.data?.sandbox_note),
    year:annual?.year||null,annualClass:annual?.cls||null,cls:d.cls,note:d.note,stop:d.stop_factor,
    documents:files.map(({id,name,at})=>({id,name,at})),
  };
  const revision=createHash("sha256").update(JSON.stringify([facts,classes])).digest("hex");
  return {facts,revision};
}
module.exports={decisions,stages,pending,blocked,evidence};
