(() => {
  const model = globalThis.WorkoutModel;
  const empty = () => ({ schemaVersion: 1, history: [], draft: null });
  const journalOf = ({ history, draft, programSelection }) =>
    model.clone({ schemaVersion: 1, history, draft, ...(programSelection ? { programSelection } : {}) });

  // Postgres jsonb may return object keys in a different order. updatedAt is metadata.
  function same(left, right) {
    if (left === right) return true;
    if (!left || !right || typeof left !== "object" || typeof right !== "object") return false;
    if (Array.isArray(left) || Array.isArray(right)) {
      return Array.isArray(left) && Array.isArray(right) && left.length === right.length
        && left.every((value, index) => same(value, right[index]));
    }
    const keys = value => Object.keys(value).filter(key => key !== "updatedAt");
    return keys(left).length === keys(right).length
      && keys(left).every(key => Object.hasOwn(right, key) && same(left[key], right[key]));
  }
  const workouts = journal => new Map([...journal.history, ...(journal.draft ? [journal.draft] : [])]
    .map(workout => [workout.id, workout]));

  function merge(base, local, remote, prefer) {
    const [before, here, there] = [base, local, remote].map(workouts);
    const result = empty();
    const drafts = [];
    for (const id of new Set([...before.keys(), ...here.keys(), ...there.keys()])) {
      const [old, ours, theirs] = [before.get(id), here.get(id), there.get(id)];
      let chosen = ours;
      if (same(ours, old)) chosen = theirs;
      else if (!same(theirs, old) && !same(ours, theirs)) {
        if (!prefer) return null;
        if (prefer === "cloud") chosen = theirs;
      }
      if (!chosen) continue;
      if (chosen.completedAt === null) drafts.push(chosen);
      else result.history.push(chosen);
    }
    if (drafts.length > 1) {
      if (!prefer) return null;
      const primary = prefer === "cloud" ? remote : local;
      result.draft = drafts.find(draft => draft.id === primary.draft?.id) ?? null;
    } else result.draft = drafts[0] ?? null;
    if (local.programSelection || remote.programSelection) {
      const before = base.programSelection?.activeId;
      const ours = local.programSelection?.activeId;
      const theirs = remote.programSelection?.activeId;
      const conflict = ours && theirs && ours !== before && theirs !== before && ours !== theirs;
      if (conflict && !prefer) return null;
      const activeId = conflict ? (prefer === "cloud" ? theirs : ours)
        : ours && ours !== before ? ours : theirs ?? ours;
      const usedIds = [...new Set([...(base.programSelection?.usedIds ?? []),
        ...(local.programSelection?.usedIds ?? []), ...(remote.programSelection?.usedIds ?? []), activeId])].sort();
      result.programSelection = { activeId, usedIds };
    }
    return result;
  }

  function combineBackup(current, incoming) {
    const ids = workouts(current);
    const history = [...current.history, ...incoming.history.filter(workout => !ids.has(workout.id))];
    const draft = current.draft ?? (ids.has(incoming.draft?.id) ? null : incoming.draft);
    return { ...current, history, draft };
  }

  function start({ update, canApply }) {
    const config = globalThis.TrainingCloudConfig;
    if (!config || !globalThis.supabase) return null;
    const prefix = `training-journal-cloud:${config.url}:`;
    const identityKey = `${prefix}identity`;
    const client = globalThis.supabase.createClient(config.url, config.key, {
      auth: { storageKey: `${prefix}session`, detectSessionInUrl: false }
    });
    const table = () => client.from("training_journals");
    let active = null;
    let phase = "loading";
    let authBusy = false;
    let authMessage = "";
    let scheduleId;

    function readLocal(key) {
      try { return JSON.parse(localStorage.getItem(key)); } catch { return null; }
    }

    function report(journal = null, switched = false) {
      update({ phase, authBusy, authMessage, email: active?.user.email,
        account: Boolean(active), ready: Boolean(active?.ready),
        transferred: Boolean(active?.record.transferred),
        pending: Boolean(active && !same(active.record.local, active.record.base)) }, journal, switched);
    }

    function saveRecord(context, record) {
      try {
        localStorage.setItem(context.key, JSON.stringify(record));
        context.record = record;
        return true;
      } catch {
        phase = "storage";
        report();
        return false;
      }
    }

    function localState(context) {
      const journal = model.clone(context.record.local);
      if (journal.draft) model.restoreDraft(journal.draft);
      return { ...journal, programSelection: journal.programSelection ?? null, settings: { ...context.record.settings } };
    }

    function open(context) {
      if (active !== context) return;
      context.record = readLocal(context.key) ?? context.record;
      context.ready = true;
      phase = "pending";
      report(localState(context), true);
      schedule(0);
    }

    function claim(context) {
      if (!navigator.locks || context.claiming || context.ready) return;
      context.claiming = true;
      navigator.locks.request(context.key, { ifAvailable: true }, lock => {
        if (active !== context || !lock) return;
        return new Promise(resolve => {
          context.release = resolve;
          open(context);
        });
      }).catch(() => {
        // Some embedded browsers expose Web Locks but restrict their use.
        if (!context.ready) open(context);
      }).finally(() => { context.claiming = false; });
    }

    function activate(user) {
      if (active?.user.id === user?.id && phase !== "loading") return;
      clearTimeout(scheduleId);
      active?.release?.();
      active = null;
      if (!user) {
        try { localStorage.removeItem(identityKey); } catch { /* Local storage may be disabled. */ }
        phase = "guest";
        report(null, true);
        return;
      }
      user = { id: user.id, email: user.email };
      try { localStorage.setItem(identityKey, JSON.stringify(user)); } catch { /* Reported on save. */ }
      const key = `${prefix}account:${user.id}`;
      active = { user, key, ready: false,
        record: { revision: 0, base: empty(), local: empty(), settings: { lastExportAt: null } } };
      if (!navigator.locks) open(active);
      else {
        phase = "other-tab";
        report(null, true);
        claim(active);
      }
    }

    function schedule(delay = 600) {
      clearTimeout(scheduleId);
      scheduleId = setTimeout(() => sync(), delay);
    }

    function timeout(query) {
      return typeof AbortSignal.timeout === "function" ? query.abortSignal(AbortSignal.timeout(12000)) : query;
    }

    async function sync() {
      const context = active;
      if (!context) return;
      if (!context.ready) { claim(context); return; }
      if (context.syncing) { context.rerun = true; return; }
      clearTimeout(scheduleId);
      if (navigator.onLine === false) { phase = "offline"; report(); return; }
      context.syncing = true;
      if (phase !== "conflict") { phase = "syncing"; report(); }
      try {
        for (let attempt = 0; attempt < 4; attempt++) {
          let response = await timeout(table().select("revision,journal,program_selection").eq("user_id", context.user.id).maybeSingle());
          if (context !== active || !context.ready) return;
          if (response.error) throw response.error;
          const revision = response.data?.revision ?? 0;
          const selection = response.data?.program_selection;
          const remote = { ...(response.data?.journal ?? empty()), ...(selection ? { programSelection: selection } : {}) };
          const record = context.record;
          const prefer = context.resolution?.revision === revision ? context.resolution.choice : undefined;
          const merged = merge(record.base, record.local, remote, prefer);
          if (!merged) {
            context.conflictRevision = revision;
            phase = "conflict";
            report();
            return;
          }
          const changed = !same(record.local, merged);
          if (changed && !canApply(record.local, merged)) {
            phase = "pending";
            report();
            return;
          }
          const dirty = !same(merged, remote);
          if ((record.revision !== revision || changed || !same(record.base, remote)) &&
              !saveRecord(context, { ...record, revision, base: remote, local: merged })) return;
          context.resolution = null;
          if (changed) report(localState(context));
          if (!dirty) {
            phase = "synced";
            report();
            return;
          }
          const { programSelection, ...journal } = merged;
          const patch = { revision: revision + 1, journal, program_selection: programSelection ?? null };
          const query = revision === 0 ? table().insert({ ...patch, user_id: context.user.id })
            : table().update(patch).eq("user_id", context.user.id).eq("revision", revision);
          response = await timeout(query.select("revision").maybeSingle());
          if (context !== active || !context.ready) return;
          if (response.error && response.error.code !== "23505") throw response.error;
          if (!response.data) continue;
          if (!saveRecord(context, { ...context.record, revision: patch.revision, base: merged })) return;
          const pending = !same(context.record.local, merged);
          phase = pending ? "pending" : "synced";
          report();
          if (pending) context.rerun = true;
          return;
        }
        phase = "pending";
        report();
      } catch {
        if (context === active && context.ready) {
          phase = navigator.onLine === false ? "offline" : "unavailable";
          report();
        }
      } finally {
        context.syncing = false;
        if (context === active && context.rerun) {
          context.rerun = false;
          schedule();
        }
      }
    }

    function store(value, transferred = false) {
      const context = active;
      if (!context?.ready) return false;
      const local = journalOf(value);
      if (!saveRecord(context, { ...context.record, local, settings: { ...value.settings },
        transferred: transferred || context.record.transferred })) return false;
      if (!["conflict", "offline", "unavailable"].includes(phase) && !same(context.record.base, local)) phase = "pending";
      report();
      schedule();
      return true;
    }

    async function signIn(email, password) {
      if (authBusy) return;
      authBusy = true;
      authMessage = "";
      report();
      try {
        const { data, error } = await client.auth.signInWithPassword({ email, password });
        if (error || !data.user) {
          authMessage = error?.code === "invalid_credentials" ? "Проверь почту и пароль."
            : "Не удалось войти. Проверь подключение и попробуй снова.";
        } else activate(data.user);
      } catch { authMessage = "Не удалось войти. Проверь подключение и попробуй снова."; }
      finally { authBusy = false; report(); }
    }

    async function signOut() {
      if (authBusy) return;
      authBusy = true;
      authMessage = "";
      report();
      try {
        const { error } = await client.auth.signOut({ scope: "local" });
        if (error) throw error;
        activate(null);
      } catch { authMessage = "Не удалось выйти. Попробуй снова, когда появится интернет."; }
      finally { authBusy = false; report(); }
    }

    client.auth.onAuthStateChange((event, session) => {
      if (session?.user) activate(session.user);
      else if (event === "SIGNED_OUT" || (event === "INITIAL_SESSION" && phase === "loading")) {
        const cached = event === "INITIAL_SESSION" && (navigator.onLine === false || readLocal(`${prefix}session`))
          ? readLocal(identityKey) : null;
        activate(cached?.id ? cached : null);
      }
    });
    window.addEventListener("online", () => schedule(0));
    window.addEventListener("offline", () => schedule(0));
    window.addEventListener("pagehide", event => {
      if (!event.persisted || !active?.release) return;
      active.ready = false;
      active.release();
      active.release = null;
    });
    function foreground() { if (!document.hidden) schedule(0); }
    window.addEventListener("pageshow", foreground);
    document.addEventListener("visibilitychange", foreground);
    window.addEventListener("focus", foreground);
    setInterval(foreground, 15000);

    return { store, signIn, signOut, combineBackup, same, retry: () => schedule(0), resolve: choice => {
      if (!active || phase !== "conflict") return;
      active.resolution = { revision: active.conflictRevision, choice };
      schedule(0);
    } };
  }

  globalThis.TrainingCloud = { start, merge, combineBackup };
})();
