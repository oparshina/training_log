(() => {
  const { exercises, programs: workoutPlans, trainingPrograms, defaultProgramId, loadLabels, muscleGroups } = globalThis.TrainingCatalog;
  const model = globalThis.WorkoutModel;
  const backup = globalThis.TrainingBackup;
  const screen = document.querySelector("#screen");
  const dock = document.querySelector("#dock");
  const warning = document.querySelector("#storage-warning");
  const technique = document.querySelector("#technique");
  const isMiniApp = document.documentElement.dataset.build === "mini-app";
  const storageKey = isMiniApp ? "training-journal-mini-app-v1" : "training-journal-ux-prototype-v1";
  const storageMessage = "Браузер ограничил локальное сохранение. Черновик доступен до закрытия страницы.";
  const tabs = [
    ["workout", "Тренировка", "▣"], ["diary", "Дневник", "▤"],
    ["progress", "Прогресс", "↗"], ["analytics", "Аналитика", "◔"], ["program", "Программа", "☷"]
  ];
  const stageNames = {
    warmup: "Разминка", lifting: "Силовая часть", rating: "Комментарий",
    cooldown: "Заминка и растяжка", review: "Итог"
  };

  function reportStorage(message) {
    warning.textContent = message;
    warning.hidden = !message;
  }

  function readState() {
    try {
      const found = localStorage.getItem(storageKey);
      if (!found) return model.initialState();
      const state = JSON.parse(found);
      if (state.schemaVersion === 1 && Array.isArray(state.history)) {
        state.settings ??= { lastExportAt: null };
        state.programSelection ??= null;
        if (state.draft) model.restoreDraft(state.draft);
        return state;
      }
      reportStorage("Формат сохранённого черновика не поддерживается этой версией.");
    } catch {
      reportStorage(storageMessage);
    }
    return model.initialState();
  }

  const state = readState();
  let cloud = null;
  let cloudView = null;
  const defaultWorkoutFilters = tab => ({ period: tab === "diary" ? "month" : "week", program: "all", collection: "all" });
  const ui = { tab: "workout", workoutView: state.draft ? "live" : "home", error: "",
    historyId: null, progressId: "a01-hip-thrust", viewedProgramId: null, viewedWorkoutId: null,
    workoutFilters: { diary: defaultWorkoutFilters("diary"), analytics: defaultWorkoutFilters("analytics") } };

  function writeState(value, failureMessage = storageMessage, transferred = false) {
    try {
      if (cloudView?.account) {
        if (!cloud.store(value, transferred)) throw new Error("Account storage unavailable");
      } else localStorage.setItem(storageKey, JSON.stringify(value));
      reportStorage("");
      return true;
    } catch {
      reportStorage(failureMessage);
      return false;
    }
  }

  function persist() {
    if (state.draft) state.draft.updatedAt = Date.now();
    return writeState(state);
  }

  function switchJournal(value, switched = false) {
    const previous = state.draft;
    const draftChanged = switched || !cloud.same(previous, value.draft);
    Object.assign(state, value);
    if (switched || previous?.id !== value.draft?.id) {
      ui.workoutView = state.draft ? "live" : "home";
      ui.roundSettings = false;
      ui.error = "";
    }
    if (switched || !state.history.some(workout => workout.id === ui.historyId)) {
      ui.historyId = null;
      ui.confirmHistoryDelete = false;
    }
    if (switched) {
      ui.pendingRestore = null;
      ui.backupMessage = "";
      ui.viewedProgramId = null;
      ui.viewedWorkoutId = null;
      for (const tab of Object.keys(ui.workoutFilters)) ui.workoutFilters[tab] = defaultWorkoutFilters(tab);
    }
    if (switched || ui.tab !== "settings" && (ui.workoutView !== "live" || ui.tab !== "workout" || draftChanged)) render(false);
  }

  function updateCloud(view, journal, switched) {
    const previous = cloudView;
    cloudView = view;
    if (journal || switched) switchJournal(journal ?? readState(), switched);
    const notice = document.querySelector("#cloud-notice");
    const text = {
      conflict: "Есть несовпадающие изменения. Выбери версию в настройках.",
      unavailable: "Не удалось синхронизировать дневник. Локальная копия доступна.",
      offline: "Нет интернета. Записи пока сохраняются на этом устройстве."
    }[view.phase];
    if (notice && notice.textContent !== (text ?? "")) {
      notice.hidden = !text;
      notice.textContent = text ?? "";
    }
    const panel = screen.querySelector("#cloud-account");
    if (!panel) return;
    const form = panel.querySelector("form");
    if (form && view.phase === "guest") {
      form.querySelector("button").disabled = view.authBusy;
      panel.querySelector("[role=status]").textContent = view.authMessage;
    } else if (switched || Object.keys(view).some(key => key !== "pending" && view[key] !== previous?.[key])) {
      panel.innerHTML = cloudAccount();
    }
  }

  const safe = value => String(value ?? "").replace(/[&<>"']/g, char =>
    ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
  const numberText = value => new Intl.NumberFormat("ru-RU", { maximumFractionDigits: 2 }).format(value);
  const sheetDate = value => value ? value.split("-").reverse().join(".") : "—";
  const duration = seconds => `${Math.floor(seconds / 60)} мин${seconds % 60 ? ` ${seconds % 60} с` : ""}`;
  const clock = seconds => `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;

  function button(label, action, style = "", extra = "") {
    return `<button type="button" class="button ${style}" data-action="${action}" ${extra}>${label}</button>`;
  }

  function head(title, subtitle = "") {
    return `<div class="pagehead"><h1>${title}</h1>${subtitle ? `<p class="muted">${subtitle}</p>` : ""}</div>`;
  }

  function art(item, boxWidth, boxHeight) {
    const [x, y, w, h] = item.crop;
    const scale = Math.min(boxWidth / w, boxHeight / h);
    return `<div class="art"><div class="art-window" data-art="${item.id}"
      style="width:${w * scale}px;height:${h * scale}px;--trim:${(item.id === "a03-reverse-lunge" ? 7 : 11) * scale}px">
      <img src="${item.art}" alt="" style="width:${item.width * scale}px;left:${-x * scale}px;top:${-y * scale}px">
      </div></div>`;
  }

  function choice(path, value, label, active) {
    return `<label class="choice"><input type="radio" name="${path}" data-path="${path}" value="${value}" ${active === value ? "checked" : ""}>${label}</label>`;
  }

  function field(path, label, value, options = {}) {
    const opts = options.type ?? "text";
    return `<label class="field">${label}<input type="${opts}" data-path="${path}" value="${safe(value)}"
      ${opts === "number" ? `min="${options.min ?? 0}" max="${options.max ?? 999}" step="${options.step ?? 1}" inputmode="${options.step ? "decimal" : "numeric"}"` : ""}
      ${opts === "text" ? 'maxlength="80"' : ""}></label>`;
  }

  function note(path, value, label = "Комментарий · необязательно") {
    return `<label class="field">${label}<textarea data-path="${path}" maxlength="500" rows="2">${safe(value)}</textarea></label>`;
  }

  function errorBox() {
    return ui.error ? `<p class="notice" role="alert">${safe(ui.error)}</p>` : "";
  }

  function workoutTheme(plan) {
    return plan?.theme ?? plan?.id ?? "";
  }

  function home() {
    const active = model.activeProgram(state.programSelection);
    const choices = active.workoutIds.map(id => workoutPlans[id]).map(program => {
      const item = exercises[program.blocks[0].exerciseIds[0]];
      const count = program.blocks.flatMap(block => block.exerciseIds).length;
      const countLabel = { one: "упражнение", few: "упражнения", many: "упражнений" }[new Intl.PluralRules("ru").select(count)];
      const details = [count + " " + countLabel, program.structure].filter(Boolean).map(safe).join(" · ");
      return `<button type="button" class="program-card ${safe(workoutTheme(program))}" data-action="start" data-id="${safe(program.id)}">
        <span><strong>${safe(workoutCardTitle(program))}</strong><small>${safe(program.focus)}</small><small>${details}</small></span>
        <div class="program-card-visual">${minimalBadge(program)}${art(item, 112, 82)}</div></button>`;
    }).join("");
    const draft = state.draft;
    const draftPlan = workoutPlans[draft?.programId];
    const resume = draft ? `<section class="panel stack">
      <div class="spread wrap">
        <div><h2>${safe(workoutCardTitle(draftPlan, draft.title))}</h2><p class="muted">${stageNames[draft.stage]}</p></div>
        <div class="row draft-badges"><span class="pill">Черновик</span>${minimalBadge(draftPlan)}</div>
      </div>
      <div class="row wrap">
        ${button("Открыть тренировку", "resume", "primary grow")}
        ${button("Удалить", "delete-draft", "danger", 'aria-label="Удалить черновик"')}
      </div>
      </section>` : "";
    return `<div class="stack-lg">${head("Тренировка", "Выбери программу и запиши подходы по ходу занятия.")}
      ${resume}<section class="stack"><h2 class="section-title">${safe(active.title)}</h2>${choices}
      ${button("Свободная тренировка", "start", "full", 'data-id="free"')}</section></div>`;
  }

  function freeExercise(w) {
    const log = w.freeLog;
    return `${head(`Упражнение ${log.entries.length + 1}`)}
      ${field("freeLog.draftTitle", "Название", log.draftTitle)}
      <label class="field">Тип<select id="free-exercise-type">
        ${Object.entries(model.phaseLabels).map(([type, label]) =>
          `<option value="${type}" ${type === log.draftType ? "selected" : ""}>${type === "strength" ? "Силовая" : label}</option>`).join("")}
      </select></label>
      ${note("freeLog.draftNote", log.draftNote)}`;
  }

  function blockedWorkout() {
    return head("Сначала закончи начатую тренировку",
      "На главном экране можно открыть черновик или удалить его.");
  }

  function warmup(w) {
    const form = w.warmup;
    return `${head("Разминка", "Разминочные силовые подходы записываются отдельно.")}
      <fieldset class="stack"><legend>Вид разминки</legend>
        ${choice("warmup.status", "rowing", "Гребля · 5 минут", form.status)}
        ${choice("warmup.status", "custom", "Другая разминка", form.status)}
        ${choice("warmup.status", "skipped", "Пропустить разминку", form.status)}
      </fieldset>
      ${form.status === "custom" ? `<div class="panel stack">
        ${field("warmup.activity", "Вид активности", form.activity)}
        ${field("warmup.durationMinutes", "Продолжительность, мин", form.durationMinutes, { type: "number", min: 1 })}
        ${note("warmup.note", form.note)}
      </div>` : ""}`;
  }

  function previousText(item, isCircuit, round) {
    if (!item.previous.length) return "Прошлая тренировка · данных пока нет";
    const prior = (isCircuit ? item.previous[round - 1] : null) ?? item.previous.at(-1);
    const repeats = item.unilateral ? `Л ${prior.left} / П ${prior.right}` : `${prior.reps} повт.`;
    const load = prior.kg === null ? "" : ` · ${numberText(prior.kg)} кг${item.load.kind === "per_dumbbell" ? " на гантель" : ""}`;
    return `Прошлая тренировка · ${repeats}${load}`;
  }

  function initialLoadText(item) {
    const load = item.load;
    if (load.minKg === null) return loadLabels[load.kind];
    const range = load.minKg === load.maxKg ? numberText(load.minKg) : `${numberText(load.minKg)}–${numberText(load.maxKg)}`;
    const prefix = load.implementsCount > 1 ? `${load.implementsCount} × ` : "";
    return `${prefix}${range} кг`;
  }

  function setRow(w, item, row, index, isCircuit, activeId) {
    const path = `sets.${w.sets.indexOf(row)}.fields`;
    const worked = row.status === "completed";
    const skipped = row.status === "skipped";
    const warmup = row.kind === "warmup";
    const locked = warmup && !model.canLogWarmup(w, row.exerciseId);
    const label = warmup ? "Разминочный подход" : isCircuit ? `Круг ${row.round}` : `Подход ${index}`;
    const selectable = !isCircuit && !skipped && !locked;
    const active = selectable && row.id === activeId;
    const mark = worked || skipped ? `<span class="pill ${skipped ? "pink" : ""}">${worked ? "Записан" : "Пропущен"}</span>` : "";
    const remove = button("Убрать", "remove-set", "compact",
      `data-id="${row.id}" aria-label="Убрать: ${label}"`);
    const rowTitle = selectable ? `<button type="button" class="set-select"
      data-action="select-set" data-id="${row.id}" aria-pressed="${active}">${label}</button>` : label;
    const repeatFields = item.unilateral
      ? field(`${path}.left`, "Левая · повторы", row.fields.left, { type: "number" })
        + field(`${path}.right`, "Правая · повторы", row.fields.right, { type: "number" })
      : field(`${path}.reps`, "Повторы", row.fields.reps, { type: "number", min: 1 });
    const weightField = model.numericLoads.includes(item.load.kind)
      ? field(`${path}.kg`, loadLabels[item.load.kind], row.fields.kg, { type: "number", step: .25, max: 1000 }) : "";
    const warmupResult = worked && locked ? `<p class="muted">${setResultText(item, row.result)}</p>` : "";
    return `<div class="set-row ${worked ? "done" : ""} ${active ? "current" : ""}" data-set-row="${row.id}">
      <div class="spread set-heading"><h3>${rowTitle}</h3><div class="row set-controls">${mark}${!isCircuit || warmup ? remove : ""}</div></div>
      ${locked ? warmupResult : skipped ? "" : `<div class="field-group">${weightField}${repeatFields}</div>
        ${isCircuit && warmup ? `<div class="row-actions">
          ${button(worked ? "Сохранить правку" : "Записать", "record-set", "soft grow", `data-id="${row.id}"`)}
        </div>` : ""}`}
    </div>`;
  }

  function timerPanel(w) {
    const active = model.isTiming(w);
    return `<div class="timerline spread"><span class="muted">Силовая часть${active ? "" : " · таймер остановлен"}</span>
      <output id="strength-clock" aria-label="Продолжительность силовой части">${clock(model.strengthSeconds(w))}</output></div>`;
  }

  function lifting(w) {
    const row = model.currentSet(w);
    const rows = model.orderedSets(w);
    const pending = rows.filter(set => set.kind === "work" && set.status === "pending").length;
    if (!row) return `${head("Силовая часть", "Подходов пока нет.")}${timerPanel(w)}`;
    if (w.rest) {
      return `${timerPanel(w)}${head("Отдых между кругами", `Круг ${w.rest.afterRound} завершён`)}
        <div class="panel stack"><p>Ориентир · 90–120 с</p>
        <output id="rest-clock" aria-label="Время отдыха">${clock(Math.floor((Date.now() - w.rest.startedAt) / 1000))}</output>
        ${row ? `<p class="muted">Дальше · ${safe(w.items[row.exerciseId].title)}</p>` : ""}</div>`;
    }
    if (w.showExerciseList) return exercisePicker(w);
    if (!pending && !w.currentId) {
      return `${timerPanel(w)}${head("Силовая часть завершена", "Перед оценками можно вернуться к любому упражнению.")}
        ${button("Посмотреть упражнения", "picker", "full")}`;
    }
    const item = w.items[row.exerciseId];
    const media = exercises[row.exerciseId];
    const plan = workoutPlans[w.programId];
    const rest = plan?.prescriptions?.[row.exerciseId]?.rest;
    const block = w.blocks.find(candidate => candidate.id === row.blockId);
    const isCircuit = block.mode === "triset";
    const index = w.blocks.flatMap(group => group.exerciseIds).indexOf(row.exerciseId) + 1;
    const count = Object.keys(w.items).length;
    const next = model.nextPending(w, row);
    const canWarmup = model.canLogWarmup(w, row.exerciseId);
    const addWarmup = canWarmup ? button("+ Разминочный", "add-warmup", "compact") : "";
    const selected = rows.filter(set => set.exerciseId === row.exerciseId &&
      (canWarmup || set.kind !== "warmup" || set.status !== "pending") &&
      (!isCircuit || set.kind === "warmup" || set.id === row.id));
    const working = selected.filter(set => set.kind === "work");
    const previous = previousText(item, isCircuit, row.round);
    return `${timerPanel(w)}<section class="panel exercise-hero">
      <div class="spread"><span class="pill ${workoutTheme(plan) === "b" ? "b" : ""}">${safe(block.title)}</span><span class="stepmeta">${index} из ${count} упражнений</span></div>
      <h1>${safe(item.title)}</h1>
      <div class="row wrap"><span class="pill pink">${isCircuit ? `Круг ${row.round} из ${block.rounds}` : `${item.plannedSets} подхода`}</span>
        <span class="stepmeta">${item.reps.min}–${item.reps.max} повт.${item.unilateral ? " на ногу" : ""} · ${initialLoadText(item)}${rest ? ` · отдых ${safe(rest)}` : ""}</span></div>
      <button type="button" class="button full" data-action="technique" data-id="${media.id}" aria-label="Открыть технику: ${safe(item.title)}">
        ${art(media, 184, 61)}
      </button>
      <p class="cue">${media.cue}</p>
      <p class="muted">${previous}</p>
    </section>
    <section class="panel stack">
      <div class="spread wrap"><h2>${isCircuit ? "Текущий подход" : "Подходы"}</h2>
        ${isCircuit ? button("Круги", "round-settings", "compact")
          : `<div class="row">${addWarmup}${button("+ Подход", "add-set", "compact")}</div>`}
      </div>
      ${ui.roundSettings && isCircuit ? `<div class="row wrap">
        ${button("− Круг", "round-less", "compact")}${button("+ Круг", "round-more", "compact")}</div>` : ""}
      ${selected.map(set => setRow(w, item, set, working.indexOf(set) + 1, isCircuit, row.id)).join("")}
      ${isCircuit && next ? `<p class="muted">Следом · ${safe(w.items[next.exerciseId].title)}${next.round ? ` · круг ${next.round}` : ""}</p>` : ""}
      <div class="row wrap">${isCircuit ? addWarmup : ""}
      ${button("К списку", "picker", "compact")}${button("Пропустить", "skip-exercise", "compact")}</div>
      ${!model.isTiming(w) && w.strength.intervals.length ? button("Возобновить таймер", "resume-timer", "compact") : ""}
    </section>`;
  }

  function exercisePicker(w) {
    return `${head("Упражнения", "Можно открыть другое упражнение или изменить порядок в блоке.")}
      ${w.blocks.map(block => `<section class="panel stack"><h2>${safe(block.title)}</h2>
        ${block.exerciseIds.map((id, i) => `<div class="exercise-link">
          ${button(safe(w.items[id].title), "pick-exercise", "compact grow", `data-id="${id}"`)}
          <button type="button" class="icon-button" data-action="move-up" data-id="${id}" aria-label="Выше: ${safe(w.items[id].title)}" ${i === 0 ? "disabled" : ""}>↑</button>
          <button type="button" class="icon-button" data-action="move-down" data-id="${id}" aria-label="Ниже: ${safe(w.items[id].title)}" ${i === block.exerciseIds.length - 1 ? "disabled" : ""}>↓</button>
        </div>`).join("")}
      </section>`).join("")}`;
  }

  function recovery(w) {
    const phases = [["cooldown", "Заминка"], ["stretch", "Растяжка"]];
    return `${head("Заминка и растяжка")}${phases.map(([phase, label]) => {
      const data = w[phase];
      return `<section class="panel"><fieldset class="stack"><legend>${label}</legend>
        <div class="recovery-choices">
          ${choice(`${phase}.status`, "done", "Да", data.status)}
          ${choice(`${phase}.status`, "skipped", "Нет", data.status)}
        </div>
        ${data.status === "done" ? field(`${phase}.durationMinutes`, "Продолжительность, мин", data.durationMinutes, { type: "number", min: 1 }) : ""}
        ${note(`${phase}.note`, data.note)}</fieldset></section>`;
    }).join("")}`;
  }

  function strengthTimeForm(w) {
    const seconds = model.strengthSeconds(w);
    return `<details class="panel">
      <summary>Исправить время силовой части</summary>
      <form class="stack time-form" data-strength-time="${safe(w.id)}">
        <div class="field-group">
          <label class="field">Минуты<input type="number" name="minutes" min="0" max="1440"
            inputmode="numeric" required value="${Math.floor(seconds / 60)}"></label>
          <label class="field">Секунды<input type="number" name="seconds" min="0" max="59"
            inputmode="numeric" required value="${seconds % 60}"></label>
        </div>
        <p class="notice" role="alert" hidden></p>
        <div class="row wrap">
          <button type="submit" class="button soft grow">Применить</button>
          ${w.strength.manualSeconds === null ? "" : button("Вернуть время таймера", "reset-strength-time", "compact", `data-id="${safe(w.id)}"`)}
        </div>
      </form>
    </details>`;
  }

  function updateStrengthTime(w, form) {
    const mins = form.elements.minutes.valueAsNumber;
    const secs = form.elements.seconds.valueAsNumber;
    const total = mins * 60 + secs;
    if (!form.checkValidity() || !Number.isInteger(total) || total > 86400) {
      const error = form.querySelector("[role=alert]");
      error.hidden = false;
      error.textContent = "Укажи время до 1440 минут. Секунды — от 0 до 59.";
      form.reportValidity();
      return false;
    }
    if (total !== model.strengthSeconds(w)) {
      w.strength.manualSeconds = total;
      w.updatedAt = Date.now();
    }
    return true;
  }

  function review(w, editable) {
    const sum = model.summary(w);
    const free = w.freeLog;
    const freeExercises = model.freeExercises(w);
    const notes = [
      ["Разминка", w.warmup.note], ["Комментарий о тренировке", model.workoutComment(w)],
      ["Заминка", w.cooldown.note], ["Растяжка", w.stretch.note]
    ].filter(([, value]) => value);
    const plan = workoutPlans[w.programId];
    const badge = editable ? "" : minimalBadge(plan);
    const heading = badge
      ? `<div class="history-entry-heading">${head(safe(workoutCardTitle(plan, w.title)), sheetDate(w.date))}${badge}</div>`
      : head(editable ? "Итог тренировки" : safe(w.title), `${safe(w.title)} · ${sheetDate(w.date)}`);
    return `${heading}
      <section class="panel stack">
        <dl class="summary">
          ${!free || sum.warmup ? `<div><dt>Разминка</dt><dd>${duration(sum.warmup)}</dd></div>` : ""}
          <div><dt>Силовая часть</dt><dd>${duration(sum.strength)}</dd></div>
          ${!free || sum.cooldown ? `<div><dt>Заминка</dt><dd>${duration(sum.cooldown)}</dd></div>` : ""}
          ${!free || sum.stretch ? `<div><dt>Растяжка</dt><dd>${duration(sum.stretch)}</dd></div>` : ""}
          ${sum.other ? `<div><dt>Другое</dt><dd>${duration(sum.other)}</dd></div>` : ""}
          <div class="total"><dt>Всего</dt><dd>${duration(sum.total)}</dd></div>
          ${free && !sum.sets ? `<div><dt>Записано упражнений</dt><dd>${sum.exercises}</dd></div>`
            : `<div><dt>Упражнения / рабочие подходы</dt><dd>${sum.exercises} / ${sum.sets}</dd></div>`}
          ${!editable && w.assessment ? `<div><dt>Сложность</dt><dd>${safe(w.assessment.difficulty)}</dd></div>
          <div><dt>Самочувствие</dt><dd>${safe(w.assessment.wellbeing)}</dd></div>` : ""}
        </dl>
        ${notes.map(([label, value]) => `<div><h3>${label}</h3><p class="muted long-text">${safe(value)}</p></div>`).join("")}
      </section>
      ${freeExercises.length ? `<section class="panel stack"><h2>Записанные упражнения</h2>
        ${freeExercises.map((entry, i) => `<div><h3>${safe(entry.title ?? `Упражнение ${i + 1}`)}</h3>
          ${entry.type ? `<p class="muted">${model.phaseLabels[entry.type]} · ${duration(entry.seconds)}</p>` : ""}
          ${entry.note ? `<p class="muted long-text">${safe(entry.note)}</p>` : ""}</div>`).join("")}</section>` : ""}
      ${strengthTimeForm(w)}
      ${editable ? `<section class="panel stack"><h2>Исправить данные</h2>
      <div class="row wrap">${model.stagesFor(w).slice(0, -1).map(stage => button(stageNames[stage], "edit-stage", "compact", `data-id="${stage}"`)).join("")}</div></section>`
        : records(w)}`;
  }

  function setResultText(item, result) {
    const reps = item.unilateral ? `Л ${result.left} / П ${result.right}` : `${result.reps} повт.`;
    const load = result.kg === null ? "" : ` · ${numberText(result.kg)} кг${item.load.kind === "per_dumbbell" ? " на гантель" : ""}`;
    return reps + load;
  }

  function records(w) {
    const rows = w.sets.filter(row => row.status === "completed").sort((a, b) => a.sequence - b.sequence);
    if (!rows.length) return "";
    return `<section class="panel stack"><h2>Записанные подходы</h2>
      ${rows.map(row => {
        const item = w.items[row.exerciseId];
        return `<div><h3>${safe(item.title)}</h3><p class="muted">${row.kind === "warmup" ? "Разминочный · " : ""}${row.round ? `Круг ${row.round} · ` : ""}${setResultText(item, row.result)}</p></div>`;
      }).join("")}</section>`;
  }

  function minimalBadge(plan) {
    return plan?.variant === "minimal"
      ? '<span class="pill pink">Минимальная</span>' : "";
  }

  function workoutCardTitle(plan, title = plan?.title) {
    return plan?.variant === "minimal" ? workoutPlans[plan.baseWorkoutId]?.title ?? title : title;
  }

  function diary() {
    const selected = state.history.find(workout => workout.id === ui.historyId);
    if (selected) {
      return `<div class="stack-lg">
        <div class="spread wrap">
          ${button("← К записям", "history-back", "ghost")}
          ${ui.confirmHistoryDelete ? "" : button("Удалить тренировку", "request-history-delete", "danger compact")}
        </div>
        ${ui.confirmHistoryDelete ? `<section class="panel stack">
          <h2>Удалить эту тренировку?</h2>
          <p class="muted">Запись исчезнет из дневника, прогресса и аналитики.</p>
          <div class="row wrap">
            ${button("Отмена", "cancel-history-delete")}
            ${button("Удалить", "confirm-history-delete", "danger")}
          </div>
        </section>` : ""}
        ${review(selected, false)}
      </div>`;
    }
    const now = new Date();
    return `<div class="stack-lg">${head("Дневник", isMiniApp ? "Сохранённые тренировки." : "Сохранённые в прототипе тренировки.")}
      ${diaryCalendar(now)}
      ${workoutFilters(ui.workoutFilters.diary, true)}
      <div data-workout-filter-results aria-live="polite">${diaryResults(now)}</div></div>`;
  }

  function diaryCalendar(now) {
    const year = now.getFullYear();
    const month = now.getMonth();
    const firstWeekday = (new Date(year, month, 1).getDay() + 6) % 7;
    const daysInMonth = new Date(year, month + 1, 0).getDate();
    const marked = new Set(model.filterWorkouts(state.history, { period: "month", program: "all" }, now).map(w => w.date));
    const label = new Intl.DateTimeFormat("ru-RU", { month: "long", year: "numeric" }).format(now);
    const weekdays = ["Пн", "Вт", "Ср", "Чт", "Пт", "Сб", "Вс"];
    const weeks = Array.from({ length: Math.ceil((firstWeekday + daysInMonth) / 7) }, (_, week) => {
      const days = weekdays.map((_, weekday) => {
        const day = week * 7 + weekday + 1 - firstWeekday;
        if (day < 1 || day > daysInMonth) return "<td></td>";
        const date = model.localDay(new Date(year, month, day));
        const trained = marked.has(date);
        return `<td><time datetime="${date}"${trained ? ' class="has-workout"' : ""}${day === now.getDate() ? ' aria-current="date"' : ""}>
          ${day}${trained ? '<span class="day-status"> — тренировка</span>' : ""}
          </time></td>`;
      });
      return `<tr>${days.join("")}</tr>`;
    });
    return `<div class="panel"><table class="diary-calendar">
      <caption>${safe(label[0].toUpperCase() + label.slice(1))}</caption>
      <thead><tr>${weekdays.map(day => `<th scope="col">${day}</th>`).join("")}</tr></thead>
      <tbody>${weeks.join("")}</tbody>
      </table></div>`;
  }

  function diaryResults(now) {
    const workouts = model.filterWorkouts(state.history, resolvedWorkoutFilters(ui.workoutFilters.diary, true), now);
    if (!workouts.length) {
      const message = state.history.length ? "По выбранным фильтрам тренировок нет."
        : "Здесь появится итог после сохранения первой тренировки.";
      return `<p class="panel muted">${message}</p>`;
    }
    const showProgram = usedPrograms().length > 1 && ui.workoutFilters.diary.collection === "all";
    return `<section class="stack">${workouts.reverse().map(w => {
      const owner = showProgram ? trainingPrograms[model.programForWorkout(w.programId)] : null;
      const plan = workoutPlans[w.programId];
      return button(`<span>${safe(workoutCardTitle(plan, w.title))}<br><small>${owner ? `${safe(owner.title)} · ` : ""}${sheetDate(w.date)} · ${duration(model.summary(w).total)}</small></span>${minimalBadge(plan)}`,
        "history-open", "full history-entry-heading", `data-id="${safe(w.id)}"`);
    }).join("")}</section>`;
  }

  function program() {
    const active = model.activeProgram(state.programSelection);
    const viewed = trainingPrograms[ui.viewedProgramId] ?? active;
    const used = usedPrograms();
    const archived = used.filter(program => program.id !== active.id);
    const available = Object.values(trainingPrograms).filter(program => !used.includes(program));
    const entry = workoutPlans[viewed.workoutIds.includes(ui.viewedWorkoutId) ? ui.viewedWorkoutId : viewed.workoutIds[0]];
    const status = viewed === active ? "Активная" : used.includes(viewed) ? "В архиве" : "Новая";
    const links = collections => collections.map(item => button(safe(item.title), "view-program", "full",
      `data-id="${safe(item.id)}" aria-current="${item === viewed ? "true" : "false"}"`)).join("");
    return `<div class="stack-lg">${head("Программа")}
      <section class="panel stack">
        ${viewed !== active ? button("← К активной программе", "view-active-program", "ghost") : ""}
        <div class="spread wrap"><h2>${safe(viewed.title)}</h2><span class="pill">${status}</span></div>
        <div class="row wrap">${viewed !== active ? button("Сделать активной", "activate-program", "primary", `data-id="${safe(viewed.id)}"`) : ""}
        ${used.includes(viewed) ? button("Статистика программы", "program-analytics", "compact", `data-id="${safe(viewed.id)}"`) : ""}</div>
      </section>
      <div class="workout-filter-row workout-variant-filters" role="group" aria-label="Тренировка">${workoutFilterOptions(viewed.workoutIds)
        .map(([id, label]) => button(safe(label), "show-program", "", `data-id="${safe(id)}" aria-pressed="${id === entry.id}"`)).join("")}</div>
      ${entry.overview || entry.variant === "minimal" ? button("Открыть общую памятку", "overview", "full", `data-id="${safe(entry.id)}"`) : ""}
      ${muscleChart(entry)}
      ${entry.blocks.map(block => `<section class="panel stack"><h2>${safe(block.title)}</h2>
        ${block.exerciseIds.map(id => {
          const item = model.exercisePlan(entry, id);
          const sets = block.mode === "triset" ? block.rounds ?? 3 : item.plannedSets;
          return `<button type="button" class="button" data-action="technique" data-id="${safe(id)}">
            <span>${safe(item.title)}<br><small>${safe(exerciseSchedule(item, entry.prescriptions?.[id]?.rest, sets))}</small></span>
          </button>`;
        }).join("")}</section>`).join("")}
      ${available.length ? `<section class="panel stack"><h2>Доступные программы</h2>${links(available)}</section>` : ""}
      <section class="panel stack"><h2>Архив программ</h2>${archived.length ? links(archived) : '<p class="muted">Архив пока пуст.</p>'}</section></div>`;
  }

  function exerciseSchedule(item, rest, sets = item.plannedSets) {
    const { min, max } = item.reps;
    const reps = min === max ? min : `${min}–${max}`;
    return `${sets} × ${reps}${item.unilateral ? " на сторону" : ""}${rest ? ` · отдых ${rest}` : ""}`;
  }

  function usedPrograms() {
    const ids = new Set([defaultProgramId, model.activeProgram(state.programSelection).id,
      ...(state.programSelection?.usedIds ?? []), ...state.history.map(workout => model.programForWorkout(workout.programId))]);
    return Object.values(trainingPrograms).filter(program => ids.has(program.id));
  }

  function muscleChart(program) {
    const counts = new Map();
    for (const id of program.blocks.flatMap(block => block.exerciseIds)) {
      for (const group of exercises[id].muscles) counts.set(group, (counts.get(group) ?? 0) + 1);
    }
    const groups = [...counts].sort((a, b) => b[1] - a[1]);
    const max = groups[0]?.[1] ?? 1;
    return `<figure class="panel stack">
      <figcaption class="pagehead"><h2>Группы мышц</h2>
        <p class="muted">Число упражнений на каждую группу</p></figcaption>
      <ul class="muscle-chart">${groups.map(([group, count]) => `<li>
        <div class="spread"><span>${muscleGroups[group]}</span><strong>${count}</strong></div>
        <div class="muscle-chart-track" aria-hidden="true"><span style="width:${100 * count / max}%"></span></div>
      </li>`).join("")}</ul>
    </figure>`;
  }

  function progress() {
    const rows = state.history.flatMap(w => {
      const stats = model.exerciseProgress(w, ui.progressId);
      return stats ? [{ w, stats }] : [];
    });
    const metric = value => value === null ? "—" : numberText(value);
    const item = exercises[ui.progressId];
    const onlyDumbbell = rows.length ? rows.every(({ stats }) => stats.loadKind === "per_dumbbell") : item.load.kind === "per_dumbbell";
    const weightHint = onlyDumbbell ? " Вес одной гантели в кг." : "";
    return `<div class="stack-lg">${head("Прогресс", `Средние значения по рабочим подходам.${weightHint}`)}
      <label class="field">Упражнение<select id="progress-exercise">${Object.values(exercises).map(item =>
        `<option value="${item.id}" ${ui.progressId === item.id ? "selected" : ""}>${item.title}</option>`).join("")}</select></label>
      ${progressCharts(rows, item)}
      <div class="stack">${rows.length ? rows.map(({ w, stats }) => {
        const reps = stats.unilateral ? `Л ${metric(stats.left)} · П ${metric(stats.right)}` : metric(stats.reps);
        const weight = stats.kg === null ? "—" : `${metric(stats.kg)} кг`;
        return `<section class="panel stack progress-entry">
          <div class="spread wrap"><h2>${sheetDate(w.date)}</h2><span class="muted">${stats.setCount} подх.</span></div>
          <dl class="progress-metric">
            <dt class="muted">Повторы / вес</dt>
            <dd><strong>${reps} / ${weight}</strong></dd>
          </dl>
        </section>`;
      }).join("") : '<p class="panel muted">Записанных подходов по этому упражнению ещё нет.</p>'}</div></div>`;
  }

  function progressCharts(rows, item) {
    const groups = new Map();
    for (const row of rows) {
      const key = `${row.stats.loadKind}:${row.stats.unilateral}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(row);
    }
    if (!groups.size) return progressChart([], item);
    return [...groups.values()].map(group => {
      const { loadKind, unilateral } = group[0].stats;
      return progressChart(group, { load: { kind: loadKind }, unilateral }, groups.size > 1);
    }).join("");
  }

  function progressChart(rows, item, showMeasure = false) {
    const weighted = model.numericLoads.includes(item.load.kind);
    const fields = weighted ? ["kg"] : item.unilateral ? ["left", "right"] : ["reps"];
    const points = rows.filter(({ stats }) => fields.some(field => Number.isFinite(stats[field])))
      .sort((a, b) => a.w.date.localeCompare(b.w.date) || a.w.createdAt - b.w.createdAt)
      .map(({ w, stats }) => ({ date: w.date, values: fields.map(field => stats[field]) }));
    const title = weighted ? "Динамика веса, кг" : "Динамика повторений";
    const label = weighted ? "График среднего веса" : "График среднего числа повторений";
    const empty = weighted ? "График появится после записи рабочего веса." : "График появится после записи повторений.";
    const legend = fields.length === 2 ? '<p class="muted">Левая сторона — сплошная линия, правая — пунктирная.</p>' : "";
    const content = points.length
      ? `<canvas class="progress-plot" role="img" aria-label="${label}. Значения по тренировкам приведены ниже."
          data-progress-chart="${safe(JSON.stringify({ points, weighted, seriesCount: fields.length }))}"></canvas>${legend}`
      : `<p class="muted">${empty}</p>`;
    return `<figure class="panel stack"><figcaption><h2>${title}</h2>${showMeasure ? `<p class="muted">${safe(loadLabels[item.load.kind])}${item.unilateral ? " · на сторону" : ""}</p>` : ""}</figcaption>${content}</figure>`;
  }

  function drawProgressChart() {
    for (const canvas of screen.querySelectorAll("[data-progress-chart]")) drawChart(canvas);
  }

  function drawChart(canvas) {
    const context = canvas.getContext("2d");
    if (!context) return;

    const { points, weighted, seriesCount } = JSON.parse(canvas.dataset.progressChart);
    const { clientWidth: width, clientHeight: height } = canvas;
    const scale = window.devicePixelRatio || 1;
    canvas.width = width * scale;
    canvas.height = height * scale;
    context.setTransform(scale, 0, 0, scale, 0, 0);

    const colors = getComputedStyle(canvas);
    const maxValue = points.reduce((max, point) => Math.max(max, ...point.values), 0);
    const rawStep = Math.max(maxValue, 1) / 4;
    const magnitude = 10 ** Math.floor(Math.log10(rawStep));
    const niceStep = [1, 2, 2.5, 5, 10].find(value => value >= rawStep / magnitude) * magnitude;
    const step = weighted ? niceStep : Math.max(1, Math.ceil(niceStep));
    const gridSteps = Math.ceil(Math.max(maxValue, 1) / step);
    const maxTick = gridSteps * step;
    const top = 12;
    const bottom = height - 23;
    context.font = "12px system-ui, sans-serif";
    const left = Math.ceil(context.measureText(numberText(maxTick)).width) + 10;
    const right = width - 6;
    const first = points[0].date;
    const last = points.at(-1).date;
    const startDay = Date.parse(first);
    const span = Date.parse(last) - startDay;
    const position = index => span ? (Date.parse(points[index].date) - startDay) / span
      : index / (points.length - 1 || 1);
    const x = index => points.length === 1 ? (left + right) / 2 : left + position(index) * (right - left);
    const y = value => bottom - value * (bottom - top) / maxTick;

    context.fillStyle = colors.getPropertyValue("--muted");
    context.textAlign = "right";
    context.textBaseline = "middle";
    for (let i = 0; i <= gridSteps; i++) {
      const value = i * step;
      context.fillText(numberText(value), left - 8, y(value));
      context.beginPath();
      context.strokeStyle = colors.getPropertyValue("--line");
      context.moveTo(left, y(value));
      context.lineTo(right, y(value));
      context.stroke();
    }
    context.textBaseline = "bottom";
    const dateLength = first.slice(0, 4) === last.slice(0, 4) ? 5 : 10;
    if (first === last) {
      context.textAlign = "center";
      context.fillText(sheetDate(first).slice(0, dateLength), (left + right) / 2, height);
    } else {
      context.textAlign = "left";
      context.fillText(sheetDate(first).slice(0, dateLength), left, height);
      context.textAlign = "right";
      context.fillText(sheetDate(last).slice(0, dateLength), right, height);
    }

    const radius = points.length > 30 ? 2 : 3.5;
    context.lineWidth = 2;
    for (let series = 0; series < seriesCount; series++) {
      const positions = points.flatMap(({ values }, i) =>
        Number.isFinite(values[series]) ? [{ x: x(i), y: y(values[series]) }] : []);
      if (!positions.length) continue;

      context.strokeStyle = colors.getPropertyValue(series === 0 ? "--green" : "--blue-ink");
      context.fillStyle = context.strokeStyle;
      context.setLineDash(series === 0 ? [] : [5, 3]);
      context.beginPath();
      context.moveTo(positions[0].x, positions[0].y);
      positions.slice(1).forEach(point => context.lineTo(point.x, point.y));
      context.stroke();
      positions.forEach(point => {
        context.beginPath();
        context.arc(point.x, point.y, radius, 0, 2 * Math.PI);
        context.fill();
      });
    }
  }

  function workoutFilters(selection, groupVariants = false) {
    const periods = [["week", "Эта неделя"], ["month", "Этот месяц"], ["year", "Этот год"], ["all", "Всё время"]];
    const resolved = resolvedWorkoutFilters(selection, groupVariants);
    const workouts = [["all", "Общее"], ...workoutFilterOptions(resolved.workoutIds)];
    return `<div class="stack">${workoutFilterRow("period", "Период", periods, selection.period)}
      ${usedPrograms().length > 1 || selection.collection !== "all" ? collectionFilters(selection.collection) : ""}
      ${resolved.workoutIds.length ? workoutFilterRow("program", "Тренировка", workouts, resolved.program) : ""}</div>`;
  }

  function workoutFilterOptions(ids) {
    return ids.map(id => [id, workoutPlans[id].shortTitle ?? workoutPlans[id].title]);
  }

  function workoutFilterRow(key, label, options, selected, style = "") {
    return `<div class="workout-filter-row ${style}" role="group" aria-label="${label}" data-workout-filter="${key}">
      ${options.map(([value, name]) => button(safe(name), "workout-filter", "",
        `data-id="${safe(value)}" aria-pressed="${selected === value}"`)).join("")}
      </div>`;
  }

  function collectionFilters(collection) {
    const active = model.activeProgram(state.programSelection);
    const options = [["all", "Все программы"], ["active", "Активная"], ...usedPrograms()
      .filter(program => program !== active).map(program => [program.id, program.title])];
    return workoutFilterRow("collection", "Программа", options, collection);
  }

  function resolvedWorkoutFilters(selection, groupVariants = false) {
    const collection = selection.collection === "active" ? model.activeProgram(state.programSelection).id : selection.collection;
    const used = usedPrograms();
    const training = trainingPrograms[collection] ?? (used.length === 1 ? used[0] : null);
    const ids = training?.workoutIds ?? [];
    const workoutIds = groupVariants ? [...new Set(ids.map(model.workoutFamily))] : ids;
    return { ...selection, collection, groupVariants, workoutIds, program: workoutIds.includes(selection.program) ? selection.program : "all" };
  }

  function analytics() {
    const selection = ui.workoutFilters.analytics;
    const periods = [["week", "Неделя"], ["month", "Месяц"], ["year", "Год"], ["all", "Всё время"]];
    const detail = analyticsWorkoutFilters();
    const workouts = workoutFilterOptions(detail.workoutIds);
    return `<div class="stack-lg">${head("Аналитика")}
      ${workoutFilterRow("period", "Период", periods, selection.period)}
      <div id="analytics-overview" aria-live="polite" aria-atomic="true">${analyticsOverview()}</div>
      ${usedPrograms().length > 1 ? collectionFilters(selection.collection) : ""}
      ${workoutFilterRow("program", "Тренировка", workouts, detail.program, "workout-variant-filters")}
      <div id="analytics-results" data-workout-filter-results aria-live="polite" aria-atomic="true">${timeChart(detail, "Распределение времени")}</div>
      </div>`;
  }

  function analyticsOverview() {
    const filters = resolvedWorkoutFilters({ ...ui.workoutFilters.analytics, program: "all" });
    return timeChart(filters, "Общее распределение времени");
  }

  function analyticsWorkoutFilters() {
    const filters = ui.workoutFilters.analytics;
    const resolved = resolvedWorkoutFilters({ ...filters, collection: filters.collection === "all" ? "active" : filters.collection });
    return { ...resolved, program: resolved.program === "all" ? resolved.workoutIds[0] : resolved.program };
  }

  function timeChart(filters, heading) {
    const { count, seconds, timeByPhase } = model.analyticsTotals(state.history, filters);
    const title = `<figcaption><h2>${heading}</h2></figcaption>`;
    const totals = `<dl class="summary"><div><dt>Тренировки</dt><dd>${count}</dd></div>
      <div><dt>Общее время</dt><dd>${duration(seconds)}</dd></div></dl>`;
    if (!seconds) {
      return `<figure class="panel stack">${title}
        <p class="muted">Диаграмма появится, когда в выбранных тренировках будет записано время.</p>${totals}</figure>`;
    }

    const phaseEntries = Object.entries(model.phaseLabels).filter(([phase]) => phase !== "other" || timeByPhase.other);
    const phases = phaseEntries.map(([phase, label]) => {
      const time = timeByPhase[phase];
      const share = 100 * time / seconds;
      return { phase, label, time, share, percent: Math.floor(share) };
    });
    const remainder = 100 - phases.reduce((total, item) => total + item.percent, 0);
    const byFraction = phases.slice().sort((a, b) => (b.share - b.percent) - (a.share - a.percent));
    for (const item of byFraction.slice(0, remainder)) item.percent++;

    return `<figure class="panel stack">${title}
      <div class="time-chart-bar" aria-hidden="true">
        ${phases.filter(({ time }) => time).map(({ phase, share }) =>
          `<span class="time-chart-${phase}" style="width:${share}%"></span>`).join("")}</div>
      <ul class="time-chart-legend">${phases.map(({ phase, label, time, percent }) =>
        `<li><span class="time-chart-${phase}" aria-hidden="true"></span><span>${label}</span>
          <strong>${duration(time)}</strong><span>${percent}%</span></li>`).join("")}</ul>${totals}</figure>`;
  }

  function selectWorkoutFilter(control) {
    const group = control.closest("[data-workout-filter]");
    const selection = ui.workoutFilters[ui.tab];
    selection[group.dataset.workoutFilter] = control.dataset.id;
    if (group.dataset.workoutFilter === "collection") {
      selection.program = "all";
      render(false);
      screen.querySelector('[data-workout-filter="collection"] [aria-pressed="true"]')?.focus();
      return;
    }
    for (const choice of group.querySelectorAll("button")) {
      choice.setAttribute("aria-pressed", String(choice === control));
    }
    const results = screen.querySelector("[data-workout-filter-results]");
    if (ui.tab === "diary") {
      results.innerHTML = diaryResults();
    } else {
      if (group.dataset.workoutFilter === "period") screen.querySelector("#analytics-overview").innerHTML = analyticsOverview();
      results.innerHTML = timeChart(analyticsWorkoutFilters(), "Распределение времени");
    }
  }

  function settings() {
    const storage = cloudView?.account && cloudView.ready ? "Резервная копия включает записи открытого аккаунта."
      : isMiniApp ? "Записи хранятся локально на этом устройстве."
      : "Записи хранятся в этом браузере отдельно от будущего дневника в Telegram.";
    const last = state.settings.lastExportAt;
    const lastBackup = last == null ? "Резервная копия ещё не создавалась."
      : `Последняя копия · ${new Intl.DateTimeFormat("ru-RU", { dateStyle: "medium", timeStyle: "short" }).format(last)}`;
    const restored = ui.pendingRestore;
    return `<div class="stack-lg">${head("Настройки", isMiniApp ? "" : "Локальный прототип")}
      ${cloudView ? `<section id="cloud-account" class="panel stack">${cloudAccount()}</section>` : ""}
      <section class="panel stack"><h2>Данные</h2>
      <p class="muted">${storage}</p>
      <p class="muted">${lastBackup}</p>
      ${button("Сохранить резервную копию (JSON)", "export-backup", "primary full")}
      ${button("Восстановить из JSON", "import-backup", "full")}
      <input id="backup-file" type="file" accept=".json,application/json" hidden>
      <p class="muted">${cloudView?.account ? "Из файла можно добавить записи или полностью заменить дневник. Замена синхронизируется на всех устройствах." : "Восстановление заменит текущий дневник и черновик содержимым файла."}</p>
      ${restored ? `<div class="stack">
        <p>В файле тренировок — ${restored.history.length}. ${restored.draft ? "В файле есть черновик." : ""}</p>
        <div class="row wrap">${button("Отмена", "cancel-restore")}
          ${cloudView?.account ? button("Добавить записи", "merge-restore", "primary grow") : ""}
          ${button("Заменить дневник", "apply-restore", "danger grow")}</div>
      </div>` : ""}
      ${button("Выгрузить результаты для Excel (CSV)", "export-csv", "full")}
      ${ui.backupMessage ? `<p class="${ui.backupError ? "notice" : "muted"}" role="status">${safe(ui.backupMessage)}</p>` : ""}
      </section></div>`;
  }

  function cloudAccount() {
    const view = cloudView;
    const title = "<h2>Облачный дневник</h2>";
    if (view.phase === "loading") return `${title}<p class="muted" role="status">Проверяем вход…</p>`;
    if (!view.account) return `${title}<form class="stack" data-cloud-sign-in>
      <label class="field">Почта<input type="email" name="email" autocomplete="username" autocapitalize="none" required></label>
      <label class="field">Пароль<input type="password" name="password" autocomplete="current-password" required></label>
      <button class="button primary full" ${view.authBusy ? "disabled" : ""}>Войти</button>
      <p class="muted" role="status">${safe(view.authMessage)}</p></form>`;
    const labels = {
      "other-tab": "Дневник открыт в другой вкладке этого браузера. Закрой её, чтобы продолжить здесь.",
      pending: "Ожидает синхронизации.", syncing: "Синхронизация…", synced: "Сохранено в облаке.",
      offline: "Нет интернета. Записи доступны на этом устройстве.",
      unavailable: "Не удалось подключиться к облаку. Локальная копия доступна.",
      storage: "Не удалось сохранить локальную копию.",
      conflict: "На двух устройствах изменились одни и те же записи или выбор программы. Выбери, какую версию сохранить."
    };
    const conflict = view.phase === "conflict" ? `<div class="stack">
      ${button("Сохранить версию с этого устройства", "cloud-keep-local", "primary full")}
      ${button("Сохранить облачную версию", "cloud-keep-cloud", "full")}</div>` : "";
    const local = view.ready && !view.transferred ? readState() : null;
    return `${title}<p>${safe(view.email)}</p><p class="muted" role="status">${safe(labels[view.phase])}</p>
      ${view.authMessage ? `<p class="notice" role="status">${safe(view.authMessage)}</p>` : ""}${conflict}
      ${local && (local.history.length || local.draft) ? button("Перенести записи с этого устройства", "cloud-transfer", "full") : ""}
      <div class="row wrap">${button("Синхронизировать", "cloud-retry", "compact")}
      ${button("Выйти", "cloud-sign-out", "compact", view.authBusy ? "disabled" : "")}</div>`;
  }

  function backupMessage(message, error = false) {
    ui.backupMessage = message;
    ui.backupError = error;
    if (ui.tab === "settings") render(false);
  }

  async function saveFile(file) {
    const share = { files: [file] };
    if (navigator.canShare?.(share)) {
      try {
        await navigator.share(share);
        return true;
      } catch (error) {
        if (error.name === "AbortError") return false;
      }
    }

    const url = URL.createObjectURL(file);
    const link = document.createElement("a");
    link.href = url;
    link.download = file.name;
    document.body.append(link);
    link.click();
    link.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    return true;
  }

  async function exportDiary(kind) {
    if (ui.backupBusy) return;
    ui.backupBusy = true;
    try {
      const now = Date.now();
      const day = new Intl.DateTimeFormat("sv-SE").format(now);
      const json = kind === "json";
      const contents = json ? backup.serialize(state, now) : backup.csv(state.history);
      const file = new File([contents], `training-journal-${day}.${kind}`,
        { type: json ? "application/json" : "text/csv;charset=utf-8" });
      if (!await saveFile(file)) return;
      if (json) {
        state.settings.lastExportAt = now;
        writeState(state);
      }
      backupMessage(json ? "Резервная копия JSON подготовлена." : "Таблица CSV подготовлена.");
    } catch {
      backupMessage("Не удалось сохранить файл. Попробуй ещё раз.", true);
    } finally {
      ui.backupBusy = false;
    }
  }

  async function readBackupFile(input) {
    const file = input.files[0];
    input.value = "";
    if (!file || ui.backupBusy) return;
    ui.backupBusy = true;
    ui.pendingRestore = null;
    try {
      const restored = backup.restore(await file.text());
      if (ui.tab !== "settings") return;
      ui.pendingRestore = restored;
      backupMessage("");
    } catch (error) {
      backupMessage(`${error.message} Текущий дневник сохранён.`, true);
    } finally {
      ui.backupBusy = false;
    }
  }

  function applyRestore(add = false, transfer = false) {
    const incoming = transfer ? readState() : ui.pendingRestore;
    const restored = add && incoming ? cloud.combineBackup(state, incoming) : incoming && {
      ...incoming, programSelection: incoming.programSelection ?? state.programSelection
    };
    if (!restored) return;
    if (!writeState(restored, storageMessage, transfer)) {
      backupMessage("Не удалось записать копию в хранилище. Текущий дневник сохранён.", true);
      return;
    }
    Object.assign(state, restored);
    ui.pendingRestore = null;
    ui.historyId = null;
    ui.roundSettings = false;
    const skipped = add && incoming.draft && !cloud.same(incoming.draft, restored.draft);
    backupMessage(`${add ? "Записи добавлены." : "Дневник восстановлен."} Тренировок — ${restored.history.length}.${skipped ? " Черновик из копии пропущен, поскольку в дневнике уже есть этот сеанс или другой черновик." : restored.draft ? " Черновик доступен на вкладке «Тренировка»." : ""}`);
  }

  function liveScreen(w) {
    if (w.stage === "rating") return note("assessmentDraft.note", w.assessmentDraft.note, "Комментарий о тренировке");
    const content = { warmup, lifting, cooldown: recovery, review: w => review(w, true) };
    const stages = model.stagesFor(w);
    const currentStage = stages.indexOf(w.stage);
    const loggingFree = w.freeLog && w.stage === "lifting";
    return `<div class="stack-lg ${w.stage === "lifting" && !w.freeLog && !w.showExerciseList ? "lifting-flow" : ""}"><div class="screenbar">
      <span class="pill ${workoutTheme(workoutPlans[w.programId]) === "b" ? "b" : ""}">${safe(w.title)}</span>
      ${button("К тренировкам", "leave", "ghost compact")}</div>
      ${loggingFree ? "" : `<div class="steps" aria-label="Этап ${currentStage + 1} из ${stages.length}">
      ${stages.map((_, i) => `<i class="${i <= currentStage ? "on" : ""}"></i>`).join("")}</div>`}
      ${errorBox()}${loggingFree ? freeExercise(w) : content[w.stage](w)}</div>`;
  }

  function footer(w) {
    if (ui.tab === "workout" && ui.workoutView === "blocked") {
      return `<div class="actions">${button("На главный экран", "leave", "primary")}</div>`;
    }
    if (ui.workoutView !== "live" || ui.tab !== "workout" || !w) {
      return `<nav aria-label="Разделы">${tabs.map(([id, title, symbol]) =>
        `<button type="button" data-tab="${id}" ${ui.tab === id ? 'aria-current="page"' : ""}><span class="tab-mark" aria-hidden="true">${symbol}</span>${title}</button>`).join("")}</nav>`;
    }
    if (w.freeLog && w.stage === "lifting") return `<div class="actions">
      ${button("Записать и дальше", "record-free", "primary")}${button("Завершить", "finish-free")}</div>`;
    if (w.stage === "lifting" && w.showExerciseList && !w.rest) {
      return `<div class="actions">${button("К упражнению", "picker-close", "primary")}</div>`;
    }
    let action = { warmup: ["Начать силовую часть", "start-lifting"], lifting: ["Завершить", "finish-strength"],
      rating: ["Далее", "next"], cooldown: ["К итогу", "next"],
      review: ["Сохранить тренировку", "save"] }[w.stage];
    const row = w.stage === "lifting" ? model.currentSet(w) : null;
    const isCircuit = row?.round !== null && row?.round !== undefined;
    const more = model.nextPending(w);
    if (w.stage === "warmup" && w.strength.intervals.length) action = ["К силовой части", "start-lifting"];
    if (w.stage === "lifting" && w.rest) action = ["Следующий круг", "end-rest"];
    else if (isCircuit && row.status !== "skipped" && (more || w.currentId)) {
      action = [row.status === "completed" ? "Сохранить правку" : "Записать и дальше", "record-circuit"];
    } else if (row && !isCircuit && row.status !== "skipped" && (more || w.currentId)) {
      action = ["Записать и дальше", "record-straight"];
    }
    return `<div class="actions">${button(...action, "primary")}
      ${row && !w.rest && more && action[1] !== "finish-strength" ? button("Завершить", "finish-strength", "compact", 'aria-label="Завершить силовую часть"') : ""}
      </div>`;
  }

  function render(scroll = true) {
    if ((cloudView?.account && !cloudView.ready) || cloudView?.phase === "loading") {
      document.querySelector(".app").classList.remove("is-lifting");
      screen.innerHTML = `<section id="cloud-account" class="panel stack">${cloudAccount()}</section>`;
      dock.replaceChildren();
      return;
    }
    const workout = ui.workoutView === "blocked" ? blockedWorkout : home;
    const pages = { workout, diary, progress, analytics, program, settings };
    const w = ui.workoutView === "live" && ui.tab === "workout" ? state.draft : null;
    document.querySelector(".app").classList.toggle("is-lifting", Boolean(w?.stage === "lifting" && !w.freeLog && !w.showExerciseList));
    screen.innerHTML = w ? liveScreen(w) : pages[ui.tab]();
    dock.innerHTML = footer(state.draft);
    if (ui.tab === "progress") drawProgressChart();
    if (scroll) window.scrollTo(0, 0);
  }

  function openTab(tab) {
    if (tab !== ui.tab && ui.workoutFilters[ui.tab]) ui.workoutFilters[ui.tab] = defaultWorkoutFilters(ui.tab);
    if (tab !== "settings") ui.pendingRestore = null;
    ui.tab = tab;
    ui.workoutView = "home";
    ui.historyId = null;
    ui.confirmHistoryDelete = false;
    if (tab === "program") {
      ui.viewedProgramId = null;
      ui.viewedWorkoutId = null;
    }
    ui.error = "";
    render();
  }

  function startWorkout(programId) {
    if (programId !== "free" && !model.activeProgram(state.programSelection).workoutIds.includes(programId)) return;
    if (state.draft) {
      ui.workoutView = "blocked";
    } else {
      state.draft = model.newWorkout(programId, state.history);
      ui.workoutView = "live";
      ui.roundSettings = false;
      persist();
    }
    render();
  }

  function advance(w, row) {
    const pending = model.nextPending(w, row);
    w.currentId = pending?.id ?? null;
    if (row.round !== null && pending?.blockId === row.blockId && pending.round > row.round) {
      w.rest = { afterRound: row.round, startedAt: Date.now() };
    }
  }

  function finishStrength(w) {
    const pending = w.sets.filter(row => row.kind === "work" && row.status === "pending").length;
    if (pending && !window.confirm(`Осталось незаписанных рабочих подходов: ${pending}. Завершить силовую часть?`)) return;
    model.stopStrength(w);
    w.rest = null;
    w.stage = "rating";
  }

  function validatePhase(phase, name) {
    if (phase.status === "done" && !validMinutes(phase.durationMinutes)) {
      return `Укажи длительность ${name} от 1 до 999 минут.`;
    }
    return "";
  }

  function validMinutes(minutes) {
    return Number.isInteger(minutes) && minutes > 0 && minutes <= 999;
  }

  function showImage(title, src, alt) {
    const image = new Image();
    image.className = "technical-card";
    image.alt = alt;
    image.src = src;
    openTechnique(title, image);
  }

  function openTechnique(title, content) {
    document.querySelector("#technique-title").textContent = title;
    document.querySelector("#technique-content").replaceChildren(content);
    technique.showModal();
    technique.scrollTop = 0;
  }

  function showTechnique(id) {
    const media = exercises[id];
    showImage(media.title, media.detail, `Подробная техника упражнения «${media.title}»`);
  }

  function showOverview(id) {
    const plan = workoutPlans[id];
    if (plan?.overview) {
      const title = `Общая памятка · ${plan.title}`;
      showImage(title, plan.overview, title);
    } else if (plan?.variant === "minimal") {
      const content = document.createElement("div");
      content.className = "minimal-overview stack";
      content.dataset.theme = plan.theme;
      content.innerHTML = `<p class="minimal-overview-focus">${safe(plan.focus)}</p>
        <p class="muted">Выполни все подходы одного упражнения, затем переходи к следующему.</p>
        <ol>${plan.blocks.flatMap(block => block.exerciseIds.map(exerciseId => {
          const item = model.exercisePlan(plan, exerciseId);
          return `<li><div class="minimal-overview-exercise">
            ${art(exercises[exerciseId], 84, 66)}
            <div><h3>${safe(item.title)}</h3><p>${safe(exerciseSchedule(item, plan.prescriptions?.[exerciseId]?.rest))}</p></div>
          </div></li>`;
        })).join("")}</ol>`;
      openTechnique(`Общая памятка · ${plan.shortTitle ?? plan.title}`, content);
    }
  }

  function handleProgramAction(action, id) {
    if (ui.tab !== "program") return;
    if (action === "show-program") {
      ui.viewedWorkoutId = id;
      render(false);
      screen.querySelector('[data-action="show-program"][aria-pressed="true"]')?.focus();
      return;
    }
    if (action === "activate-program") {
      const programSelection = model.selectProgram(state.programSelection, id);
      if (!writeState({ ...state, programSelection }, "Не удалось сохранить выбор программы.")) return;
      state.programSelection = programSelection;
    }
    if (action === "program-analytics") {
      openTab("analytics");
      ui.workoutFilters.analytics = { ...defaultWorkoutFilters("analytics"), period: "all",
        collection: id === model.activeProgram(state.programSelection).id ? "active" : id };
      render(false);
      return;
    }
    ui.viewedProgramId = action === "view-program" ? id : null;
    ui.viewedWorkoutId = null;
    render();
  }

  function deleteSavedWorkout() {
    if (ui.tab !== "diary" || !ui.confirmHistoryDelete) return;
    const history = state.history.filter(workout => workout.id !== ui.historyId);
    if (history.length === state.history.length) return;
    if (!writeState({ ...state, history }, "Не удалось удалить тренировку. Запись сохранена.")) return;
    state.history = history;
    ui.historyId = null;
    ui.confirmHistoryDelete = false;
    render();
  }

  function workoutById(id) {
    return state.draft?.id === id ? state.draft : state.history.find(workout => workout.id === id);
  }

  function selectStraightSet(rowElement) {
    const w = state.draft;
    if (!w || !rowElement?.querySelector(".set-select")) return;
    w.currentId = rowElement.dataset.setRow;
    for (const row of screen.querySelectorAll("[data-set-row]")) {
      const active = row === rowElement;
      row.classList.toggle("current", active);
      row.querySelector(".set-select")?.setAttribute("aria-pressed", String(active));
    }
    dock.innerHTML = footer(w);
    persist();
  }

  function revealCurrentSet(w) {
    if (!w.currentId) return;
    const row = [...screen.querySelectorAll("[data-set-row]")].find(candidate => candidate.dataset.setRow === w.currentId);
    if (row && (row.getBoundingClientRect().top < 8 || row.getBoundingClientRect().bottom > dock.getBoundingClientRect().top)) {
      row.scrollIntoView({ block: "center" });
    }
  }

  function handleAction(action, id) {
    ui.error = "";
    if (action === "start") {
      if (ui.tab === "workout" && ui.workoutView === "home") startWorkout(id);
      return;
    }
    if (action === "leave") {
      openTab("workout");
      return;
    }

    const w = state.draft;
    if (action === "resume" && w) {
      ui.workoutView = "live";
      render();
      if (w.stage === "lifting") revealCurrentSet(w);
      return;
    }
    const originalExerciseId = w && model.currentSet(w)?.exerciseId;
    if (action === "delete-draft" && w) {
      if (!window.confirm("Удалить черновик тренировки? Восстановить его не получится.")) return;
      state.draft = null;
      ui.workoutView = "home";
      ui.roundSettings = false;
    } else if (action === "reset-strength-time") {
      const selected = workoutById(id);
      if (selected) {
        selected.strength.manualSeconds = null;
        selected.updatedAt = Date.now();
      }
    } else if (action === "history-open" || action === "history-back") {
      ui.historyId = action === "history-open" ? id : null;
      ui.confirmHistoryDelete = false;
    }
    else if (w && ui.workoutView === "live") {
      const active = model.currentSet(w);
      const block = w.blocks.find(block => block.id === active?.blockId);
      if (action === "start-lifting") {
        if (w.warmup.status === "custom" && (!w.warmup.activity.trim() || !validMinutes(w.warmup.durationMinutes))) {
          ui.error = "Укажи вид разминки и длительность от 1 до 999 минут.";
        } else {
          if (!w.strength.intervals.length) model.startStrength(w);
          w.stage = "lifting";
        }
      } else if (action === "edit-stage" && model.stagesFor(w).includes(id)) {
        w.stage = id;
        if (w.freeLog && id === "lifting") w.freeLog.draftStartedAt ??= Date.now();
      } else if (w.freeLog && w.stage === "lifting" && action === "record-free") ui.error = model.recordFreeExercise(w);
      else if (w.freeLog && w.stage === "lifting" && action === "finish-free") {
        ui.error = model.finishFreeExercises(w);
        if (!ui.error) w.stage = "rating";
      }
      else if (action === "resume-timer") model.startStrength(w);
      else if (action === "finish-strength") finishStrength(w);
      else if (action === "end-rest") w.rest = null;
      else if (action === "picker") w.showExerciseList = true;
      else if (action === "picker-close") w.showExerciseList = false;
      else if (action === "select-set") {
        const row = [...screen.querySelectorAll("[data-set-row]")].find(candidate => candidate.dataset.setRow === id);
        selectStraightSet(row);
        return;
      }
      else if (action === "pick-exercise") {
        const rows = model.orderedSets(w).filter(row => row.exerciseId === id);
        if (!rows.length) {
          const owner = w.blocks.find(block => block.exerciseIds.includes(id));
          const row = model.makeSet(w, owner.id, id, owner.rounds ? 1 : null);
          w.sets.push(row);
          rows.push(row);
        }
        w.currentId = (rows.find(row => row.status === "pending" && row.kind === "work") ?? rows.at(-1)).id;
        w.showExerciseList = false;
      } else if (action === "move-up" || action === "move-down") {
        const siblings = w.blocks.find(block => block.exerciseIds.includes(id))?.exerciseIds;
        const at = siblings.indexOf(id);
        const to = at + (action === "move-up" ? -1 : 1);
        if (to >= 0 && to < siblings.length) [siblings[at], siblings[to]] = [siblings[to], siblings[at]];
      } else if (action === "record-set" || action === "record-circuit" || action === "record-straight") {
        const target = action === "record-set" ? w.sets.find(row => row.id === id) : active;
        ui.error = model.recordSet(w, target);
        if (!ui.error && action !== "record-set") advance(w, target);
      } else if (action === "add-set" || action === "add-warmup") {
        const kind = action === "add-warmup" ? "warmup" : "work";
        if (kind === "work" || model.canLogWarmup(w, active.exerciseId)) {
          const added = model.makeSet(w, block.id, active.exerciseId, kind === "warmup" ? active.round : null, kind);
          const pending = w.sets.some(row => row.exerciseId === active.exerciseId && model.isPending(w, row));
          w.sets.push(added);
          w.currentId = block.mode === "straight" && (kind === "warmup" || !pending) ? added.id : active.id;
        }
      } else if (action === "remove-set") {
        const target = w.sets.find(row => row.id === id);
        if (target.status !== "completed" || window.confirm("Убрать уже записанный подход из черновика?")) {
          const alternative = model.nextPending(w, target);
          w.sets = w.sets.filter(row => row.id !== id);
          if (w.currentId === id || active.id === id) w.currentId = alternative?.id ?? null;
        }
      } else if (action === "skip-exercise") {
        model.recordSkip(w, active.exerciseId);
        advance(w, active);
      } else if (action === "round-settings") ui.roundSettings = !ui.roundSettings;
      else if (action === "round-less" || action === "round-more") {
        const count = block.rounds + (action === "round-less" ? -1 : 1);
        if (model.changeRounds(w, block, count) !== null) ui.error = "Выбери от 1 до 6 кругов, сохранив уже записанные.";
      } else if (action === "next" && w.stage === "rating") {
        if (w.assessment) w.assessment.note = w.assessmentDraft.note;
        w.stage = w.freeLog ? "review" : "cooldown";
      } else if (action === "next" && w.stage === "cooldown") {
        ui.error = validatePhase(w.cooldown, "заминки") || validatePhase(w.stretch, "растяжки");
        if (!ui.error) w.stage = "review";
      } else if (action === "save") {
        const timeForm = screen.querySelector("details[open] [data-strength-time]");
        if (timeForm && !updateStrengthTime(w, timeForm)) return;
        model.stopStrength(w);
        w.completedAt = Date.now();
        w.updatedAt = w.completedAt;
        state.history.push(w);
        state.draft = null;
        ui.workoutView = "home";
        ui.tab = "diary";
        ui.historyId = w.id;
      }
    }
    persist();
    const sameExercise = w && model.currentSet(w)?.exerciseId === originalExerciseId;
    const locallyUpdated = ["round-settings", "round-less", "round-more", "add-set", "add-warmup",
      "move-up", "move-down", "remove-set", "resume-timer", "reset-strength-time"].includes(action)
      || (action === "record-straight" && sameExercise);
    render(!locallyUpdated);
    if (!ui.error && ui.workoutView === "live" && w?.stage === "lifting" &&
      ((action === "record-straight" && sameExercise) ||
        (action === "add-warmup" && !model.currentSet(w)?.round))) {
      revealCurrentSet(w);
    }
    if (ui.error) screen.querySelector("[role=alert]")?.scrollIntoView({ block: "nearest" });
  }

  function bindInput(input) {
    const path = input.dataset.path;
    const parts = path.split(".");
    const key = parts.pop();
    const target = parts.reduce((value, part) => value[part], state.draft);
    const typed = input.type === "number" ? (Number.isNaN(input.valueAsNumber) ? null : input.valueAsNumber) : input.value;
    target[key] = typed;
    if (path === "warmup.status") {
      if (typed === "rowing") { target.activity = "Гребля"; target.durationMinutes = 5; }
      else if (target.activity === "Гребля") { target.activity = ""; target.durationMinutes = 0; }
    }
    persist();
  }

  document.addEventListener("click", event => {
    const trigger = event.target.closest("[data-tab], [data-action]");
    if (!trigger || trigger.disabled) return;
    const { tab, action, id } = trigger.dataset;
    if (tab) { event.preventDefault(); openTab(tab); }
    else if (action === "export-backup" || action === "export-csv") exportDiary(action === "export-backup" ? "json" : "csv");
    else if (action === "import-backup") {
      if (!ui.backupBusy) screen.querySelector("#backup-file").click();
    }
    else if (action === "apply-restore" || action === "merge-restore") applyRestore(action === "merge-restore");
    else if (action === "cloud-transfer") applyRestore(true, true);
    else if (action === "cloud-retry") cloud.retry();
    else if (action === "cloud-keep-local" || action === "cloud-keep-cloud") cloud.resolve(action === "cloud-keep-cloud" ? "cloud" : "local");
    else if (action === "cloud-sign-out") {
      if (!cloudView.pending || window.confirm("На этом устройстве остались несинхронизированные записи. Они будут доступны после повторного входа здесь. Выйти?")) cloud.signOut();
    }
    else if (action === "cancel-restore") {
      ui.pendingRestore = null;
      backupMessage("Восстановление отменено.");
    }
    else if (action === "workout-filter") selectWorkoutFilter(trigger);
    else if (["show-program", "view-program", "view-active-program", "activate-program", "program-analytics"].includes(action)) handleProgramAction(action, id);
    else if (action === "technique") showTechnique(id);
    else if (action === "overview") showOverview(id);
    else if (action === "request-history-delete" || action === "cancel-history-delete") {
      ui.confirmHistoryDelete = action === "request-history-delete";
      render(false);
      const nextAction = ui.confirmHistoryDelete ? "cancel-history-delete" : "request-history-delete";
      screen.querySelector(`[data-action="${nextAction}"]`)?.focus();
    }
    else if (action === "confirm-history-delete") deleteSavedWorkout();
    else handleAction(action, id);
  });
  screen.addEventListener("input", event => {
    const input = event.target;
    if (input.dataset.path && input.type !== "radio") bindInput(input);
  });
  screen.addEventListener("focusin", event => {
    if (event.target.matches("input[data-path^='sets.']")) {
      const row = event.target.closest("[data-set-row]");
      if (row && row.dataset.setRow !== model.currentSet(state.draft)?.id) selectStraightSet(row);
    }
  });
  screen.addEventListener("submit", event => {
    if (event.target.matches("[data-cloud-sign-in]")) {
      event.preventDefault();
      const { email, password } = event.target.elements;
      cloud.signIn(email.value.trim(), password.value);
      return;
    }
    const id = event.target.dataset.strengthTime;
    if (!id) return;
    event.preventDefault();
    const w = workoutById(id);
    if (!w || !updateStrengthTime(w, event.target)) return;
    persist();
    render(false);
  });
  screen.addEventListener("focusout", event => {
    if (event.target.matches("[data-path], [data-strength-time] input") && cloudView?.phase === "pending") cloud.retry();
  });
  screen.addEventListener("change", event => {
    const input = event.target;
    if (input.id === "progress-exercise") { ui.progressId = input.value; render(false); }
    else if (input.id === "backup-file") readBackupFile(input);
    else if (input.id === "free-exercise-type") {
      state.draft.freeLog.draftType = input.value;
      persist();
    }
    else if (input.dataset.path && input.type === "radio") {
      bindInput(input);
      render(false);
    }
  });
  window.addEventListener("resize", drawProgressChart);
  setInterval(() => {
    const w = state.draft;
    if (!w || ui.workoutView !== "live") return;
    const timer = document.querySelector("#strength-clock");
    const rest = document.querySelector("#rest-clock");
    if (timer) timer.value = clock(model.strengthSeconds(w));
    if (rest && w.rest) rest.value = clock(Math.max(0, Math.floor((Date.now() - w.rest.startedAt) / 1000)));
  }, 1000);
  cloud = globalThis.TrainingCloud?.start({ update: updateCloud, canApply: (local, merged) =>
    cloud.same(local.draft, merged.draft) || !document.activeElement?.matches("[data-path], [data-strength-time] input") });
  if (cloud) cloudView = { phase: "loading" };
  render();
  if (state.draft?.stage === "lifting") revealCurrentSet(state.draft);
})();
