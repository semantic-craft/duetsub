import { createRovingFocus, createSelection, definePrimitive } from '@ui-sdk/core';

type Edit = 'append' | 'replace' | 'remove';

export function createLinePicker(
  root: HTMLElement,
  busy: () => boolean,
  changed: () => void,
  limit: () => void,
) {
  let order: string[] = [];
  let index = new Map<string, number>();
  let version = 0;
  const rows = new Map<string, HTMLElement>();
  const unbind: (() => void)[] = [];
  const picker = definePrimitive({
    name: 'line-picker',
    state: () => ({ picking: false, ids: [] as string[], focused: null as string | null }),
    slots: () => ({}),
    api(ctx) {
      function set(ids: string[]) {
        if (ids.length > 50) {
          limit();
          return false;
        }
        // Keep readback in transcript order, including backward ranges.
        ctx.store.set({
          picking: ctx.store.get().picking || ids.length > 0,
          ids: ids.slice().sort((a, b) => index.get(a)! - index.get(b)!),
        });
        return true;
      }
      return {
        set,
        reset: (picking: boolean) => ctx.store.set({ picking, ids: [], focused: null }),
        selection: createSelection(ctx, {
          key: 'ids',
          multiple: () => true,
          order: () => order,
          selectable: id => index.has(id),
          set,
        }),
        focus: createRovingFocus(ctx, { slot: 'row', key: 'focused' }),
      };
    },
  })({ id: 'line-picker' });
  const { selection, focus } = picker.api;
  const selected = () => picker.get().ids;
  const picking = () => picker.get().picking;
  function mark(id: string, pressed: boolean) {
    const row = rows.get(id);
    if (!row) return;
    row.classList.toggle('ds-selected', pressed);
    row.setAttribute('aria-pressed', String(pressed));
  }

  let previous = picker.get();
  const unsubscribe = picker.subscribe(() => {
    const before = previous;
    const next = picker.get();
    previous = next;
    if (before.picking !== next.picking) {
      if (next.picking) bind();
      else release();
    }
    if (before.focused !== next.focused) {
      const old = before.focused && rows.get(before.focused);
      const current = next.focused && rows.get(next.focused);
      if (old) old.tabIndex = -1;
      if (current) current.tabIndex = 0;
    }
    if (before.ids === next.ids && before.picking === next.picking) return;
    // Even with thousands of lines, only touch the changed buttons.
    for (const id of before.ids) if (!next.ids.includes(id)) mark(id, false);
    for (const id of next.ids) if (!before.ids.includes(id)) mark(id, true);
    version++;
    changed();
  });

  function release() {
    for (const leave of unbind) leave();
    unbind.length = 0;
    for (const row of rows.values()) {
      row.removeAttribute('aria-pressed');
      row.removeAttribute('tabindex');
      row.classList.remove('ds-selected');
    }
    rows.clear();
  }
  function bind() {
    for (const row of root.querySelectorAll<HTMLElement>('.lyric-line')) {
      const key = row.dataset.lineId!;
      rows.set(key, row);
      row.tabIndex = -1;
      mark(key, selection.isSelected(key));
      unbind.push(focus.bind(row, { key, props: {} }));
    }
    const last = picker.get().focused;
    const stop = last && rows.has(last)
      ? last
      : root.querySelector<HTMLElement>('.lyric-line.is-active')?.dataset.lineId ?? order[0];
    if (stop && rows.has(stop)) {
      focus.remember(stop);
      rows.get(stop)!.tabIndex = 0;
    }
  }
  function reset(active: boolean) {
    selection.setAnchor(null);
    picker.api.reset(active);
  }

  const listeners = new AbortController();
  const capture = { capture: true, signal: listeners.signal };
  root.addEventListener('click', (event) => {
    if (!picking()) return;
    const row = (event.target as Element).closest<HTMLElement>('.lyric-line');
    if (!row) return;
    event.preventDefault();
    event.stopPropagation();
    if (busy()) return;
    const id = row.dataset.lineId!;
    const details = { reason: 'item-press' as const, event };
    if (event.shiftKey) selection.extend(id, details);
    else selection.toggle(id, details);
  }, capture);
  root.addEventListener('keydown', (event) => {
    if (!picking() || event.isComposing || event.altKey || event.ctrlKey || event.metaKey) return;
    const row = (event.target as Element).closest<HTMLElement>('.lyric-line');
    if (!row) return;
    if (event.key === ' ' || event.code === 'Space') {
      event.preventDefault();
      event.stopPropagation();
      if (!busy() && !event.repeat)
        selection.toggle(row.dataset.lineId!, { reason: 'item-press', event });
      return;
    }
    const move = focus.keydown(event, row);
    if (!move) return;
    event.stopPropagation();
    if (busy() || move.key === move.from) return;
    if (move.shift) selection.extend(move.key, { reason: 'item-press', from: move.from, event });
    else selection.setAnchor(move.key);
  }, capture);

  function edit(mode: Edit, ids: readonly string[]) {
    if (ids.some(id => !index.has(id))) return false;
    const next = new Set(mode === 'replace' ? [] : selected());
    for (const id of ids) {
      if (mode === 'remove') next.delete(id);
      else next.add(id);
    }
    return picker.api.set([...next]);
  }
  return {
    selected,
    picking,
    selection: () => ({ ids: [...selected()], version }),
    editSelection: (mode: Edit, ids: readonly string[]) => !busy() && edit(mode, ids),
    // Host removals can arrive while a submission is still pending.
    remove: (ids: string[]) => { if (picking()) edit('remove', ids); },
    toggle: () => reset(!picking()),
    update(ids: string[], switched: boolean) {
      order = ids;
      index = new Map(ids.map((id, i) => [id, i]));
      // A new line order can change the meaning of a cue index even within one track.
      version++;
      if (!picking()) return;
      if (switched || selected().some(id => !index.has(id))) {
        reset(false);
      } else {
        release();
        bind();
      }
    },
    dispose() {
      listeners.abort();
      release();
      unsubscribe();
      picker.destroy();
    },
  };
}
