import { taskVisits, type CareTask } from '../lib/careTasks';

// Inline editor for a client's per-visit care tasks. Each task has a name, an
// optional description, and the calls it belongs to — any number of them, or
// none at all, which means every visit. A dropdown could only ever say "one
// call" or "all calls", and meal preparation belongs on breakfast, lunch and
// tea but not the bed call. Pure presentation + local-list editing — the parent owns the list and
// persists it via the normal service-user update.
export default function CareTasksEditor({ tasks, onChange, visitChoices }: {
  tasks: CareTask[];
  onChange: (tasks: CareTask[]) => void;
  // Ordered call names offered in the "On visit" dropdown (the client's planned
  // calls first, then standard presets). "All visits" is added here.
  visitChoices: string[];
}) {
  const update = (i: number, patch: Partial<CareTask>) =>
    onChange(tasks.map((t, idx) => (idx === i ? { ...t, ...patch } : t)));
  const remove = (i: number) => onChange(tasks.filter((_, idx) => idx !== i));
  const add = () => onChange([...tasks, { name: '', description: '', visits: [] }]);

  // Writing a task's calls keeps `visit` equal to the first of them, so a carer
  // app that only knows the old field still shows the task on one sensible call
  // instead of on every single one.
  const setVisits = (i: number, visits: string[]) =>
    update(i, visits.length ? { visits, visit: visits[0] } : { visits: [], visit: '' });

  const toggleVisit = (i: number, name: string) => {
    const current = taskVisits(tasks[i]);
    const has = current.some((v) => v.toLowerCase() === name.toLowerCase());
    setVisits(i, has ? current.filter((v) => v.toLowerCase() !== name.toLowerCase()) : [...current, name]);
  };

  return (
    <div className="space-y-2">
      {tasks.length === 0 ? (
        <p className="text-sm text-gray-400">No tasks yet. Add tasks the carer must do on a visit — assign each to a specific call or to every visit.</p>
      ) : (
        tasks.map((t, i) => {
          // Keep an existing assignment selectable even if it isn't one of the
          // current choices (e.g. the client's calls changed since it was set).
          const chosen = taskVisits(t);
          const extra = chosen.filter((v) => !visitChoices.some((c) => c.toLowerCase() === v.toLowerCase()));
          const choices = [...extra, ...visitChoices];
          return (
            <div key={i} className="border border-gray-100 rounded-lg p-2 bg-gray-50/50 space-y-2">
              <div className="flex items-center gap-2">
                <span className="text-xs text-gray-400 w-5">{i + 1}.</span>
                <input
                  value={t.name}
                  onChange={(e) => update(i, { name: e.target.value })}
                  placeholder="Task name — e.g. Give shower"
                  className="input flex-1"
                />
                <button type="button" onClick={() => remove(i)} className="text-red-600 hover:text-red-700 text-lg px-1" title="Remove task">×</button>
              </div>
              <div className="ml-7 max-w-[calc(100%-1.75rem)]">
                <div className="flex flex-wrap gap-1.5">
                  <button
                    type="button"
                    onClick={() => setVisits(i, [])}
                    className={`text-xs px-2.5 py-1 rounded-full font-medium border ${chosen.length === 0 ? 'bg-blue-100 text-blue-700 border-blue-200' : 'bg-white text-gray-600 border-gray-200'}`}
                    title="On every call"
                  >
                    {chosen.length === 0 ? '✓ ' : ''}All visits
                  </button>
                  {choices.map((c) => {
                    const on = chosen.some((v) => v.toLowerCase() === c.toLowerCase());
                    return (
                      <button
                        key={c}
                        type="button"
                        onClick={() => toggleVisit(i, c)}
                        className={`text-xs px-2.5 py-1 rounded-full font-medium border ${on ? 'bg-blue-100 text-blue-700 border-blue-200' : 'bg-white text-gray-600 border-gray-200'}`}
                      >
                        {on ? '✓ ' : ''}{c}
                      </button>
                    );
                  })}
                </div>
                <p className="text-xs text-gray-400 mt-0.5">
                  {chosen.length === 0
                    ? 'On every visit. Tap calls to limit it to those.'
                    : `On ${chosen.length} call${chosen.length === 1 ? '' : 's'}.`}
                </p>
              </div>
              <textarea
                value={t.description || ''}
                onChange={(e) => update(i, { description: e.target.value })}
                placeholder="Description (optional) — how to do it, things to watch for…"
                rows={2}
                className="input w-full ml-7 max-w-[calc(100%-1.75rem)]"
              />
              <div className="ml-7 max-w-[calc(100%-1.75rem)]">
                <input
                  value={t.phrase || ''}
                  onChange={(e) => update(i, { phrase: e.target.value })}
                  placeholder="Log wording (optional) — e.g. Assisted with a shower"
                  className="input w-full"
                />
                <p className="text-xs text-gray-400 mt-0.5">How it reads in the carer's visit note. Leave blank and it reads “Completed this visit: {t.name.trim() || 'task name'}”.</p>
              </div>
            </div>
          );
        })
      )}
      <button type="button" className="btn-secondary btn btn-sm" onClick={add}>+ Add task</button>
    </div>
  );
}
