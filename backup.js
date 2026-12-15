(() => {
  const model = globalThis.WorkoutModel;
  const { exercises, programs, loadLabels } = globalThis.TrainingCatalog;
  const format = "training-journal";
  const corrupt = "В файле есть некорректные данные дневника.";
  const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
  const text = value => typeof value === "string";
  const identifier = value => text(value) && /^[a-zA-Z0-9._:-]{1,100}$/.test(value);
  const integer = (value, min, max = Number.MAX_SAFE_INTEGER) =>
    Number.isInteger(value) && value >= min && value <= max;
  const timestamp = value => integer(value, 0, 8_640_000_000_000_000);
  const nullable = (value, check) => value === null || check(value);
  const unique = values => new Set(values).size === values.length;
  const bool = value => typeof value === "boolean";

  function requireData(valid) {
    if (!valid) throw new Error(corrupt);
  }

  function validDate(value) {
    return text(value) && /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value))
      && new Date(value).toISOString().slice(0, 10) === value;
  }

  function validActivity(value, statuses) {
    return object(value) && statuses.includes(value.status) && text(value.note)
      && nullable(value.durationMinutes, Number.isFinite);
  }

  function validRating(value, draft = false) {
    const rating = number => (draft && number === null) || integer(number, 1, 5);
    return object(value) && rating(value.difficulty) && rating(value.wellbeing) && text(value.note);
  }

  function validResult(value, item) {
    if (!object(value)) return false;
    const weight = model.numericLoads.includes(item.load.kind)
      ? Number.isFinite(value.kg) && value.kg >= 0 && value.kg <= 1000 : value.kg === null;
    const reps = item.unilateral ? integer(value.left, 0, 999) && integer(value.right, 0, 999)
      && value.left + value.right > 0 : integer(value.reps, 1, 999);
    return weight && reps;
  }

  function validateSession(session, draft) {
    requireData(object(session) && identifier(session.id) && text(session.title) && validDate(session.date)
      && timestamp(session.createdAt) && timestamp(session.updatedAt)
      && (draft ? session.completedAt === null : timestamp(session.completedAt))
      && text(session.programId) && (Object.hasOwn(programs, session.programId) || session.programId === "free")
      && integer(session.programRevision, 1));

    requireData(validActivity(session.warmup, ["rowing", "custom", "skipped"]) && text(session.warmup.activity)
      && validActivity(session.cooldown, [null, "done", "skipped"])
      && validActivity(session.stretch, [null, "done", "skipped"])
      && nullable(session.assessment, validRating) && validRating(session.assessmentDraft, true));

    const strength = session.strength;
    requireData(object(strength) && nullable(strength.manualSeconds, value => integer(value, 0, 86400))
      && Array.isArray(strength.intervals));
    for (const [index, interval] of strength.intervals.entries()) {
      requireData(object(interval) && timestamp(interval.startedAt));
      requireData(interval.finishedAt === null ? draft && index === strength.intervals.length - 1
        : timestamp(interval.finishedAt) && interval.finishedAt >= interval.startedAt);
    }

    requireData(object(session.items) && Array.isArray(session.blocks) && Array.isArray(session.sets));
    const owners = new Map();
    const blockIds = new Set();
    for (const block of session.blocks) {
      requireData(object(block) && identifier(block.id) && !blockIds.has(block.id) && text(block.title)
        && (block.mode === "straight" ? block.rounds === null
          : block.mode === "triset" && integer(block.rounds, 1, 6))
        && Array.isArray(block.exerciseIds) && block.exerciseIds.length > 0);
      blockIds.add(block.id);
      for (const id of block.exerciseIds) {
        requireData(identifier(id) && Object.hasOwn(exercises, id) && !owners.has(id) && Object.hasOwn(session.items, id));
        owners.set(id, block);
        const item = session.items[id];
        requireData(object(item) && item.exerciseId === id && text(item.title) && bool(item.unilateral)
          && integer(item.plannedSets, 1, 999) && object(item.reps)
          && integer(item.reps.min, 1, 999) && integer(item.reps.max, item.reps.min, 999)
          && object(item.load) && Object.hasOwn(loadLabels, item.load.kind)
          && nullable(item.load.implementsCount, value => integer(value, 1, 20))
          && ["minKg", "maxKg"].every(key => nullable(item.load[key], Number.isFinite))
          && Array.isArray(item.previous) && item.previous.every(value => validResult(value, item)));
      }
    }
    requireData(Object.keys(session.items).length === owners.size && (session.programId === "free" || owners.size > 0));

    const setIds = new Set();
    const sequences = new Set();
    for (const set of session.sets) {
      requireData(object(set) && identifier(set.id) && !setIds.has(set.id)
        && ["work", "warmup"].includes(set.kind) && ["pending", "completed", "skipped"].includes(set.status)
        && object(set.fields) && ["kg", "reps", "left", "right"].every(key => nullable(set.fields[key], Number.isFinite)));
      const owner = owners.get(set.exerciseId);
      requireData(owner && set.blockId === owner.id
        && (owner.mode === "straight" ? set.round === null : integer(set.round, 1, owner.rounds)));
      requireData(set.status === "pending" ? set.sequence === null
        : integer(set.sequence, 1) && !sequences.has(set.sequence));
      requireData(set.status === "completed" ? validResult(set.result, session.items[set.exerciseId]) : set.result === null);
      setIds.add(set.id);
      sequences.add(set.sequence);
    }

    requireData(nullable(session.currentId, identifier) && nullable(session.rest, rest =>
      object(rest) && integer(rest.afterRound, 1, 6) && timestamp(rest.startedAt))
      && (session.showExerciseList === undefined || bool(session.showExerciseList))
      && [...model.stagesFor(session), "stretch"].includes(session.stage));
    if (session.freeLog !== undefined) {
      const log = session.freeLog;
      requireData(session.programId === "free" && object(log) && text(log.draftNote) && Array.isArray(log.entries)
        && (log.draftTitle === undefined || text(log.draftTitle))
        && (log.draftType === undefined || Object.hasOwn(model.phaseLabels, log.draftType))
        && (log.draftStartedAt === undefined || nullable(log.draftStartedAt, timestamp))
        && log.entries.every(entry => object(entry) && identifier(entry.id) && text(entry.note) && (
          (entry.title === undefined && entry.type === undefined && entry.seconds === undefined)
          || (text(entry.title) && Boolean(entry.title.trim()) && Object.hasOwn(model.phaseLabels, entry.type)
            && integer(entry.seconds, 0))))
        && unique(log.entries.map(entry => entry.id)));
    }
  }

  function serialize(state, now = Date.now()) {
    return JSON.stringify({
      format, schemaVersion: 1, exportedAt: now,
      data: { sessions: state.history, draft: state.draft, settings: { lastExportAt: now },
        ...(state.programSelection ? { programSelection: state.programSelection } : {}) }
    }, null, 2);
  }

  function restore(contents) {
    let file;
    try {
      file = JSON.parse(contents.replace(/^\uFEFF/, ""));
    } catch {
      throw new Error("Не удалось прочитать JSON. Выбери файл резервной копии дневника.");
    }
    if (!object(file) || file.format !== format) throw new Error("Этот файл не является резервной копией дневника.");
    if (file.schemaVersion !== 1) throw new Error("Эта версия файла пока не поддерживается приложением.");
    const data = file.data;
    requireData(timestamp(file.exportedAt) && object(data) && Array.isArray(data.sessions) && Object.hasOwn(data, "draft")
      && object(data.settings) && nullable(data.settings.lastExportAt, timestamp));
    const selection = data.programSelection;
    requireData(selection === undefined || (object(selection) && identifier(selection.activeId)
      && Array.isArray(selection.usedIds) && selection.usedIds.every(identifier)
      && unique(selection.usedIds) && selection.usedIds.includes(selection.activeId)));
    for (const session of data.sessions) validateSession(session, false);
    if (data.draft !== null) validateSession(data.draft, true);
    const ids = data.sessions.map(session => session.id);
    if (data.draft) ids.push(data.draft.id);
    requireData(unique(ids));
    return {
      schemaVersion: 1, history: data.sessions,
      draft: data.draft ? model.restoreDraft(data.draft) : null,
      settings: { lastExportAt: data.settings.lastExportAt },
      ...(selection ? { programSelection: { activeId: selection.activeId, usedIds: selection.usedIds.slice().sort() } } : {})
    };
  }

  function csvCell(value) {
    if (typeof value === "number") return String(value).replace(".", ",");
    const raw = String(value ?? "");
    const literal = /^\s*[=+\-@＝＋－＠]|^[\t\r\n]/u.test(raw) ? "'" + raw : raw;
    return '"' + literal.replaceAll('"', '""') + '"';
  }

  function csv(history) {
    const rows = [[
      "ID тренировки", "Дата", "Тренировка", "Тип записи", "Упражнение", "Номер записи", "Круг",
      "Способ учёта нагрузки", "Вес, кг", "Число снарядов", "Повторы", "Левая сторона", "Правая сторона",
      "Комментарий к упражнению", "Разминка, с", "Силовая часть, с", "Заминка, с", "Растяжка, с", "Всего, с",
      "Сложность", "Самочувствие", "Комментарий к тренировке", "Комментарий к разминке",
      "Комментарий к заминке", "Комментарий к растяжке", "Тип свободного упражнения", "Время упражнения, с", "Другое, с"
    ]];
    for (const w of history) {
      const time = model.summary(w);
      const common = [w.id, w.date, w.title];
      const totals = [time.warmup, time.strength, time.cooldown, time.stretch, time.total,
        w.assessment?.difficulty, w.assessment?.wellbeing, model.workoutComment(w), w.warmup.note, w.cooldown.note, w.stretch.note];
      const entries = w.sets.filter(set => set.status === "completed").sort((a, b) => a.sequence - b.sequence);
      for (const set of entries) {
        const item = w.items[set.exerciseId];
        const { kg, reps, left, right } = set.result;
        rows.push([...common, set.kind === "warmup" ? "Разминочный подход" : "Рабочий подход",
          item.title, set.sequence, set.round, loadLabels[item.load.kind], kg, item.load.implementsCount,
          reps, left, right, "", ...totals, "", "", time.other]);
      }
      const freeExercises = model.freeExercises(w);
      freeExercises.forEach((entry, i) => rows.push([...common, "Свободное упражнение", entry.title ?? `Упражнение ${i + 1}`,
        i + 1, "", "", "", "", "", "", "", entry.note, ...totals, model.phaseLabels[entry.type], entry.seconds, time.other]));
      if (!entries.length && !freeExercises.length) rows.push([...common, "Тренировка", ...Array(10).fill(""), ...totals, "", "", time.other]);
    }
    return "\uFEFF" + rows.map(row => row.map(csvCell).join(";")).join("\r\n") + "\r\n";
  }

  globalThis.TrainingBackup = { serialize, restore, csv };
})();
