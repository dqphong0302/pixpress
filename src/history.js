/**
 * Lịch sử hoàn tác/làm lại. Mỗi bước là danh sách { target, before, after }, nên một thao tác
 * áp cho nhiều ảnh vẫn hoàn tác trong một lần.
 */
export function createHistory(restore, onChange = () => {}, limit = 100) {
  let past = [];
  let future = [];
  const step = (from, to, key) => {
    const entry = from.pop();
    if (!entry) return false;
    to.push(entry);
    restore(entry.map(c => ({ target: c.target, state: c[key] })));
    onChange();
    return true;
  };
  return {
    push(entry) {
      if (!entry.length) return;
      past.push(entry);
      if (past.length > limit) past.shift();
      future = [];
      onChange();
    },
    undo: () => step(past, future, 'before'),
    redo: () => step(future, past, 'after'),
    /** Bỏ các bước của ảnh đã xóa khỏi danh sách. */
    forget(target) {
      const clean = list => list.map(e => e.filter(c => c.target !== target)).filter(e => e.length);
      past = clean(past);
      future = clean(future);
      onChange();
    },
    clear() { past = []; future = []; onChange(); },
    get canUndo() { return past.length > 0; },
    get canRedo() { return future.length > 0; }
  };
}
