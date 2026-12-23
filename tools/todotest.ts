// The EMUL8R BASIC to-do list (src/core/ubasic/todo.ts).   node build.mjs --tests && node dist/tests/todotest.js
import { cleanTodo, clearTicked, copyTodo, isEmptyTodo, joinTodo, mergeTodo, moveGroup, moveTodo, readTodoFile, removeGroup, renameGroup, roman, splitTodo, todoCounts, writeTodoFile, type TodoList } from '../src/core/ubasic/todo';
import { compileProject, readProject, writeProject } from '../src/core/ubasic/project';

let fails = 0, n = 0;
const is = (got: unknown, want: unknown, what: string) => { n++; if (JSON.stringify(got) !== JSON.stringify(want)) { fails++; console.log('FAIL', what, '\n  got ', JSON.stringify(got), '\n  want', JSON.stringify(want)); } };
const make = (): TodoList => ({ items: [{ text: 'Title "pic" \' // é' }, { text: 'Tune', done: true, subs: [{ text: 'intro', done: true }, { text: '- [x] odd' }] }, { text: 'Jump', group: 'Player' }, { text: '# hash', group: '- Later' }], groups: [{ name: 'Player' }, { name: '- Later', closed: true }, { name: 'Empty' }] });

{ // a program's file
  const f = joinTodo('cls\nprint 1', make()), s = splitTodo(f);
  is(s, { text: 'cls\nprint 1\n', todo: make() }, 'program: there and back'); is(joinTodo(s.text, s.todo), f, 'program: saved again the same');
  is(joinTodo('cls', cleanTodo([], [])), 'cls', 'no list: the file is the text'); is(splitTodo("cls\n'@todo - [ ] a\nprint 1\n").text, "cls\n'@todo - [ ] a\nprint 1\n", 'only at the end');
  is(splitTodo(joinTodo('', make())), { text: '', todo: make() }, 'an empty program'); is(splitTodo('cls\n\n\n').text, 'cls\n\n\n', 'blank lines at the end kept');
  is([...compileProject({ name: 'p', start: 0, scripts: [{ name: 'm', text: f }] }).prg], [...compileProject({ name: 'p', start: 0, scripts: [{ name: 'm', text: s.text }] }).prg], 'the compiler passes over it');
}
{ // a project's file
  const p = { name: 'G', start: 0, scripts: [{ name: 'main', text: "cls\n'@todo - [ ] mine, in the script" }, { name: 'b', text: '' }], todo: make() };
  const f = writeProject(p), r = readProject(f);
  is(r, p, 'project: there and back'); is(writeProject(r), f, 'project: saved again the same'); is(readProject(f.replace(/\n/g, '\r\n')), p, 'project: Windows line ends');
  // what 0.4.45 and before do with the top of the file: every line that isn't a command must be a comment
  is(f.slice(0, f.indexOf('@script')).split('\n').every((l) => !l || /^@(project|start)/.test(l) || l.startsWith("'")), true, 'older versions can open it');
  const { todo, ...plain } = p; is(writeProject({ ...plain, todo: cleanTodo([], []) }), writeProject(plain), 'project without a list as before'); is(isEmptyTodo(todo), false, 'empty?');
}
{ // files of its own, and the Dev Machines'
  is(readTodoFile('a.ubtodo', writeTodoFile(make())), make(), 'own file');
  is(readTodoFile('a.ubp', writeProject({ name: 'G', start: 0, scripts: [{ name: 'm', text: '' }], todo: make() })), make(), 'from a project');
  is(readTodoFile('a.admtodo', JSON.stringify({ format: 'ADM_TODO_LIST', todos: [{ text: 'x', done: 1, subs: [{ text: 's', done: false }], group: 'G' }, { text: 'y', done: false, subs: [], group: '' }], groups: [{ name: 'G', closed: true }] })),
    { items: [{ text: 'x', done: true, subs: [{ text: 's' }], group: 'G' }, { text: 'y' }], groups: [{ name: 'G', closed: true }] }, 'Amiga Dev Machine list');
  is(readTodoFile('w.json', JSON.stringify({ nodes: [], todos: [{ text: 'x', group: 'G' }], todo_groups: [{ name: 'G' }] })), { items: [{ text: 'x', group: 'G' }], groups: [{ name: 'G' }] }, 'Amiga Dev Machine workspace');
  is(readTodoFile('a.c64todo', JSON.stringify({ format: 'C64DM_TODO', version: 1, todo: { groups: [{ name: 'GENERAL', collapsed: false, items: [] }, { name: 'BUGS', collapsed: true, items: [{ text: 'fix', added: '2026-12-17 09:58' }] }], history: [{ text: 'old' }] } })),
    { items: [{ text: 'fix', group: 'BUGS' }], groups: [{ name: 'BUGS', closed: true }] }, 'C64 Dev Machine list');
  for (const [f, t] of [['x.json', '{}'], ['x.json', 'null'], ['x.ubtodo', 'hello'], ['x.ub', 'cls']]) { let why = ''; try { readTodoFile(f, t); } catch (e) { why = (e as Error).message; } is(why.startsWith(f), true, `refused: ${f} ${t}`); }
  is(cleanTodo([null, 5, { text: ' a\n b ' }, { text: '' }, { text: 'c', subs: [{}, 3] }], [{ name: 'g' }, { name: 'g' }, null]), { items: [{ text: 'a b' }, { text: 'c' }], groups: [{ name: 'g' }] }, 'a damaged list');
}
{ // changes
  let t = make(); is(todoCounts(t), { open: 4, total: 6, clearable: 1 }, 'counts');
  clearTicked(t); is(t.items[1], { text: 'Tune', done: true, subs: [{ text: '- [x] odd' }] }, 'a ticked task keeps its open subtask'); is(todoCounts(t).clearable, 0, 'nothing more to clear');
  t.items[1].subs![0].done = true; is(todoCounts(t).clearable, 2, 'both go now'); clearTicked(t); is(t.items.map((i) => i.text), ['Title "pic" \' // é', 'Jump', '# hash'], 'cleared');
  t = make(); const [a, b, c, d] = t.items;
  moveTodo(t, a, '- Later', d, true); is([t.items.map((i) => i.text[0]).join(''), a.group, t.groups[1].closed], ['TJ#T', '- Later', undefined], 'into a group, which opens');
  moveTodo(t, d, undefined, b, false); is([t.items[0] === d, d.group], [true, undefined], 'out of it, before another'); moveTodo(t, c, undefined, null, false); is(t.items[3] === c, true, 'to the end'); moveTodo(t, c, 'Player', c, true); is(c.group, undefined, 'onto itself: nothing');
  t = make(); moveGroup(t, t.groups[0], t.groups[2], true); is(t.groups.map((g) => g.name), ['- Later', 'Empty', 'Player'], 'groups move'); moveGroup(t, t.groups[2], t.groups[0], false); is(t.groups[0].name, 'Player', 'and back');
  renameGroup(t, t.groups[0], 'Hero'); is(t.items[2].group, 'Hero', 'renamed with its tasks'); removeGroup(t, t.groups[0]); is([t.items[2].group, t.items.length], [undefined, 4], 'removed, tasks stay');
  is(mergeTodo(make(), make()), make(), 'merging the same list adds nothing');
  is(mergeTodo(cleanTodo([{ text: 'a', subs: [{ text: '1' }] }], []), cleanTodo([{ text: 'a', subs: [{ text: '2' }] }, { text: 'b', group: 'G' }], [])), { items: [{ text: 'a', subs: [{ text: '1' }, { text: '2' }] }, { text: 'b', group: 'G' }], groups: [{ name: 'G' }] }, 'merge');
  const k = copyTodo(t); k.items[1].subs![0].text = 'changed'; is(t.items[1].subs![0].text, 'intro', 'a copy is its own'); is([1, 4, 9, 14].map(roman), ['i', 'iv', 'ix', 'xiv'], 'roman');
}
console.log(fails ? `${fails} of ${n} FAILED` : `to-do list: all ${n} checks passed`);
process.exit(fails ? 1 : 0);
