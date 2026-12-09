// Run the export builders for real, against stubs.
//
//   node tools/check-export.js
//
// `node --check` proves the file parses and tools/check-orphans.js proves
// nothing refers to something deleted. Neither reaches a free variable inside a
// function body, and that is what shipped: extracting exportSingleLine into a
// shared context left `manuscriptIdByFile` unqualified, so every line and range
// export threw "manuscriptIdByFile is not defined" the moment it was pressed —
// after the ATF had validated and the manuscripts had been registered.
//
// Detecting that statically needs scope analysis, which needs a linter this
// project does not carry. Calling the function does it in one line.
//
// The stubs answer only what the builders ask of them. They are not a model of
// eBL; if a builder starts needing more, the failure here is the point.

const fs = require('fs');
const path = require('path');

const APP = path.join(__dirname, '..', 'app.js');
const lines = fs.readFileSync(APP, 'utf8').split(/\r?\n/);

// One top-level function by name, from its declaration to the line that closes
// it at column zero.
function grab(name) {
  const start = lines.findIndex((l) =>
    l.startsWith('function ' + name + '(') || l.startsWith('async function ' + name + '('));
  if (start < 0) throw new Error('no such function in app.js: ' + name);
  let end = start + 1;
  while (end < lines.length && lines[end] !== '}') end++;
  if (end >= lines.length) throw new Error('unterminated function: ' + name);
  return lines.slice(start, end + 1).join('\n');
}

const WANTED = ['chapterEdit', 'openChapterEdit', 'revisionAfterSilence', 'linesLanded',
  'moveLanded', 'lateNote', 'sectionKey',
  'compareSections', 'orderMoves', 'placeNewLines', 'lineExportContext', 'buildLineForExport',
  'exportLineRange', 'exportSingleLine'];

// A chapter on "eBL": an outline whose revision moves with every save, the way
// the revision route answers.
let chapter;
let rev = 0;
const outline = () => ({
  revision: 'r' + rev,
  manuscripts: [{ id: 7, museumNumber: 'K.2246', siglum: 'NinSB1' }],
  lines: chapter.map((number, index) => ({ index, number, variants: [] })),
});
const reset = (numbers) => { chapter = numbers.slice(); rev = 0; };
let posted = null;
let moves = [];
let failNext = null;   // 'lost' | 'landed-silently' | 'repeat' | 'someone-else'

const stub = {
  EblClient: {
    getOutline: async () => outline(),
    getLinesAt: async (target, positions, opts) => {
      if (opts.revision !== 'r' + rev) throw new Error('read at a stale revision');
      const lines = new Map();
      for (const i of positions) lines.set(i, { number: chapter[i], variants: [] });
      return { lines, revision: 'r' + rev };
    },
    postLines: async (target, payload, opts) => {
      if (failNext === 'someone-else') {
        // Another editor saved first, and changed the line being sent.
        failNext = null;
        chapter[0] = '14a';
        rev++;
      }
      if (opts.revision !== 'r' + rev) throw Object.assign(new Error('409'), { conflict: true });
      posted = payload;
      if (failNext === 'lost') {
        failNext = null;
        throw Object.assign(new Error('Failed to fetch'), { transport: true });
      }
      for (const l of (payload.newLines || [])) chapter.push(String(l.number));
      rev++;
      if (failNext === 'landed-silently') {
        failNext = null;
        throw Object.assign(new Error('Failed to fetch'), { transport: true });
      }
      if (failNext === 'repeat') {
        // The request was delivered twice: the first copy landed, and the
        // answer the browser saw is eBL refusing the second.
        failNext = null;
        throw Object.assign(new Error('409 Conflict'), { conflict: true });
      }
      return outline();
    },
    moveLine: async (target, from, to, revision) => {
      if (revision !== 'r' + rev) throw new Error('move at a stale revision');
      const [line] = chapter.splice(from, 1);
      chapter.splice(to, 0, line);
      moves.push({ from, to });
      rev++;
      return outline();
    },
  },
  FileSystem: {
    readManuscriptsMeta: async () => ({
      version: 1,
      manuscripts: [{ file: 'K.2246.txt', museumNumber: 'K.2246', id: 7 }],
    }),
  },
  EblAtf: {
    buildChapterLine: (o) => {
      // The id map is the thing that once went missing, so assert it arrived.
      if (!o.manuscriptIdByFile || !Object.keys(o.manuscriptIdByFile).length) {
        throw new Error('buildChapterLine got no manuscriptIdByFile');
      }
      return { line: { number: String(o.lineNum) }, warnings: [] };
    },
  },
  buildScore: () => ({
    scoreLines: {
      14: [{ type: 'line', siglum: 'K.2246', sourceLine: '14', variant: 0 }],
      15: [], 16: [],
    },
  }),
  variantsFor: () => [{ text: 'DIS x y' }],
  positionWords: () => [{ pos: 0, text: 'DIS' }],
  alignmentTally: () => ({ omitted: [] }),
  exportStatus: () => {},
  setTimeout: (f) => f(),
  lineAlignments: {},
  reconstructedLines: {},
  translationLines: {},
  noteLines: {},
  parallelLines: {},
  variantLines: {},
  manuscriptsMeta: null,
  dirHandle: {},
};

const names = Object.keys(stub);
const body = WANTED.map(grab).join('\n')
  + '\nreturn { exportLineRange, exportSingleLine, orderMoves, openChapterEdit };';
const api = new Function(...names, body)(...names.map((n) => stub[n]));

const eq = (a, b, what) => {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw new Error(what + ': expected ' + JSON.stringify(b) + ', got ' + JSON.stringify(a));
  }
};
// What a list of numbers looks like after the moves orderMoves plans.
const apply = (numbers) => {
  const list = numbers.slice();
  for (const m of api.orderMoves(numbers)) list.splice(m.to, 0, list.splice(m.from, 1)[0]);
  return list;
};

(async () => {
  reset(['14', '15', '16']);
  const range = await api.exportLineRange({ genre: 'D' }, [14, 15, 16]);
  if (!posted || (posted.edited || []).length !== 3) {
    throw new Error('a range of three should be one POST of three edits, got '
      + JSON.stringify(posted));
  }
  if (range.results.length !== 3) throw new Error('three sections, three results');
  eq(range.ed.revision, 'r1', 'the revision eBL answered with is kept');

  const one = await api.exportSingleLine({ genre: 'D' }, 14);
  if (one.inserted !== false || one.index !== 0) {
    throw new Error('single line should replace in place: ' + JSON.stringify(one));
  }

  // A section eBL does not hold yet goes as a new line, then moves to its place.
  reset(['1', '2', '3', '5']);
  posted = null;
  moves = [];
  const fresh = await api.exportLineRange({ genre: 'D' }, [4]);
  if (!posted || !(posted.newLines || []).length) {
    throw new Error('an unknown section should be sent as a new line');
  }
  if (!fresh.results[0].inserted) throw new Error('and be reported as inserted');
  eq(chapter, ['1', '2', '3', '4', '5'], 'a new §4 is moved between §3 and §5');
  eq(fresh.results[0].index, 3, 'and reported at its new place');
  eq(moves.length, 1, 'with one move');

  // Above everything eBL holds: appended, and not moved.
  reset(['1', '2']);
  moves = [];
  await api.exportLineRange({ genre: 'D' }, [3]);
  eq(moves.length, 0, 'a section above the last line needs no move');

  // The order of lines.
  eq(apply(['1', '2', '3', '136', '137', '135', '134']),
    ['1', '2', '3', '134', '135', '136', '137'], 'the 56B tail is put in order');
  eq(api.orderMoves(['1', '2', '3', '136', '137', '135', '134']).length, 2,
    'two moves for the 56B tail');
  const stray = ['1', '50'].concat(Array.from({ length: 48 }, (_, i) => String(i + 2)));
  eq(api.orderMoves(stray).length, 1, 'one stray §50 among §1–§49 is one move');
  eq(apply(['10', '9', '12a', '12']), ['9', '10', '12', '12a'], 'numbers, then suffixes');
  eq(apply(['1', '3', '2', '3']), ['1', '2', '3', '3'], 'a duplicate stays side by side');
  eq(api.orderMoves(['1', '2', '3']), [], 'nothing moves in an ordered chapter');

  // A lost reply. The revision says whether the save happened.
  reset(['14', '15', '16']);
  failNext = 'landed-silently';
  const landed = await api.exportLineRange({ genre: 'D' }, [14]);
  if (!landed.warnings.some((w) => /did not answer/.test(w))) {
    throw new Error('a save that landed without a reply should say so, and succeed');
  }
  reset(['14', '15', '16']);
  failNext = 'lost';
  let thrown = null;
  try { await api.exportLineRange({ genre: 'D' }, [14]); } catch (err) { thrown = err; }
  if (!thrown || !thrown.notApplied) {
    throw new Error('a save the chapter shows never happened should be marked notApplied');
  }

  // A 409 for a save delivered twice: the first copy landed, so the send goes on.
  reset(['1', '2', '3']);
  failNext = 'repeat';
  const twice = await api.exportLineRange({ genre: 'D' }, [4]);
  if (!twice.warnings.some((w) => /second copy/.test(w))) {
    throw new Error('a save refused only as its own repeat should succeed and say so');
  }
  eq(chapter, ['1', '2', '3', '4'], 'and the line is there once');

  // A 409 because someone else saved first: not ours, so it stops.
  reset(['14', '15', '16']);
  failNext = 'someone-else';
  thrown = null;
  try { await api.exportLineRange({ genre: 'D' }, [14]); } catch (err) { thrown = err; }
  if (!thrown || !thrown.conflict) {
    throw new Error('a save refused because someone else saved should stop as a conflict');
  }

  console.log('the export builders run: range, single line, a new section moved into place,'
    + ' the order of lines, a lost reply told by the revision, and a 409 told apart from'
    + ' the own repeat of a save');
})().catch((err) => {
  console.error('export check failed: ' + err.message);
  process.exit(1);
});
