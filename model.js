(() => {
  const { exercises, programs: workoutPlans, trainingPrograms, defaultProgramId } = globalThis.TrainingCatalog;
  const stages = ["warmup", "lifting", "rating", "cooldown", "review"];
  const freeStages = ["lifting", "rating", "review"];
  const numericLoads = ["machine_extra", "machine_stack", "per_dumbbell", "total"];
  const phaseLabels = { warmup: "Разминка", strength: "Силовая часть", cooldown: "Заминка", stretch: "Растяжка", other: "Другое" };
  const emptyStage = () => ({ status: "skipped", durationMinutes: 0, note: "" });
  const id = () => globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`;
  const clone = value => JSON.parse(JSON.stringify(value));

  function initialState() {
    return { schemaVersion: 1, draft: null, history: [], programSelection: null, settings: { lastExportAt: null } };
  }

  const programByWorkout = Object.fromEntries(Object.values(trainingPrograms)
    .flatMap(program => program.workoutIds.map(id => [id, program.id])));

  function programForWorkout(workoutId) {
    return Object.hasOwn(programByWorkout, workoutId) ? programByWorkout[workoutId] : null;
  }

  function activeProgram(selection) {
    return Object.hasOwn(trainingPrograms, selection?.activeId) ? trainingPrograms[selection.activeId] : trainingPrograms[defaultProgramId];
  }

  function selectProgram(selection, programId) {
    if (!Object.hasOwn(trainingPrograms, programId)) return selection;
    return { activeId: programId,
      usedIds: [...new Set([defaultProgramId, ...(selection?.usedIds ?? []), selection?.activeId ?? defaultProgramId, programId])].sort() };
  }

  function exercisePlan(plan, exerciseId) {
    const item = exercises[exerciseId];
    const preset = plan.prescriptions?.[exerciseId];
    return { ...item, plannedSets: preset?.plannedSets ?? 3, reps: preset?.reps ?? item.reps,
      load: { ...item.load, ...preset?.load } };
  }

  function localDay(timestamp) {
    const date = new Date(timestamp);
    const pad = number => String(number).padStart(2, "0");
    return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
  }

  function calendarRange(period, now) {
    const today = new Date(now);
    const year = today.getFullYear();
    const month = today.getMonth();
    if (period === "week") {
      const monday = today.getDate() - (today.getDay() + 6) % 7;
      return [localDay(new Date(year, month, monday)), localDay(new Date(year, month, monday + 7))];
    }
    if (period === "month") {
      return [localDay(new Date(year, month, 1)), localDay(new Date(year, month + 1, 1))];
    }
    if (period === "year") {
      return [localDay(new Date(year, 0, 1)), localDay(new Date(year + 1, 0, 1))];
    }
    return null;
  }

  function workoutFamily(workoutId) {
    return workoutPlans[workoutId]?.baseWorkoutId ?? workoutId;
  }

  function filterWorkouts(history, { period, program, collection = "all", groupVariants = false }, now = Date.now()) {
    const range = calendarRange(period, now);
    return history.filter(workout =>
      (program === "all" || (groupVariants ? workoutFamily(workout.programId) : workout.programId) === program) &&
      (collection === "all" || programForWorkout(workout.programId) === collection) &&
      (!range || (workout.date >= range[0] && workout.date < range[1])));
  }

  function analyticsTotals(history, filters, now = Date.now()) {
    const workouts = filterWorkouts(history, filters, now);
    const phases = Object.keys(phaseLabels);
    const timeByPhase = Object.fromEntries(phases.map(phase => [phase, 0]));
    for (const workout of workouts) {
      const time = summary(workout, now);
      for (const phase of phases) timeByPhase[phase] += time[phase];
    }
    const seconds = Object.values(timeByPhase).reduce((total, value) => total + value, 0);
    return { count: workouts.length, seconds, timeByPhase };
  }

  function previousResults(history, exerciseId, loadKind, unilateral) {
    const recent = history.filter(workout => {
      const item = workout.items[exerciseId];
      return item?.load.kind === loadKind && item.unilateral === unilateral;
    }).sort((a, b) => b.completedAt - a.completedAt);
    for (const workout of recent) {
      const entries = recordedWorkSets(workout, exerciseId)
        .sort((a, b) => a.sequence - b.sequence);
      if (entries.length) return entries.map(row => row.result);
    }
    return [];
  }

  function recordedWorkSets(workout, exerciseId) {
    return workout.sets.filter(row => row.exerciseId === exerciseId && row.kind === "work" &&
      row.status === "completed" && row.result);
  }

  function exerciseProgress(workout, exerciseId) {
    const sets = recordedWorkSets(workout, exerciseId);
    if (!sets.length) return null;

    const { unilateral, load } = workout.items[exerciseId];
    const average = key => {
      const values = sets.map(({ result }) => result[key]).filter(Number.isFinite);
      return values.length ? values.reduce((total, value) => total + value, 0) / values.length : null;
    };
    return {
      setCount: sets.length, kg: average("kg"), unilateral, loadKind: load.kind,
      reps: unilateral ? null : average("reps"),
      left: unilateral ? average("left") : null,
      right: unilateral ? average("right") : null
    };
  }

  function makeSet(workout, blockId, exerciseId, round, kind = "work") {
    const item = workout.items[exerciseId];
    const sameKind = workout.sets.filter(row => row.exerciseId === exerciseId && row.kind === kind);
    const prior = kind === "work" ? item.previous[sameKind.length] ?? item.previous.at(-1) : null;
    return {
      id: id(), blockId, exerciseId, round, kind, status: "pending", sequence: null,
      fields: prior ? clone(prior) : {
        kg: numericLoads.includes(item.load.kind) ? item.load.minKg : null,
        reps: item.unilateral ? null : item.reps.min,
        left: item.unilateral ? item.reps.min : null,
        right: item.unilateral ? item.reps.min : null
      },
      result: null
    };
  }

  function newWorkout(programId, history, now = Date.now()) {
    const planned = workoutPlans[programId] ?? {
      id: "free", revision: 1, title: "Свободная тренировка", blocks: []
    };
    const plan = clone(planned);
    const items = Object.fromEntries(plan.blocks.flatMap(block => block.exerciseIds.map(exerciseId => {
      const { id, title, reps, load, unilateral, plannedSets } = exercisePlan(plan, exerciseId);
      return [id, { exerciseId: id, title, reps: clone(reps), load: clone(load), unilateral,
        plannedSets, previous: previousResults(history, id, load.kind, unilateral) }];
    })));
    const workout = {
      id: id(), date: localDay(now), createdAt: now, updatedAt: now, completedAt: null,
      stage: plan.id === "free" ? "lifting" : "warmup",
      programId: plan.id, programRevision: plan.revision, title: plan.title,
      blocks: plan.blocks.map(block => ({ ...block, rounds: block.mode === "triset" ? block.rounds ?? 3 : null })),
      items, sets: [], currentId: null, rest: null,
      warmup: { status: "rowing", activity: "Гребля", durationMinutes: 5, note: "" },
      strength: { intervals: [], manualSeconds: null },
      assessmentDraft: { difficulty: null, wellbeing: null, note: "" },
      assessment: null, cooldown: emptyStage(), stretch: emptyStage()
    };
    for (const block of workout.blocks) {
      for (const exerciseId of block.exerciseIds) {
        const rounds = block.rounds ?? workout.items[exerciseId].plannedSets;
        for (let n = 1; n <= rounds; n++) {
          workout.sets.push(makeSet(workout, block.id, exerciseId, block.rounds ? n : null));
        }
      }
    }
    if (plan.id === "free") {
      workout.warmup = { ...emptyStage(), activity: "" };
      workout.freeLog = { entries: [], draftTitle: "", draftType: "strength", draftNote: "", draftStartedAt: now };
    }
    return restoreDraft(workout, now);
  }

  function stagesFor(workout) {
    return workout.freeLog ? freeStages : stages;
  }

  function restoreDraft(workout, now = Date.now()) {
    workout.cooldown.status ??= "skipped";
    workout.stretch.status ??= "skipped";
    if (workout.programId === "free") {
      workout.freeLog ??= { entries: [], draftNote: "" };
      if (workout.stage === "warmup") {
        workout.warmup = { ...emptyStage(), activity: "" };
        workout.stage = "lifting";
      }
      if (workout.stage === "cooldown" || workout.stage === "stretch") workout.stage = "review";
      const log = workout.freeLog;
      log.draftTitle ??= "";
      log.draftType ??= "strength";
      if (log.draftStartedAt === undefined) {
        // Earlier drafts used a single strength timer for the entire free workout.
        stopStrength(workout, now);
        log.draftStartedAt = workout.stage === "lifting" ? now : null;
        if (workout.stage !== "lifting" && log.draftNote.trim()) {
          log.entries.push({ id: id(), note: log.draftNote.trim() });
          log.draftNote = "";
        }
      }
    } else if (workout.stage === "stretch") {
      workout.stage = "cooldown";
    }
    return workout;
  }

  function workoutComment(workout) {
    return workout.assessment?.note ?? workout.assessmentDraft?.note ?? "";
  }

  function recordFreeExercise(workout, now = Date.now()) {
    const log = workout.freeLog;
    const title = log.draftTitle.trim();
    if (!title) return "Укажи название упражнения.";
    const seconds = Math.max(0, Math.floor((now - (log.draftStartedAt ?? now)) / 1000));
    log.entries.push({ id: id(), title, type: log.draftType, seconds, note: log.draftNote.trim() });
    log.draftTitle = "";
    log.draftType = "strength";
    log.draftNote = "";
    log.draftStartedAt = now;
    return "";
  }

  function finishFreeExercises(workout, now = Date.now()) {
    const log = workout.freeLog;
    if (log.draftTitle.trim() || log.draftNote.trim() || log.draftType !== "strength") {
      const error = recordFreeExercise(workout, now);
      if (error) return error;
    }
    log.draftStartedAt = null;
    return "";
  }

  function freeExercises(workout) {
    if (!workout.freeLog) return [];
    const { entries, draftNote } = workout.freeLog;
    return draftNote.trim() ? [...entries, { note: draftNote.trim() }] : entries;
  }

  function orderedSets(workout) {
    return workout.blocks.flatMap(block => {
      const byExercise = exerciseId => workout.sets.filter(row => row.blockId === block.id && row.exerciseId === exerciseId);
      if (block.mode === "straight") {
        return block.exerciseIds.flatMap(exerciseId => {
          const slots = byExercise(exerciseId);
          return [...slots.filter(row => row.kind === "warmup"), ...slots.filter(row => row.kind === "work")];
        });
      }
      const items = block.exerciseIds.flatMap(byExercise);
      return items.sort((a, b) =>
        a.round - b.round || block.exerciseIds.indexOf(a.exerciseId) - block.exerciseIds.indexOf(b.exerciseId));
    });
  }

  function currentSet(workout) {
    const rows = orderedSets(workout);
    return rows.find(row => row.id === workout.currentId && (row.status !== "pending" || isPending(workout, row)))
      ?? rows.find(row => isPending(workout, row)) ?? rows.find(row => row.status !== "pending") ?? null;
  }

  function canLogWarmup(workout, exerciseId) {
    return !workout.sets.some(row => row.exerciseId === exerciseId && row.kind === "work" && row.status === "completed");
  }

  function isPending(workout, row) {
    return row.status === "pending" && (row.kind !== "warmup" || canLogWarmup(workout, row.exerciseId));
  }

  function recordSet(workout, row) {
    if (row.kind === "warmup" && !canLogWarmup(workout, row.exerciseId)) {
      return "Разминочный подход можно записать до первого рабочего подхода этого упражнения.";
    }
    const item = workout.items[row.exerciseId];
    const { kg, reps, left, right } = row.fields;
    const validReps = value => Number.isInteger(value) && value >= 1 && value <= 999;
    const validSide = value => Number.isInteger(value) && value >= 0 && value <= 999;
    if (numericLoads.includes(item.load.kind) && !(Number.isFinite(kg) && kg >= 0 && kg <= 1000)) {
      return "Введи вес от 0 до 1000 кг.";
    }
    if (item.unilateral ? !validSide(left) || !validSide(right) || left + right === 0 : !validReps(reps)) {
      return item.unilateral ? "Укажи повторы для обеих сторон, хотя бы одно повторение суммарно." : "Укажи число повторений от 1 до 999.";
    }
    row.result = clone(row.fields);
    row.status = "completed";
    row.sequence ??= nextSequence(workout);
    return "";
  }

  function nextSequence(workout) {
    return 1 + Math.max(0, ...workout.sets.map(row => row.sequence ?? 0));
  }

  function recordSkip(workout, exerciseId) {
    let sequence = nextSequence(workout);
    for (const slot of orderedSets(workout)) {
      if (slot.exerciseId !== exerciseId || slot.status !== "pending") continue;
      slot.status = "skipped";
      slot.sequence = sequence++;
    }
  }

  function nextPending(workout, current = null) {
    const all = orderedSets(workout);
    const from = current ? all.indexOf(current) + 1 : 0;
    return all.slice(from).find(row => isPending(workout, row))
      ?? all.slice(0, from).find(row => row !== current && isPending(workout, row)) ?? null;
  }

  function changeRounds(workout, block, count) {
    const minimum = Math.max(1, ...workout.sets
      .filter(row => row.blockId === block.id && row.status !== "pending").map(row => row.round));
    if (count < minimum || count > 6) return minimum;
    if (count > block.rounds) {
      for (let n = block.rounds + 1; n <= count; n++) {
        for (const exerciseId of block.exerciseIds) {
          const row = makeSet(workout, block.id, exerciseId, n);
          if (workout.sets.some(set => set.exerciseId === exerciseId && set.status === "skipped")
            && !workout.sets.some(set => set.exerciseId === exerciseId && set.status === "pending")) {
            row.status = "skipped";
            row.sequence = nextSequence(workout);
          }
          workout.sets.push(row);
        }
      }
    } else {
      workout.sets = workout.sets.filter(row => row.blockId !== block.id || row.round <= count);
    }
    block.rounds = count;
    return null;
  }

  function isTiming(workout) {
    return workout.strength.intervals.at(-1)?.finishedAt === null;
  }

  function startStrength(workout, now = Date.now()) {
    if (!isTiming(workout)) workout.strength.intervals.push({ startedAt: now, finishedAt: null });
  }

  function stopStrength(workout, now = Date.now()) {
    const interval = workout.strength.intervals.at(-1);
    if (isTiming(workout)) interval.finishedAt = Math.max(now, interval.startedAt);
  }

  function strengthSeconds(workout, now = Date.now()) {
    if (workout.strength.manualSeconds !== null) return workout.strength.manualSeconds;
    const measured = workout.strength.intervals.reduce((seconds, interval) => seconds +
      Math.max(0, Math.floor(((interval.finishedAt ?? now) - interval.startedAt) / 1000)), 0);
    return (workout.freeLog?.entries ?? []).reduce((seconds, entry) =>
      seconds + (entry.type === "strength" ? entry.seconds : 0), measured);
  }

  function summary(workout, now = Date.now()) {
    const time = {
      warmup: workout.warmup.status === "skipped" ? 0 : (workout.warmup.durationMinutes ?? 0) * 60,
      strength: strengthSeconds(workout, now),
      cooldown: workout.cooldown.status === "done" ? (workout.cooldown.durationMinutes ?? 0) * 60 : 0,
      stretch: workout.stretch.status === "done" ? (workout.stretch.durationMinutes ?? 0) * 60 : 0,
      other: 0
    };
    for (const entry of workout.freeLog?.entries ?? []) {
      if (entry.type !== "strength" && Object.hasOwn(phaseLabels, entry.type)) time[entry.type] += entry.seconds;
    }
    const workSets = workout.sets.filter(row => row.status === "completed" && row.kind === "work");
    return {
      ...time, total: Object.values(time).reduce((total, seconds) => total + seconds, 0),
      sets: workSets.length,
      exercises: new Set(workSets.map(row => row.exerciseId)).size + freeExercises(workout).length
    };
  }

  globalThis.WorkoutModel = {
    stagesFor, restoreDraft, workoutComment, phaseLabels, recordFreeExercise, finishFreeExercises, freeExercises,
    exerciseProgress, workoutFamily, localDay, filterWorkouts, analyticsTotals,
    numericLoads, initialState, clone, newWorkout, activeProgram, programForWorkout, selectProgram, exercisePlan,
    makeSet, orderedSets, currentSet, canLogWarmup, isPending,
    recordSet, recordSkip, nextPending, changeRounds, startStrength, stopStrength, isTiming, strengthSeconds, summary
  };
})();
