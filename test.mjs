import assert from 'node:assert';
import { titleFromFilename, matchesQuery, fmtSize, parseTags, esc } from './util.js';

assert.equal(titleFromFilename('Griffiths_Electrodynamics.PDF'), 'Griffiths Electrodynamics');
assert.equal(titleFromFilename('.pdf'), 'Untitled');

const book = { title: 'Quantum Mechanics', tags: ['physics', 'MSc'] };
assert.ok(matchesQuery(book, 'quantum'));
assert.ok(matchesQuery(book, 'msc'));
assert.ok(matchesQuery(book, '  '));
assert.ok(!matchesQuery(book, 'fiction'));
assert.ok(!matchesQuery({ title: 'x' }, 'physics')); // no tags field

assert.equal(fmtSize(500), '1 KB');
assert.equal(fmtSize(2_400_000), '2.4 MB');
assert.equal(fmtSize(1_200_000_000), '1.2 GB');

assert.deepEqual(parseTags(' a, b ,a,,'), ['a', 'b']);
assert.equal(esc('<b>&"\''), '&lt;b&gt;&amp;&quot;&#39;');

console.log('all tests passed');
