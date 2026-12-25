// Фильтры и сортировка сделок — общие для канбана, списка и выгрузки. Условия живут в адресе (?q=…&owner=…),
// поэтому ссылку на отобранный список можно сохранить или переслать.
const { norm } = require("./clients");
const STAGES = require("./stages");

const STATUSES = { paused:"Отложенные", signed:"Подписаны", active: "В работе", refused: "Отказы", archived: "Архив", all: "Все" };

// Наборы для плиток главной: одна функция и для числа на плитке, и для списка, в который ведёт плитка
const STUCK_DAYS = 14;
const PIPE = STAGES.filter(s => s.beforeIssue).map(s => s.id);
const monthStart = (now = Date.now()) => { const [y, m] = new Date(now).toLocaleDateString("sv-SE", { timeZone: "Europe/Moscow" }).split("-"); return Date.parse(`${y}-${m}-01T00:00:00+03:00`); };
const monthName = (now = Date.now()) => new Date(now).toLocaleDateString("ru-RU", { timeZone: "Europe/Moscow", month: "long" });
const SETS = {
  pipe: { title: "в работе до выдачи (заявка — договор)", test: (d) => statusOf(d) === "active" && PIPE.includes(d.stage) },
  stuck: { title: `дольше ${STUCK_DAYS} дней на одной стадии до выдачи`, test: (d) => SETS.pipe.test(d) && Date.now() - (d.stage_at || d.created_at) > STUCK_DAYS * 86400000 },
  contract: { title: "подписаны в этом месяце", test: d => !!d.signed && Date.parse(d.signed+"T00:00:00+03:00")>=monthStart() },
  overdue: { title: "в просрочке (до 30 и свыше 30 дней)", test: (d) => ["overdue_30", "overdue_30plus"].includes(d.stage) },
};
const SORTS = { activity: "Активность", client: "Клиент", stage: "Стадия", amount: "Сумма", days: "Дней на стадии", task: "Следующая задача", owner: "Ответственный" };

function parseFilter(url) {
  const g = (k) => (url.searchParams.get(k) || "").trim();
  return {
    q: g("q").slice(0, 100),
    owner: /^(me|\d+)$/.test(g("owner")) ? g("owner") : "",
    stage: STAGES.some((s) => s.id === g("stage")) ? g("stage") : "",
    status: g("set")==="contract"?"signed": Object.hasOwn(STATUSES,g("status")) ? g("status") : "active",
    set: Object.hasOwn(SETS,g("set")) ? g("set") : "",
    sort: SORTS[g("sort")] ? g("sort") : "activity",
    dir: g("dir") === "asc" ? "asc" : g("dir") === "desc" ? "desc" : "",
  };
}

// поиск: наименование, ИНН, № сделки, примечание; цифры ищутся и в ИНН
const matches = (d, q) => {
  if (!q) return true;
  const s = norm(q), digits = q.replace(/\D/g, "");
  return norm(d.title).includes(s) || norm(d.comment).includes(s) || norm(d.note).includes(s) || (!/[a-zа-яё]/i.test(q) && digits.length >= 3 && (d.inn || "").includes(digits)) || (/^№?\s*\d+$/.test(q) && String(d.id) === digits);
};
const statusOf = (d) => (d.signed ? "signed" : d.archived_at ? "archived" : d.outcome ? "refused" : d.paused?"paused":"active");

function filterDeals(ds, f, userId) {
  const owner = f.owner === "me" ? userId : f.owner ? Number(f.owner) : null;
  const set = SETS[f.set];
  return ds.filter((d) => (f.set==="contract" || f.status === "all" || statusOf(d) === f.status) && (!f.stage || d.stage === f.stage) && (!owner || d.owner_id === owner) && (!set || set.test(d)) && matches(d, f.q));
}

// tasks — Map(deal_id → ближайшая открытая задача)
function sortDeals(ds, f, tasks = new Map()) {
  const order = (id) => STAGES.findIndex((s) => s.id === id);
  const key = {
    activity: (d) => d.last_at || d.updated_at,
    client: (d) => norm(d.title),
    stage: (d) => order(d.stage),
    amount: (d) => d.amount_mln ?? -1,
    days: (d) => -(d.stage_at || d.created_at),
    task: (d) => tasks.get(d.id)?.due || "9999",
    owner: (d) => norm(d.owner_name || d.owner_email || "яяя"),
  }[f.sort];
  // направление по умолчанию: активность, сумма, дни — по убыванию; остальное — по возрастанию
  const desc = f.dir ? f.dir === "desc" : ["activity", "amount", "days"].includes(f.sort);
  return [...ds].sort((a, b) => { const x = key(a), y = key(b); return (x < y ? -1 : x > y ? 1 : 0) * (desc ? -1 : 1); });
}

// адрес с текущими условиями и заменой части: qs(f, {sort: "amount"})
function qs(f, patch = {}) {
  const all = { ...f, ...patch };
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(all)) if (v && !(k === "status" && v === "active") && !(k === "sort" && v === "activity")) p.set(k, v);
  const s = p.toString();
  return s ? "?" + s : "";
}

module.exports = { parseFilter, filterDeals, sortDeals, qs, STATUSES, SORTS, SETS, PIPE, STUCK_DAYS, monthStart, monthName, statusOf };
