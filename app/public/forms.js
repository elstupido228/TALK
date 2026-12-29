// Формы портала (подключается на всех серверных страницах):
// - подтверждение действий с последствиями: data-confirm на кнопке, {select} — выбранный пункт списка формы;
// - отправка POST без перезагрузки: кнопки блокируются, на нажатой — текст из data-busy-text; ответ с ошибкой
//   заменяет содержимое страницы (адрес остаётся прежним), сбой связи или таймаут — сообщение над формой,
//   введённое остаётся в полях;
// - черновики форм с data-draft: ввод хранится в sessionStorage до успешной отправки и восстанавливается после
//   ухода со страницы; уход с несохранённым вводом — предупреждение браузера;
// - сообщение об успехе из cookie flash (ставит сервер при перенаправлении);
// - поле с ошибкой: блок раскрывается, страница прокручивается к полю, курсор — в поле.
(() => {
  const TIMEOUT_MS = 30000;
  const dirty = new Set();
  let leaving = false;

  function toast(text) {
    const t = document.createElement("div");
    t.className = "toast";
    t.setAttribute("role", "status");
    t.innerHTML = '<span></span><button type="button" aria-label="Закрыть">×</button>';
    t.firstChild.textContent = text;
    t.lastChild.onclick = () => t.remove();
    document.body.append(t);
    let timer = setTimeout(() => t.remove(), 7000);
    t.onmouseenter = () => clearTimeout(timer);
    t.onmouseleave = () => (timer = setTimeout(() => t.remove(), 3000));
  }

  const draftKey = (f) => "draft:" + location.pathname + ":" + f.getAttribute("action") + (f.dataset.snapshot || "");
  const fields = (f) => [...f.elements].filter((e) => e.name && e.type !== "hidden" && e.tagName !== "BUTTON");
  const store = (f) => { try { sessionStorage.setItem(draftKey(f), JSON.stringify(Object.fromEntries(fields(f).map((e) => [e.name, e.value])))); } catch (e) {} };
  const forget = (f) => { dirty.delete(f); try { sessionStorage.removeItem(draftKey(f)); } catch (e) {} };

  function init(root) {
    for(const f of root.querySelectorAll("[data-ranking]")){
      const snapshot=()=>JSON.stringify(fields(f).map(i=>[i.name,i.value]));
      const initial=snapshot();
      for(const section of f.querySelectorAll("[data-scale]")){
        const list=section.querySelector("[data-steps]"),add=section.querySelector("[data-add]");
        function refresh(){
          [...list.children].forEach((row,i)=>{
            for(const input of row.querySelectorAll("input")){
              input.name=input.name.replace(/\d+$/,String(i));
              input.setAttribute("aria-label",input.getAttribute("aria-label").replace(/\d+$/,String(i+1)));
            }
            row.querySelector("button").disabled=list.children.length===1;
            row.querySelector("button").setAttribute("aria-label","Удалить ступень "+(i+1));
          });
          add.disabled=list.children.length>=12;
        }
        refresh();
        section.addEventListener("click",e=>{
          if(e.target===add){
            const row=list.lastElementChild.cloneNode(true);
            for(const input of row.querySelectorAll("input"))input.value="";
            list.append(row);
            row.querySelector("input").focus();
          }else if(e.target.matches("[data-drop]")){
            e.target.closest(".band").remove();
            add.focus();
          }else return;
          refresh();update();
        });
      }
      function update(){
        const total=[...f.querySelectorAll("[data-weight]")].reduce((n,i)=>n+(i.valueAsNumber||0),0);
        const changed=snapshot()!==initial;
        if(changed)dirty.add(f);else dirty.delete(f);
        f.querySelector("output").textContent="Итого "+total+"%"+(total===100?(changed?" · Не сохранено":""):" · Нужно 100%");
        f.querySelector(".rule-save button").disabled=total!==100;
      }
      f.addEventListener("input",update);
      f.addEventListener("invalid",e=>e.target.closest("details")?.setAttribute("open",""),true);
      update();
    }
    for (const f of root.querySelectorAll("[data-rule-editor]")) {
      const inputs=fields(f),initial=inputs.map(i=>i.value);
      function refresh(){
        const n=inputs.filter((e,i)=>e.value!==initial[i]).length;
        if(n)dirty.add(f);else dirty.delete(f);
        f.querySelector("[data-rule-changes]").textContent=n?"Изменений · "+n:"";
        f.querySelector("[data-rule-count]").textContent=inputs.filter(e=>e.max==="365"&&e.valueAsNumber>=4&&e.valueAsNumber<=365).length;
      }
      f.addEventListener("input",refresh);
      f.addEventListener("change",refresh);
      for (const input of f.querySelectorAll("input[type=number]")) {
        const check=()=>{
          const min=input.name==="first"||input.max==="365"?4:0;
          input.setCustomValidity(input.valueAsNumber>0&&input.valueAsNumber<min?"Укажите 0 или число от 4.":"");
        };
        input.addEventListener("input",check);
        input.addEventListener("invalid",()=>input.closest("details")?.setAttribute("open",""));
      }
    }
    for(const f of root.querySelectorAll("[data-batch]")){
      const all=f.querySelector("[data-all]"), boxes=[...f.querySelectorAll(".batch-item input")],button=f.querySelector("button");
      all.closest("label").hidden=false;
      function count(){
        const n=boxes.filter(b=>b.checked).length;
        all.checked=n===boxes.length;
        all.indeterminate=n>0&&!all.checked;
        button.textContent="Поставить задачи · "+n;
        button.disabled=!n;
        button.dataset.confirm="Поставить задачи по выбранным клиентам ("+n+")?";
      }
      f.addEventListener("change",e=>{
        if(e.target===all)for(const b of boxes)b.checked=all.checked;
        if(!f.hasAttribute("aria-busy"))count();
      });
      count();
    }
    root.querySelectorAll("[data-outcome]").forEach(select=>{
      const dates=JSON.parse(select.dataset.dates||"{}");
      const due=select.form.querySelector("[data-when] input[name=due]");
      const manual=new Map();
      due?.addEventListener("input",()=>manual.set(select.value,due.value));
      function sync(){
        const k=select.value;
        for(const label of select.form.querySelectorAll("[data-when]")){
          label.hidden=!label.dataset.when.split(" ").includes(k);
          for(const input of label.querySelectorAll("input,select"))input.disabled=label.hidden;
        }
        const next=select.form.querySelector("[data-next]");
        if(next)next.textContent=({promise:"Дата оплаты",docs:"Проверить получение документов",review:"Срок проверки"})[k]||"Следующий контакт";
      }
      select.addEventListener("change",()=>{
        sync();
        if(due) {
          due.value=manual.get(select.value)??dates[select.value]??due.defaultValue;
          if(select.form.hasAttribute("data-draft"))store(select.form);
        }
      });
      queueMicrotask(sync);
    });
    const settings = root.querySelector(".ra-settings");
    if (settings) {
      const update = () => {
        const changes = [...settings.querySelectorAll("input:checked, input[type=checkbox]")]
          .filter(el => el.checked !== el.defaultChecked);
        const count = changes.length;
        settings.querySelector("[data-change-count]").textContent = count ? "Изменений: " + count : "";
        for (const button of settings.querySelectorAll("button")) button.disabled = !count;
        for (const row of settings.querySelectorAll(".ra-row")) {
          row.classList.toggle("ra-changed", changes.some(x => row.contains(x)));
        }
        if (count) dirty.add(settings);
        else dirty.delete(settings);
      };
      settings.addEventListener("change", update);
      settings.addEventListener("reset", () => setTimeout(update));
      update();
    }
    const filter = root.querySelector("[data-person-filter]");
    filter?.addEventListener("input", () => {
      const list = filter.parentElement;
      for (const item of list.querySelectorAll("a")) {
        item.hidden = !item.textContent.toLowerCase().includes(filter.value.trim().toLowerCase());
      }
      list.querySelector("[data-empty]").hidden = !!list.querySelector("a:not([hidden])");
    });
    root.querySelector(".ra-error")?.focus();
    const flash = document.cookie.match(/(?:^|; )flash=([^;]*)/);
    if (flash) { document.cookie = "flash=; Path=/; Max-Age=0; SameSite=Lax"; toast(decodeURIComponent(flash[1])); }

    for(const f of root.querySelectorAll("[data-kpa]")){
      const add=f.querySelector("[data-more]"),first=f.querySelector("fieldset");
      function sync(){
        const rows=f.querySelectorAll("fieldset");
        rows.forEach((row,i)=>{
          row.querySelector("legend").textContent="Поручение "+(i+1);
          for(const input of fields(row))input.name=input.name.replace(/\d+$/,"")+(i||"");
        });
        f.elements.batch.value=rows.length;
        add.disabled=rows.length>=12;
        f.querySelector("[data-assign]").textContent=rows.length===1?"Назначить поручение":"Назначить все · "+rows.length;
      }
      function append(){
        const row=first.cloneNode(true);
        for(const input of fields(row))input.value="";
        const remove=document.createElement("button");
        remove.type="button";remove.textContent="Убрать поручение";
        remove.onclick=()=>{
          if(fields(row).some(i=>i.value)&&!confirm("Убрать заполненное поручение?"))return;
          row.remove();sync();add.focus();f.dispatchEvent(new Event("input",{bubbles:true}));
        };
        row.append(remove);add.before(row);sync();
        return row;
      }
      add.onclick=()=>append().querySelector("textarea").focus();
      try{
        const values=JSON.parse(sessionStorage.getItem(draftKey(f))||"{}");
        for(let i=1;i<12&&("note"+i) in values;i++)append();
      }catch{}
    }
    root.querySelectorAll("form[data-draft]").forEach((f) => {
      // после ответа с ошибкой в форме уже введённые значения — они не сохранены
      const fromServer = !!f.querySelector('[aria-invalid="true"]') || !!f.closest("details")?.querySelector('[role="alert"]');
      let saved = null;
      try { saved = JSON.parse(sessionStorage.getItem(draftKey(f)) || "null"); } catch (e) {}
      if (fromServer) { dirty.add(f); store(f); }
      else if (saved) {
        let restored = false;
        fields(f).forEach((e) => { if (e.name in saved && e.value !== saved[e.name]) { e.value = saved[e.name]; restored = true; } });
        if (restored) {
          dirty.add(f);
          f.closest("details")?.setAttribute("open", "");
          const p = document.createElement("p");
          p.className = "draft-note wide";
          p.setAttribute("role", "status");
          p.innerHTML = 'Восстановлен несохранённый ввод. <button type="button">Отменить</button>';
          p.querySelector("button").onclick = () => { forget(f); leaving = true; location.reload(); };
          f.prepend(p);
        } else forget(f);
      }
      f.addEventListener("input", () => { dirty.add(f); store(f); });
    });

    root.querySelectorAll(".uw [name=recommendation]").forEach(select=>{
      const conditions=select.form.elements.conditions;
      const sync=()=>{
        conditions.required=select.value==="conditional";
        conditions.closest("label").hidden=!conditions.required;
      };
      select.addEventListener("change",sync);
      sync();
    });
    const bad = root.querySelector('[aria-invalid="true"]') || root.querySelector('details [role="alert"]');
    if (bad) {
      bad.closest("details")?.setAttribute("open", "");
      bad.scrollIntoView({ block: "center" });
      if (bad.matches("input, select, textarea")) bad.focus({ preventScroll: true });
    }

    // Кнопка data-open прячется, пока её форма открыта: на экране одна «Создать сделку», а не две с разным действием
    root.querySelectorAll("details[id]").forEach((d) => {
      const sync = () => document.querySelectorAll(`[data-open="${d.id}"]`).forEach((b) => { b.hidden = d.open; });
      if (document.querySelector(`[data-open="${d.id}"]`)) { sync(); d.addEventListener("toggle", sync); }
    });
  }

  function netError(f, text) {
    f.querySelector(".net-error")?.remove();
    const p = document.createElement("p");
    p.className = "error net-error wide";
    p.setAttribute("role", "alert");
    p.textContent = text;
    f.prepend(p);
    p.scrollIntoView({ block: "nearest" });
  }

  document.addEventListener("submit", async (e) => {
    const f = e.target, b = e.submitter;
    const sel = f.querySelector("select");
    const m = b?.dataset.confirm?.replace("{select}", sel?.selectedOptions[0]?.text || "");
    if (m && !confirm(m)) return e.preventDefault();
    const buttons = [...f.querySelectorAll("button")];
    const busy = () => { buttons.forEach((x) => (x.disabled = true)); if (b?.dataset.busyText) { b.dataset.label = b.textContent; b.textContent = b.dataset.busyText; } f.setAttribute("aria-busy", "true"); };
    // GET (проверка по ИНН): обычный переход, только блокировка и индикатор
    if (f.method !== "post") { leaving = true; return setTimeout(busy); }
    e.preventDefault();
    if (f.getAttribute("aria-busy")) return;
    if (f.closest(".ra") && !f.matches(".ra-settings") && dirty.size && !confirm("Выйти без сохранения прав?")) return;
    const body = new URLSearchParams(new FormData(f, b));
    busy();
    const ctl = new AbortController(), timer = setTimeout(() => ctl.abort(), TIMEOUT_MS);
    const restore = () => { buttons.forEach((x) => (x.disabled = false)); if (b?.dataset.label) b.textContent = b.dataset.label; f.removeAttribute("aria-busy"); };
    try {
      const r = await fetch(f.action, { method: "POST", body, signal: ctl.signal });
      if (r.redirected) { forget(f); leaving = true; if (f.dataset.snapshot && r.url.split("#")[0] === location.href.split("#")[0]) { if(f.closest(".correction"))location.hash="result-"+f.elements.event.value; else if(f.closest("#work"))location.hash="work"; else if(f.closest("#investments"))location.hash=new URL(r.url).hash||"investments"; location.reload(); } else location.href = r.url; return; }
      if (r.headers.has("X-Work-Error")) { restore(); return netError(f,decodeURIComponent(r.headers.get("X-Work-Error"))); }
      if (r.status >= 500) { restore(); return netError(f, `Сервер ответил ошибкой (${r.status}) — изменения не сохранены. Введённое осталось в форме, повторите отправку.`); }
      // ответ с ошибкой ввода, конфликтом или отказом в доступе — новое содержимое страницы, адрес прежний
      const doc = new DOMParser().parseFromString(await r.text(), "text/html");
      const main = doc.querySelector("main.page");
      if (!main) { restore(); return netError(f, "Не удалось разобрать ответ сервера. Повторите отправку."); }
      dirty.delete(f);
      document.querySelector("main.page").replaceWith(main);
      document.title = doc.title;
      init(main);
    } catch (err) {
      restore();
      netError(f, err.name === "AbortError"
        ? `Сервер не ответил за ${TIMEOUT_MS / 1000} с — изменения, возможно, не сохранены. Введённое осталось в форме: обновите страницу и проверьте или повторите отправку.`
        : "Нет связи с сервером — изменения не сохранены. Введённое осталось в форме, повторите отправку, когда связь появится.");
    } finally { clearTimeout(timer); }
  });

  // «Отмена» (data-cancel): вернуть значения формы, забыть черновик, свернуть блок.
  // Кнопка data-open="<id>": раскрыть форму на этой же странице и поставить курсор в первое поле.
  document.addEventListener("click", (e) => {
    const discard=e.target.closest("[data-reload-pay]");
    if(discard && confirm("Отменить введённые изменения?")) { forget(discard.form); leaving=true; location.reload(); return; }
    const opener = e.target.closest("[data-role-open]");
    if (opener) document.getElementById(opener.dataset.roleOpen)?.showModal();
    if (e.target.closest("[data-role-close]")) e.target.closest("dialog").close();
    const c = e.target.closest("[data-cancel]");
    if (c?.form) {
      const f = c.form;
      if(f.closest(".client-launch")){
        if(dirty.has(f) && !confirm("Отменить ввод данных сделки?"))return;
        const box=f.closest("details");
        forget(f);
        f.querySelectorAll(".ferr,.dups,.error,.draft-note,.net-error").forEach(x=>x.remove());
        f.querySelectorAll("[aria-invalid]").forEach(x=>{
          x.removeAttribute("aria-invalid"); x.removeAttribute("aria-describedby");
        });
        f.elements.amount.value="";
        f.elements.asset.selectedIndex=0;
        const submit=f.querySelector("[type=submit]");
        submit.removeAttribute("name");submit.textContent="Создать сделку";
        box.open=false;box.querySelector("summary").focus();
        return;
      }
      f.reset(); forget(f);
      f.querySelectorAll(".draft-note, .net-error").forEach((x) => x.remove());
      const d = f.closest("details"); if (d) d.open = false;
    }
    const o = e.target.closest("[data-open]");
    if (o) {
      const d = document.getElementById(o.dataset.open);
      if (d) { d.open = true; d.scrollIntoView({ block: "nearest" }); d.querySelector("input:not([type=hidden]), select, textarea")?.focus(); }
    }
  });

  // Ссылка с якорем на свёрнутую форму (/#new из карточки клиента, проверки по ИНН, списка) — раскрыть её
  const target = location.hash && document.getElementById(location.hash.slice(1));
  if (target && target.matches(".svc-log")) {
    for(let p=target.parentElement;p;p=p.parentElement)if(p.tagName==="DETAILS")p.open=true;
    target.scrollIntoView({block:"center"});
  }
  if (target?.tagName === "DETAILS") { target.open = true; target.querySelector("input:not([type=hidden]), select, textarea")?.focus(); }

  addEventListener("beforeunload", (e) => { if (dirty.size && !leaving) { e.preventDefault(); e.returnValue = ""; } });
  init(document);
  for (const select of document.querySelectorAll("[data-spa-step]")) {
    const output = select.form.querySelector("[data-spa-next]");
    function preview() {
      const next = select.selectedOptions[0]?.dataset.next;
      output.hidden = !next;
      output.textContent = next ? "Следующая задача · " + next : "";
    }
    select.addEventListener("change", preview);
    select.form.addEventListener("reset", () => queueMicrotask(preview));
    preview();
  }
})();
