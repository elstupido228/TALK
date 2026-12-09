// Экспертная карта риска: настраиваемая методика ТАЛК, отдельная от обученной карты.
// Версия хранит только настройки — исходная AI-карта model.json не изменяется.
const now = () => new Date().toISOString();

function createRiskMaps(db, model) {
  db.exec(`CREATE TABLE IF NOT EXISTS ews_risk_maps (
    id INTEGER PRIMARY KEY,
    version INTEGER NOT NULL UNIQUE,
    config TEXT NOT NULL,
    comment TEXT,
    author_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 0
  );`);
  const q = {
    all: db.prepare("SELECT m.*, u.name author_name, u.email author_email FROM ews_risk_maps m LEFT JOIN users u ON u.id=m.author_id ORDER BY version DESC"),
    active: db.prepare("SELECT * FROM ews_risk_maps WHERE active=1 LIMIT 1"),
    byId: db.prepare("SELECT * FROM ews_risk_maps WHERE id=?"),
    next: db.prepare("SELECT coalesce(max(version),0)+1 n FROM ews_risk_maps"),
    off: db.prepare("UPDATE ews_risk_maps SET active=0"),
    add: db.prepare("INSERT INTO ews_risk_maps(version,config,comment,author_id,created_at,active) VALUES (?,?,?,?,?,1)"),
  };
  const defaults = () => ({
    zones: { red: model.zones.red, yellow: model.zones.yellow },
    factors: model.vars.map((v) => ({ name: v.name, label: v.label, group: v.group, enabled: true, weight: 1 })),
    stop_events: ["Намерение кредитора о банкротстве"],
  });
  function normalize(raw) {
    const base = defaults(), given = new Map((raw?.factors || []).map((f) => [f.name, f]));
    const factors = base.factors.map((f) => {
      const x = given.get(f.name) || {};
      const weight = Number(x.weight);
      if (!Number.isFinite(weight) || weight < 0 || weight > 5) throw Object.assign(new Error("Вес фактора — число от 0 до 5."), { status: 400 });
      return { ...f, enabled: x.enabled !== false, weight: Math.round(weight * 100) / 100 };
    });
    if (!factors.some((f) => f.enabled)) throw Object.assign(new Error("В карте должен остаться хотя бы один фактор."), { status: 400 });
    const red = Number(raw?.zones?.red), yellow = Number(raw?.zones?.yellow);
    if (!Number.isFinite(red) || !Number.isFinite(yellow) || red >= yellow) throw Object.assign(new Error("Порог красной зоны должен быть меньше порога жёлтой."), { status: 400 });
    return { zones: { red: Math.round(red * 100) / 100, yellow: Math.round(yellow * 100) / 100 }, factors, stop_events: base.stop_events };
  }
  function row(r) { return r && { id: r.id, version: r.version, config: JSON.parse(r.config), comment: r.comment || "", created_at: r.created_at, author: r.author_name || r.author_email || "Не указан", active: !!r.active }; }
  function active() {
    let r = q.active.get();
    if (!r) { const c = defaults(); q.add.run(1, JSON.stringify(c), "Исходная методическая карта", null, now()); r = q.active.get(); }
    return row(r);
  }
  function list() { active(); return q.all.all().map(row); }
  function save(input, user) {
    const config = normalize(input);
    const comment = String(input?.comment || "").trim().slice(0, 500);
    db.exec("BEGIN IMMEDIATE");
    try {
      q.off.run(); q.add.run(q.next.get().n, JSON.stringify(config), comment, user?.id || null, now());
      db.exec("COMMIT");
    } catch (e) { db.exec("ROLLBACK"); throw e; }
    return active();
  }
  function restore(id, user) {
    const r = q.byId.get(Number(id));
    if (!r) throw Object.assign(new Error("Версия карты не найдена."), { status: 404 });
    return save({ ...JSON.parse(r.config), comment: `Возврат к версии ${r.version}` }, user);
  }
  return { active, list, save, restore };
}

module.exports = { createRiskMaps };
